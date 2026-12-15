import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { getContract, readContract, toUnits, toTokens } from 'thirdweb';
import { polygon, polygonAmoy } from 'thirdweb/chains';
import { getServerSupabase } from '../../lib/supabase.js';
import { getServerThirdwebClient } from '../../lib/thirdweb-client.js';
import { requireAdmin } from '../../middleware/admin.js';
import {
  PXO_TOKEN_ADDRESSES,
  PXO_RECEIVER_ADDRESSES,
  PXO_DECIMALS,
  type SupportedChainId,
} from '../../config/chains.js';
import { fetchConfirmedTransfer, largestTransferTo } from '../../lib/pxo-transfer-verify.js';
import { calculateAccrual } from '../../lib/cd-interest.js';

const CHAIN_MAP = { 137: polygon, 80002: polygonAmoy } as const;

/**
 * The stuck-payout queue.
 *
 * A certificate redemption that fails after its claim is deliberately left
 * where it stopped rather than retried: the send may have reached the chain
 * before the error, and a retry that pays twice is worse than a payout that
 * waits. That decision created a state nobody could see, which is what this
 * screen is for.
 *
 * TWO ACTIONS, AND NEITHER OF THEM SENDS PXO.
 *
 *   settle  the payment DID go out — the operator supplies the hash, and the
 *           server verifies it on-chain before believing them. Evidence, not
 *           assertion: a hash that does not carry a treasury -> investor
 *           transfer of the right size is rejected.
 *
 *   release the payment did NOT go out — the certificate returns to MATURED
 *           and the investor redeems again through the ordinary path, which
 *           already has the atomic claim and the no-mint pin.
 *
 * There is no "pay again" button on purpose. Both actions only correct state;
 * the one path that moves PXO out of the treasury stays the investor-facing
 * one that was built and tested for it. Which action is right still depends on
 * an operator checking the chain — that is the irreducible part — so the list
 * hands them the addresses and amounts needed to go and look.
 */

interface SettleBody {
  transactionHash?: string;
}

/**
 * A REDEEMING row that has not moved in this long is stuck too: the process
 * died between claiming the payout and recording its result. Those are rarer
 * and more dangerous than PAYOUT_FAILED — the claim succeeded, so nobody knows
 * whether a send happened — and they must be visible for the same reason.
 */
const STUCK_REDEEMING_MINUTES = 15;

export const cdPayoutsRoutes: FastifyPluginAsync = async (app: FastifyInstance) => {
  app.addHook('preHandler', requireAdmin);

  app.get('/cd-payouts', async (req, reply) => {
    try {
      const supabase = getServerSupabase();
      const stuckBefore = new Date(Date.now() - STUCK_REDEEMING_MINUTES * 60_000).toISOString();

      const { data, error } = await supabase
        .from('pxo_cetes_cd')
        .select(
          'id, user_id, principal_pxo, term_days, annual_yield_percent, status, chain_id, user_address, deposit_date, maturity_date, matured_at, interest_pxo, payout_pxo, payout_tx_hash, failure_reason, updated_at, users(mail, wallet_address)',
        )
        .in('status', ['PAYOUT_FAILED', 'REDEEMING'])
        .order('updated_at', { ascending: true });

      if (error) {
        req.log.error({ err: error }, 'cd-payouts: list failed');
        return reply.code(500).send({ error: 'Failed to list stuck payouts' });
      }

      const rows = (data ?? [])
        // A REDEEMING row that is only seconds old is a redemption in flight,
        // not a stuck one. Filtered here rather than in SQL so the threshold
        // sits next to the comment explaining it.
        .filter((cd) => cd.status !== 'REDEEMING' || (cd.updated_at ?? '') < stuckBefore)
        .map((cd) => {
          const owed =
            cd.principal_pxo && cd.deposit_date && cd.maturity_date
              ? calculateAccrual({
                  principalPxo: String(cd.principal_pxo),
                  annualYieldPercent: Number(cd.annual_yield_percent),
                  termDays: Number(cd.term_days),
                  depositDate: cd.deposit_date,
                  maturityDate: cd.maturity_date,
                }).totalAtMaturityPxo
              : null;
          return {
            ...cd,
            owed_pxo: owed,
            treasury_address: PXO_RECEIVER_ADDRESSES[cd.chain_id as SupportedChainId] ?? null,
          };
        });

      return reply.send({ success: true, data: rows });
    } catch (err) {
      req.log.error({ err }, 'cd-payouts: list threw');
      return reply.code(500).send({ error: 'Failed to list stuck payouts' });
    }
  });

  /**
   * "The money did go out, here is the proof." The hash is verified against
   * the chain before the certificate is marked PAID.
   */
  app.post<{ Params: { id: string }; Body: SettleBody }>(
    '/cd-payouts/:id/settle',
    async (req, reply) => {
      const supabase = getServerSupabase();
      const transactionHash = req.body?.transactionHash?.trim();
      if (!transactionHash || !/^0x[0-9a-fA-F]{64}$/.test(transactionHash)) {
        return reply.code(400).send({ error: 'A 0x-prefixed 66-character transaction hash is required' });
      }

      const { data: cd, error: cdError } = await supabase
        .from('pxo_cetes_cd')
        .select('*')
        .eq('id', req.params.id)
        .maybeSingle();
      if (cdError) {
        req.log.error({ err: cdError }, 'cd-payouts/settle: lookup failed');
        return reply.code(500).send({ error: 'Lookup failed' });
      }
      if (!cd) return reply.code(404).send({ error: 'Certificate not found' });
      if (!['PAYOUT_FAILED', 'REDEEMING'].includes(cd.status)) {
        return reply
          .code(409)
          .send({ error: `This certificate is not awaiting settlement (status: ${cd.status}).` });
      }

      const chainId = cd.chain_id as SupportedChainId;
      const chain = CHAIN_MAP[chainId];
      const pxoContractAddress = PXO_TOKEN_ADDRESSES[chainId];
      const treasuryAddress = PXO_RECEIVER_ADDRESSES[chainId];
      if (!chain || !pxoContractAddress || !treasuryAddress) {
        return reply.code(500).send({ error: `Chain ${chainId} not configured` });
      }

      const client = getServerThirdwebClient();
      if (!client) return reply.code(500).send({ error: 'Server client not available' });

      const confirmed = await fetchConfirmedTransfer({ client, chain, transactionHash });
      if (!confirmed.ok) return reply.code(400).send({ error: confirmed.reason });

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
        req.log.warn({ err, fallback: decimals }, 'cd-payouts/settle: decimals read failed');
      }

      // The transfer has to be the one this certificate owes: out of the
      // treasury, into the investor's address, for what the formula says.
      const receivedRaw = largestTransferTo({
        receipt: confirmed.receipt,
        pxoContractAddress,
        toAddress: cd.user_address,
        fromAddress: treasuryAddress,
      });
      if (receivedRaw === 0n) {
        return reply.code(400).send({
          error:
            'That transaction contains no PXO transfer from the treasury to this investor. Check the hash.',
        });
      }

      const accrual = calculateAccrual({
        principalPxo: String(cd.principal_pxo),
        annualYieldPercent: Number(cd.annual_yield_percent),
        termDays: Number(cd.term_days),
        depositDate: cd.deposit_date,
        maturityDate: cd.maturity_date,
      });
      const owedRaw = toUnits(accrual.totalAtMaturityPxo, decimals);

      // Same 20-bps tolerance as the funding leg: the token's transfer fee is
      // capped there, so a shortfall beyond it is a different payment.
      const minAcceptableRaw = owedRaw - (owedRaw * 20n) / 10000n;
      if (receivedRaw < minAcceptableRaw) {
        return reply.code(400).send({
          error: `That transfer is for ${toTokens(receivedRaw, decimals)} PXO but this certificate owes ${accrual.totalAtMaturityPxo}. Refusing to settle against a different payment.`,
        });
      }

      const { data: settled, error: settleError } = await supabase
        .from('pxo_cetes_cd')
        .update({
          status: 'PAID',
          interest_pxo: accrual.interestAtMaturityPxo,
          payout_pxo: toTokens(receivedRaw, decimals),
          payout_tx_hash: transactionHash,
          paid_at: new Date().toISOString(),
          failure_reason: null,
        })
        .eq('id', cd.id)
        .in('status', ['PAYOUT_FAILED', 'REDEEMING'])
        .select()
        .maybeSingle();

      if (settleError) {
        if (settleError.code === '23505') {
          return reply
            .code(409)
            .send({ error: 'That transaction has already settled another certificate.' });
        }
        req.log.error({ err: settleError, cdId: cd.id }, 'cd-payouts/settle: update failed');
        return reply.code(500).send({ error: 'Could not settle the certificate' });
      }
      if (!settled) {
        return reply.code(409).send({ error: 'Another operator settled this certificate first.' });
      }

      req.log.info(
        { cdId: cd.id, transactionHash, operator: req.caller?.walletAddress },
        'cd-payouts: settled against a verified on-chain payment',
      );
      return reply.send({
        success: true,
        status: 'PAID',
        payoutPxo: toTokens(receivedRaw, decimals),
        payoutTxHash: transactionHash,
      });
    },
  );

  /**
   * "The money did not go out." Hands the certificate back so the investor can
   * redeem it through the ordinary path.
   *
   * Nothing is verified here, because there is nothing to verify — the claim
   * is an absence. The operator is asserting they looked and found no payment,
   * so the reason they give is recorded with their wallet address.
   */
  app.post<{ Params: { id: string }; Body: { note?: string } }>(
    '/cd-payouts/:id/release',
    async (req, reply) => {
      const supabase = getServerSupabase();
      const note = req.body?.note?.trim();
      if (!note) {
        return reply.code(400).send({
          error: 'A note is required — say what you checked on-chain before releasing this.',
        });
      }

      const { data: released, error } = await supabase
        .from('pxo_cetes_cd')
        .update({
          status: 'MATURED',
          failure_reason: `Released for retry by ${req.caller?.walletAddress ?? 'admin'}: ${note}`,
        })
        .eq('id', req.params.id)
        .in('status', ['PAYOUT_FAILED', 'REDEEMING'])
        .select()
        .maybeSingle();

      if (error) {
        req.log.error({ err: error, cdId: req.params.id }, 'cd-payouts/release: update failed');
        return reply.code(500).send({ error: 'Could not release the certificate' });
      }
      if (!released) {
        return reply
          .code(409)
          .send({ error: 'This certificate is no longer awaiting settlement.' });
      }

      req.log.warn(
        { cdId: req.params.id, operator: req.caller?.walletAddress, note },
        'cd-payouts: released back to MATURED for the investor to redeem again',
      );
      return reply.send({ success: true, status: 'MATURED' });
    },
  );
};
