import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { getContract, readContract, toUnits, toTokens } from 'thirdweb';
import { getRpcClient, eth_getTransactionReceipt, eth_getTransactionByHash } from 'thirdweb/rpc';
import { polygon, polygonAmoy } from 'thirdweb/chains';
import { getServerSupabase } from '../lib/supabase.js';
import { getServerThirdwebClient } from '../lib/thirdweb-client.js';
import { getUserByWallet } from '../lib/user-lookup.js';
import { requireCaller } from '../middleware/identity.js';
import {
  PXO_TOKEN_ADDRESSES,
  PXO_RECEIVER_ADDRESSES,
  PXO_SELL_SUPPORTED_CHAIN_IDS,
  PXO_DECIMALS,
  type SupportedChainId,
} from '../config/chains.js';
import { sendPXOToUser } from '../lib/send-pxo.js';
import { calculateAccrual, DAY_COUNT_BASIS } from '../lib/cd-interest.js';

const CHAIN_MAP = { 137: polygon, 80002: polygonAmoy } as const;
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

/**
 * The PXO contract caps its transfer fee at `require(newBasisPoints < 20)`, so
 * a transfer can never deliver less than 99.8% of the amount sent. The fee is 0
 * today, but a FEE_SETTER can switch it on without telling us, and the deployed
 * bytecode is unverified (SL-009) — so we accept a shortfall up to the cap and
 * credit what actually arrived. Anything shorter than that is not a fee, it is
 * a different transfer, and it must not silently become a smaller certificate.
 */
const MAX_FEE_BASIS_POINTS = 20n;

/** Accepts "100", "100.5", ".5" — not "1e3", "-1" or "". */
const DECIMAL_RE = /^(?:\d+(?:\.\d+)?|\.\d+)$/;

interface CreateLockBody {
  /** Decimal string, not a number: JSON floats lose precision on a MAX-filled balance. */
  pxoAmount?: string | number;
  termId?: string;
  chainId?: number;
  /** Which catalogue product this certificate belongs to. */
  investmentTypeId?: string;
}

interface ConfirmLockBody {
  transactionHash?: string;
  userAddress?: string;
}

type RpcLog = { address?: string; topics?: readonly string[]; data?: string };

/** Lifted verbatim from sell-pxo-mxn.ts — same log, same shape. */
function parseTransferLog(log: RpcLog, pxoContractAddress: string) {
  const addr = (log.address || '').toLowerCase();
  if (addr !== pxoContractAddress.toLowerCase()) return null;
  const topics = log.topics || [];
  if (topics[0] !== TRANSFER_TOPIC) return null;
  const toAddress = topics[2] ? '0x' + topics[2].slice(-40) : null;
  const value = log.data && log.data !== '0x' ? BigInt(log.data) : null;
  return { toAddress: toAddress?.toLowerCase(), value };
}

/**
 * Fixed-term PXO certificates (CD).
 *
 * Flow, deliberately the same shape as sell-pxo-mxn:
 *   1) GET  /cd/terms                  — dropdown contents
 *   2) POST /cd/locks                  — create the certificate as AWAITING_PXO,
 *                                        return the treasury address
 *   3) (user signs a PXO transfer to the treasury wallet)
 *   4) POST /cd/locks/:id/confirm      — verify the transfer on-chain, then
 *                                        activate the certificate
 *   5) GET  /cd/locks                  — the caller's certificates
 *
 * The record is created BEFORE the money moves, so an abandoned signature
 * leaves a visible AWAITING_PXO row rather than a transfer nobody can explain.
 *
 * `/confirm` verifies the transfer against the chain instead of trusting the
 * hash the client hands it. That is not optional here: SL-025 is the same
 * endpoint shape in /buy-pxo trusting a client-supplied hash and sending PXO
 * against a payment nobody checked.
 *
 * There is no on-chain lock. The principal sits in the ordinary treasury hot
 * wallet, indistinguishable on-chain from working float, and only the
 * `pxo_cetes_cd` row says it is owed back. Paying it back is task #3.
 */
export const cdRoutes: FastifyPluginAsync = async (app: FastifyInstance) => {
  // Step 1: the maturity terms on offer.
  app.get('/cd/terms', { preHandler: requireCaller }, async (req, reply) => {
    const supabase = getServerSupabase();
    const { data, error } = await supabase
      .from('maturity_terms')
      .select('id, label, term_days, baseline_annual_yield_percent')
      .eq('is_active', true)
      .order('term_days');

    if (error) {
      req.log.error({ err: error }, 'cd/terms: list failed');
      return reply.code(500).send({ error: 'Failed to load maturity terms' });
    }
    return reply.send({ success: true, data: data ?? [] });
  });

  // Step 5 (listed here, used by the screen after a lock): the caller's certificates.
  app.get('/cd/locks', { preHandler: requireCaller }, async (req, reply) => {
    const supabase = getServerSupabase();
    const user = await getUserByWallet(req.caller!.walletAddress);
    if (!user) return reply.code(401).send({ error: 'Authentication required' });

    const { data, error } = await supabase
      .from('pxo_cetes_cd')
      .select(
        'id, requested_pxo, principal_pxo, term_days, annual_yield_percent, status, matured, chain_id, investment_type_id, lock_tx_hash, deposit_date, maturity_date, matured_at, interest_pxo, payout_pxo, payout_tx_hash, paid_at, renewed_from_id, failure_reason, created_at',
      )
      .eq('user_id', user.id)
      .order('created_at', { ascending: false });

    if (error) {
      req.log.error({ err: error }, 'cd/locks: list failed');
      return reply.code(500).send({ error: 'Failed to load certificates' });
    }

    // Interest is computed here rather than in the browser so there is one
    // implementation of the formula, on the side that also pays it out.
    const asOf = new Date();
    const enriched = (data ?? []).map((cd) => {
      if (!cd.principal_pxo || !cd.deposit_date || !cd.maturity_date) {
        // Not funded yet — nothing has accrued and the dates do not exist.
        return { ...cd, elapsed_days: null, accrued_interest_pxo: null, current_value_pxo: null,
                 interest_at_maturity_pxo: null, total_at_maturity_pxo: null };
      }
      const accrual = calculateAccrual({
        principalPxo: String(cd.principal_pxo),
        annualYieldPercent: Number(cd.annual_yield_percent),
        termDays: Number(cd.term_days),
        depositDate: cd.deposit_date,
        maturityDate: cd.maturity_date,
        asOf,
      });
      return {
        ...cd,
        elapsed_days: accrual.elapsedDays,
        accrued_interest_pxo: accrual.interestPxo,
        current_value_pxo: accrual.totalPxo,
        interest_at_maturity_pxo: accrual.interestAtMaturityPxo,
        total_at_maturity_pxo: accrual.totalAtMaturityPxo,
      };
    });

    return reply.send({ success: true, data: enriched, dayCountBasis: DAY_COUNT_BASIS });
  });

  // Step 2: create the certificate, unfunded.
  app.post<{ Body: CreateLockBody }>(
    '/cd/locks',
    { preHandler: requireCaller },
    async (req, reply) => {
      const supabase = getServerSupabase();
      const user = await getUserByWallet(req.caller!.walletAddress);
      if (!user) return reply.code(401).send({ error: 'Authentication required' });

      // Same gate as the MXN off-ramp: locking funds for a year is at least as
      // sensitive as withdrawing them.
      if (user.kyc_status !== 'VALIDATED') {
        return reply.code(403).send({
          error: 'KYC validation required',
          message: 'Debes completar y validar tu KYC para poder invertir PXO a plazo',
        });
      }

      const { pxoAmount, termId, chainId, investmentTypeId } = req.body ?? {};
      if (pxoAmount === undefined || !termId || !chainId) {
        return reply
          .code(400)
          .send({ error: 'pxoAmount, termId and chainId are required' });
      }

      const amountStr = String(pxoAmount).trim();
      if (!DECIMAL_RE.test(amountStr) || Number(amountStr) <= 0) {
        return reply.code(400).send({ error: 'pxoAmount must be a positive decimal amount' });
      }
      if (!PXO_SELL_SUPPORTED_CHAIN_IDS.includes(chainId as SupportedChainId)) {
        return reply.code(400).send({ error: `Unsupported chain ID: ${chainId}` });
      }

      const resolvedChainId = chainId as SupportedChainId;
      const treasuryAddress = PXO_RECEIVER_ADDRESSES[resolvedChainId];
      if (!treasuryAddress) {
        return reply.code(500).send({ error: 'Treasury address not configured for chain' });
      }

      const { data: term, error: termError } = await supabase
        .from('maturity_terms')
        .select('id, label, term_days, baseline_annual_yield_percent')
        .eq('id', termId)
        .eq('is_active', true)
        .maybeSingle();
      if (termError) {
        req.log.error({ err: termError }, 'cd/locks: term lookup failed');
        return reply.code(500).send({ error: 'Lookup failed' });
      }
      if (!term) return reply.code(400).send({ error: 'Unknown or inactive maturity term' });

      // Optional, and validated when present. Nullable in the schema because
      // certificates predate the catalogue; a bogus id is still rejected rather
      // than stored, so the product a certificate belongs to is either right or
      // absent, never wrong.
      if (investmentTypeId) {
        const { data: investmentType, error: typeError } = await supabase
          .from('investment_types')
          .select('id')
          .eq('id', investmentTypeId)
          .eq('is_active', true)
          .maybeSingle();
        if (typeError) {
          req.log.error({ err: typeError }, 'cd/locks: investment type lookup failed');
          return reply.code(500).send({ error: 'Lookup failed' });
        }
        if (!investmentType) {
          return reply.code(400).send({ error: 'Unknown or inactive investment type' });
        }
      }

      const { data: cd, error } = await supabase
        .from('pxo_cetes_cd')
        .insert({
          user_id: user.id,
          requested_pxo: amountStr,
          term_id: term.id,
          // Snapshot the term the user was shown. Re-reading maturity_terms at
          // maturity would reprice a certificate someone already committed to.
          term_days: term.term_days,
          annual_yield_percent: term.baseline_annual_yield_percent,
          chain_id: resolvedChainId,
          investment_type_id: investmentTypeId ?? null,
          status: 'AWAITING_PXO',
        })
        .select()
        .single();
      if (error) {
        req.log.error({ err: error }, 'cd/locks: create failed');
        return reply.code(500).send({ error: 'Failed to create the certificate' });
      }

      return reply.send({
        success: true,
        cdId: cd.id,
        treasuryAddress,
        chainId: resolvedChainId,
        pxoAmount: amountStr,
        termLabel: term.label,
        termDays: term.term_days,
        annualYieldPercent: Number(term.baseline_annual_yield_percent),
        status: cd.status,
        message:
          'Certificate created. Transfer the PXO to the treasury address on-chain, then call /confirm with the transaction hash.',
      });
    },
  );

  // Step 4: verify the on-chain leg and activate.
  app.post<{ Body: ConfirmLockBody; Params: { id: string } }>(
    '/cd/locks/:id/confirm',
    { preHandler: requireCaller },
    async (req, reply) => {
      const supabase = getServerSupabase();
      const user = await getUserByWallet(req.caller!.walletAddress);
      if (!user) return reply.code(401).send({ error: 'Authentication required' });

      const { transactionHash, userAddress } = req.body ?? {};
      if (!transactionHash || !userAddress) {
        return reply.code(400).send({ error: 'transactionHash and userAddress are required' });
      }

      const { data: cd, error: cdError } = await supabase
        .from('pxo_cetes_cd')
        .select('*')
        .eq('id', req.params.id)
        .eq('user_id', user.id)
        .maybeSingle();
      if (cdError) {
        req.log.error({ err: cdError }, 'cd/confirm: lookup failed');
        return reply.code(500).send({ error: 'Lookup failed' });
      }
      if (!cd) return reply.code(404).send({ error: 'Certificate not found' });
      if (cd.status !== 'AWAITING_PXO') {
        // Idempotent replay: the frontend retries this call, and a second
        // /confirm must not re-verify or re-activate anything.
        return reply.send({
          success: true,
          status: cd.status,
          maturityDate: cd.maturity_date,
          principalPxo: cd.principal_pxo,
          message: 'Certificate already funded',
        });
      }

      // The chain the certificate was created on — read back, never defaulted.
      const resolvedChainId = cd.chain_id as SupportedChainId;
      const chain = CHAIN_MAP[resolvedChainId];
      const pxoContractAddress = PXO_TOKEN_ADDRESSES[resolvedChainId];
      const treasuryAddress = PXO_RECEIVER_ADDRESSES[resolvedChainId];
      if (!chain || !pxoContractAddress || !treasuryAddress) {
        return reply.code(500).send({ error: `Chain ${resolvedChainId} not configured` });
      }

      const client = getServerThirdwebClient();
      if (!client) return reply.code(500).send({ error: 'Server client not available' });

      const rpcRequest = getRpcClient({ client, chain });

      const tx = await eth_getTransactionByHash(rpcRequest, {
        hash: transactionHash as `0x${string}`,
      });
      if (!tx) return reply.code(400).send({ error: 'Transaction not found' });

      let receipt: Awaited<ReturnType<typeof eth_getTransactionReceipt>> | null = null;
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline) {
        try {
          receipt = await eth_getTransactionReceipt(rpcRequest, {
            hash: transactionHash as `0x${string}`,
          });
          if (receipt && receipt.status === 'success') break;
          if (receipt && receipt.status === 'reverted') {
            return reply.code(400).send({ error: 'Transaction failed on chain' });
          }
        } catch (err) {
          req.log.debug({ err }, 'cd/confirm: receipt poll');
        }
        await new Promise((r) => setTimeout(r, 2_000));
      }
      if (!receipt || receipt.status !== 'success') {
        return reply.code(400).send({
          error:
            'Transaction not confirmed yet. Please wait a moment and try again — your funds have not been locked.',
        });
      }

      const txFrom = (tx.from || '').toLowerCase();
      const txTo = (tx.to || '').toLowerCase();
      if (txFrom !== userAddress.toLowerCase()) {
        return reply
          .code(400)
          .send({ error: 'Transaction was not sent from the provided user address' });
      }
      if (txTo !== pxoContractAddress.toLowerCase()) {
        return reply.code(400).send({ error: 'Transaction is not a PXO transfer' });
      }

      // Decimals differ per deployment — 6 on mainnet, 8 on Amoy — so they are
      // read, and the fallback is the verified constant rather than 18.
      let decimals = PXO_DECIMALS[resolvedChainId];
      try {
        const pxoContract = getContract({ address: pxoContractAddress, client, chain });
        decimals = Number(
          await readContract({
            contract: pxoContract,
            method: 'function decimals() view returns (uint8)',
            params: [],
          }),
        );
      } catch (err) {
        req.log.warn(
          { err, fallback: decimals },
          'cd/confirm: decimals read failed, using configured value',
        );
      }

      const requestedRaw = toUnits(String(cd.requested_pxo), decimals);
      const minAcceptableRaw =
        requestedRaw - (requestedRaw * MAX_FEE_BASIS_POINTS) / 10000n;
      const expectedReceiver = treasuryAddress.toLowerCase();

      // Credit what arrived, not what was asked for. Several Transfer logs can
      // appear in one transaction (the fee leg is one), so take the largest
      // transfer into the treasury.
      let receivedRaw = 0n;
      for (const log of receipt.logs || []) {
        const parsed = parseTransferLog(log, pxoContractAddress);
        if (!parsed) continue;
        if (parsed.toAddress === expectedReceiver && parsed.value !== null) {
          if (parsed.value > receivedRaw) receivedRaw = parsed.value;
        }
      }

      if (receivedRaw === 0n) {
        return reply
          .code(400)
          .send({ error: 'No PXO transfer to the treasury found in this transaction' });
      }
      if (receivedRaw < minAcceptableRaw) {
        req.log.error(
          { cdId: cd.id, transactionHash, requestedRaw: String(requestedRaw), receivedRaw: String(receivedRaw) },
          'cd/confirm: transfer is short by more than the contract fee cap',
        );
        return reply.code(400).send({
          error:
            'The PXO that reached the treasury is less than the amount for this certificate. Nothing was locked — contact support with your transaction hash.',
        });
      }

      const principalPxo = toTokens(receivedRaw, decimals);
      const depositDate = new Date();
      const maturityDate = new Date(depositDate);
      maturityDate.setUTCDate(maturityDate.getUTCDate() + Number(cd.term_days));

      // Atomic claim: AWAITING_PXO → ACTIVE, conditional on still being
      // AWAITING_PXO. Two concurrent /confirm calls cannot both activate, and
      // the unique index on lock_tx_hash stops one transfer funding two
      // certificates even across rows.
      const { data: claimed, error: claimError } = await supabase
        .from('pxo_cetes_cd')
        .update({
          status: 'ACTIVE',
          principal_pxo: principalPxo,
          user_address: userAddress,
          lock_tx_hash: transactionHash,
          deposit_date: depositDate.toISOString(),
          maturity_date: maturityDate.toISOString(),
        })
        .eq('id', cd.id)
        .eq('status', 'AWAITING_PXO')
        .select()
        .maybeSingle();
      if (claimError) {
        // 23505 on lock_tx_hash means this transfer already funded a different
        // certificate — reachable by opening two intents and confirming both
        // with one hash. That is the caller's mistake, not a reconciliation
        // problem, and it deserves a sentence rather than a 500.
        if (claimError.code === '23505') {
          return reply.code(400).send({
            error: 'This transaction has already funded another certificate.',
          });
        }
        req.log.error(
          { err: claimError, cdId: cd.id, transactionHash },
          'cd/confirm: activation failed AFTER the PXO reached the treasury — manual reconciliation required',
        );
        return reply.code(500).send({
          error:
            'Your transfer arrived but the certificate could not be activated. Support has been notified — do not resend.',
        });
      }
      if (!claimed) {
        return reply.send({ success: true, status: 'ACTIVE', message: 'Already funded' });
      }

      // Best-effort ledger entry so the lock shows up in transaction history,
      // mirroring sell-pxo-mxn. A failure here is not worth failing the call
      // over: the certificate itself is the record that matters.
      const { error: txError } = await supabase.from('transactions').insert({
        destination_type: 'wallet',
        destination_uuid: treasuryAddress,
        from_type: 'user',
        from_uuid: user.id,
        tx_hash: transactionHash,
        amount: principalPxo,
        state: 'PAGO_FINALIZADO',
      });
      if (txError) {
        req.log.warn({ err: txError, cdId: cd.id }, 'cd/confirm: history insert failed');
      }

      return reply.send({
        success: true,
        cdId: claimed.id,
        status: claimed.status,
        principalPxo,
        requestedPxo: String(cd.requested_pxo),
        termDays: claimed.term_days,
        annualYieldPercent: Number(claimed.annual_yield_percent),
        depositDate: claimed.deposit_date,
        maturityDate: claimed.maturity_date,
      });
    },
  );
  /**
   * Redeem a matured certificate: principal + interest to the investor's
   * wallet, out of the treasury.
   *
   * Interest stops at maturity, so redeeming late pays exactly the same as
   * redeeming on the day.
   *
   * The claim (MATURED -> REDEEMING) is taken BEFORE anything is sent, and it
   * is conditional on the row still being MATURED. That is what makes a
   * double-click, a retry or two tabs harmless: the second one finds the row
   * already claimed and is told so, instead of sending a second payout.
   */
  app.post<{ Params: { id: string } }>(
    '/cd/locks/:id/redeem',
    { preHandler: requireCaller },
    async (req, reply) => {
      const supabase = getServerSupabase();
      const user = await getUserByWallet(req.caller!.walletAddress);
      if (!user) return reply.code(401).send({ error: 'Authentication required' });

      const { data: cd, error: cdError } = await supabase
        .from('pxo_cetes_cd')
        .select('*')
        .eq('id', req.params.id)
        .eq('user_id', user.id)
        .maybeSingle();
      if (cdError) {
        req.log.error({ err: cdError }, 'cd/redeem: lookup failed');
        return reply.code(500).send({ error: 'Lookup failed' });
      }
      if (!cd) return reply.code(404).send({ error: 'Certificate not found' });
      if (cd.status === 'PAID') {
        return reply.send({
          success: true,
          status: 'PAID',
          payoutPxo: cd.payout_pxo,
          payoutTxHash: cd.payout_tx_hash,
          message: 'This certificate has already been redeemed',
        });
      }
      if (cd.status !== 'MATURED') {
        return reply.code(409).send({
          error:
            cd.status === 'ACTIVE'
              ? 'This certificate has not matured yet.'
              : `This certificate cannot be redeemed (status: ${cd.status}).`,
        });
      }

      const accrual = calculateAccrual({
        principalPxo: String(cd.principal_pxo),
        annualYieldPercent: Number(cd.annual_yield_percent),
        termDays: Number(cd.term_days),
        depositDate: cd.deposit_date,
        maturityDate: cd.maturity_date,
      });

      const chainId = cd.chain_id as SupportedChainId;
      const chain = CHAIN_MAP[chainId];
      const pxoContractAddress = PXO_TOKEN_ADDRESSES[chainId];
      if (!chain || !pxoContractAddress) {
        return reply.code(500).send({ error: `Chain ${chainId} not configured` });
      }

      const client = getServerThirdwebClient();
      if (!client) return reply.code(500).send({ error: 'Server client not available' });

      let decimals = PXO_DECIMALS[chainId];
      try {
        const pxoContract = getContract({ address: pxoContractAddress, client, chain });
        decimals = Number(
          await readContract({
            contract: pxoContract,
            method: 'function decimals() view returns (uint8)',
            params: [],
          }),
        );
      } catch (err) {
        req.log.warn({ err, fallback: decimals }, 'cd/redeem: decimals read failed');
      }

      // Truncated to what the token can actually represent; the fraction below
      // one base unit is dropped rather than rounded up.
      const payoutUnits = toUnits(accrual.totalAtMaturityPxo, decimals);
      if (payoutUnits <= 0n) {
        return reply.code(400).send({ error: 'Nothing to pay out on this certificate.' });
      }
      const payoutPxo = toTokens(payoutUnits, decimals);

      // Atomic claim. Nothing has been sent at this point.
      const { data: claimed, error: claimError } = await supabase
        .from('pxo_cetes_cd')
        .update({ status: 'REDEEMING' })
        .eq('id', cd.id)
        .eq('status', 'MATURED')
        .select()
        .maybeSingle();
      if (claimError) {
        req.log.error({ err: claimError, cdId: cd.id }, 'cd/redeem: claim failed');
        return reply.code(500).send({ error: 'Could not start the redemption' });
      }
      if (!claimed) {
        return reply
          .code(409)
          .send({ error: 'This certificate is already being redeemed.' });
      }

      let txHash: string;
      try {
        const result = await sendPXOToUser({
          quantity: payoutUnits,
          receiverAddress: cd.user_address,
          chainId,
          // Never mint to pay a certificate. Interest created out of supply is
          // interest backed by nothing; a short treasury waits for a human
          // instead. This holds even after SL-017 enables minting for buys.
          issuanceMode: 'transfer',
        });
        txHash = result.transactionHash;
      } catch (err) {
        // Deliberately NOT reverted to MATURED. The send may have reached the
        // chain before the failure, and a retry that pays twice is worse than
        // a payout that waits for a human. PAYOUT_FAILED is a stop, not a
        // dead end — ops can confirm on-chain and settle the row either way.
        const message = err instanceof Error ? err.message : String(err);
        req.log.error(
          { err, cdId: cd.id, payoutPxo, userAddress: cd.user_address },
          'cd/redeem: payout send FAILED after claim — needs manual reconciliation',
        );
        await supabase
          .from('pxo_cetes_cd')
          .update({ status: 'PAYOUT_FAILED', failure_reason: message })
          .eq('id', cd.id)
          .eq('status', 'REDEEMING');
        return reply.code(500).send({
          error:
            'The payout could not be completed and has been flagged for review. Do not try again — support will settle it.',
        });
      }

      const { data: paid, error: paidError } = await supabase
        .from('pxo_cetes_cd')
        .update({
          status: 'PAID',
          interest_pxo: accrual.interestAtMaturityPxo,
          payout_pxo: payoutPxo,
          payout_tx_hash: txHash,
          paid_at: new Date().toISOString(),
        })
        .eq('id', cd.id)
        .eq('status', 'REDEEMING')
        .select()
        .maybeSingle();
      if (paidError || !paid) {
        // The money is out. The row not catching up is a bookkeeping problem,
        // not a payment one, and the hash is in the log either way.
        req.log.error(
          { err: paidError, cdId: cd.id, txHash },
          'cd/redeem: PXO SENT but the certificate could not be marked PAID',
        );
      }

      // Ledger entry, best effort — mirrors the lock leg.
      await supabase.from('transactions').insert({
        destination_type: 'user',
        destination_uuid: user.id,
        from_type: 'wallet',
        from_uuid: PXO_RECEIVER_ADDRESSES[chainId],
        tx_hash: txHash,
        amount: payoutPxo,
        state: 'PAGO_FINALIZADO',
      });

      return reply.send({
        success: true,
        status: 'PAID',
        principalPxo: String(cd.principal_pxo),
        interestPxo: accrual.interestAtMaturityPxo,
        payoutPxo,
        payoutTxHash: txHash,
        dayCountBasis: DAY_COUNT_BASIS,
      });
    },
  );

  /**
   * Roll a matured certificate into a new one for principal + interest.
   *
   * No tokens move: the PXO is already in the treasury, so the new
   * certificate has no funding transaction and points at its parent instead
   * (migration 007 relaxed the CHECK for exactly this).
   *
   * The new certificate takes the term's CURRENT rate, not the old snapshot —
   * a rollover is a new investment at today's price. If the term is no longer
   * offered there is no current rate to take, so the renewal is refused
   * rather than guessed at.
   */
  app.post<{ Params: { id: string } }>(
    '/cd/locks/:id/renew',
    { preHandler: requireCaller },
    async (req, reply) => {
      const supabase = getServerSupabase();
      const user = await getUserByWallet(req.caller!.walletAddress);
      if (!user) return reply.code(401).send({ error: 'Authentication required' });

      const { data: cd, error: cdError } = await supabase
        .from('pxo_cetes_cd')
        .select('*')
        .eq('id', req.params.id)
        .eq('user_id', user.id)
        .maybeSingle();
      if (cdError) {
        req.log.error({ err: cdError }, 'cd/renew: lookup failed');
        return reply.code(500).send({ error: 'Lookup failed' });
      }
      if (!cd) return reply.code(404).send({ error: 'Certificate not found' });
      if (cd.status !== 'MATURED') {
        return reply.code(409).send({
          error:
            cd.status === 'ACTIVE'
              ? 'This certificate has not matured yet.'
              : `This certificate cannot be renewed (status: ${cd.status}).`,
        });
      }

      const { data: term, error: termError } = await supabase
        .from('maturity_terms')
        .select('id, label, term_days, baseline_annual_yield_percent')
        .eq('id', cd.term_id)
        .eq('is_active', true)
        .maybeSingle();
      if (termError) {
        req.log.error({ err: termError }, 'cd/renew: term lookup failed');
        return reply.code(500).send({ error: 'Lookup failed' });
      }
      if (!term) {
        return reply.code(409).send({
          error:
            'The term this certificate used is no longer offered, so it cannot be renewed. Redeem it instead.',
        });
      }

      const accrual = calculateAccrual({
        principalPxo: String(cd.principal_pxo),
        annualYieldPercent: Number(cd.annual_yield_percent),
        termDays: Number(cd.term_days),
        depositDate: cd.deposit_date,
        maturityDate: cd.maturity_date,
      });

      const newPrincipal = accrual.totalAtMaturityPxo;
      const depositDate = new Date();
      const maturityDate = new Date(depositDate);
      maturityDate.setUTCDate(maturityDate.getUTCDate() + Number(term.term_days));

      // Claim first, same reasoning as redeem: the unique index on
      // renewed_from_id is the backstop, this is the gate.
      const { data: claimed, error: claimError } = await supabase
        .from('pxo_cetes_cd')
        .update({ status: 'RENEWED', interest_pxo: accrual.interestAtMaturityPxo })
        .eq('id', cd.id)
        .eq('status', 'MATURED')
        .select()
        .maybeSingle();
      if (claimError) {
        req.log.error({ err: claimError, cdId: cd.id }, 'cd/renew: claim failed');
        return reply.code(500).send({ error: 'Could not start the renewal' });
      }
      if (!claimed) {
        return reply.code(409).send({ error: 'This certificate is already being renewed.' });
      }

      const { data: created, error: createError } = await supabase
        .from('pxo_cetes_cd')
        .insert({
          user_id: user.id,
          requested_pxo: newPrincipal,
          principal_pxo: newPrincipal,
          term_id: term.id,
          term_days: term.term_days,
          annual_yield_percent: term.baseline_annual_yield_percent,
          chain_id: cd.chain_id,
          investment_type_id: cd.investment_type_id,
          user_address: cd.user_address,
          renewed_from_id: cd.id,
          status: 'ACTIVE',
          matured: false,
          deposit_date: depositDate.toISOString(),
          maturity_date: maturityDate.toISOString(),
        })
        .select()
        .single();

      if (createError || !created) {
        // Put the old certificate back so the investor is not left holding a
        // RENEWED row with nothing to show for it.
        req.log.error(
          { err: createError, cdId: cd.id },
          'cd/renew: new certificate insert failed — reverting the claim',
        );
        await supabase
          .from('pxo_cetes_cd')
          .update({ status: 'MATURED' })
          .eq('id', cd.id)
          .eq('status', 'RENEWED');
        return reply.code(500).send({ error: 'The renewal could not be created. Nothing changed.' });
      }

      return reply.send({
        success: true,
        renewedFrom: cd.id,
        cdId: created.id,
        principalPxo: newPrincipal,
        rolledInterestPxo: accrual.interestAtMaturityPxo,
        termDays: created.term_days,
        annualYieldPercent: Number(created.annual_yield_percent),
        depositDate: created.deposit_date,
        maturityDate: created.maturity_date,
      });
    },
  );
};
