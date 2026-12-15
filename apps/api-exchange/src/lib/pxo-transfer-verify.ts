import { getRpcClient, eth_getTransactionReceipt, eth_getTransactionByHash } from 'thirdweb/rpc';
import type { Chain, ThirdwebClient } from 'thirdweb';

/**
 * Reading ERC-20 Transfer events out of a transaction receipt.
 *
 * Extracted so the two places that check a PXO movement on-chain share one
 * implementation: the investor funding a certificate (user -> treasury) and
 * an operator settling a stuck payout (treasury -> investor). Money
 * verification written twice is money verification that drifts.
 */

export const TRANSFER_TOPIC =
  '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

export type RpcLog = { address?: string; topics?: readonly string[]; data?: string };

export interface ParsedTransfer {
  fromAddress?: string;
  toAddress?: string;
  value: bigint | null;
}

export function parseTransferLog(log: RpcLog, pxoContractAddress: string): ParsedTransfer | null {
  const addr = (log.address || '').toLowerCase();
  if (addr !== pxoContractAddress.toLowerCase()) return null;
  const topics = log.topics || [];
  if (topics[0] !== TRANSFER_TOPIC) return null;
  return {
    fromAddress: topics[1] ? '0x' + topics[1].slice(-40) : undefined,
    toAddress: topics[2] ? '0x' + topics[2].slice(-40) : undefined,
    value: log.data && log.data !== '0x' ? BigInt(log.data) : null,
  };
}

export interface ReceiptLookup {
  client: ThirdwebClient;
  chain: Chain;
  transactionHash: string;
  /** How long to keep polling for a receipt. Default 30s. */
  timeoutMs?: number;
}

export type ReceiptResult =
  | { ok: true; receipt: Awaited<ReturnType<typeof eth_getTransactionReceipt>>; from: string; to: string }
  | { ok: false; reason: string };

/**
 * Fetch a transaction and wait for a successful receipt.
 *
 * A pending transaction is NOT an error — it is "not yet", and the caller is
 * expected to say so rather than treating it as a failure.
 */
export async function fetchConfirmedTransfer(params: ReceiptLookup): Promise<ReceiptResult> {
  const { client, chain, transactionHash } = params;
  const rpcRequest = getRpcClient({ client, chain });

  const tx = await eth_getTransactionByHash(rpcRequest, {
    hash: transactionHash as `0x${string}`,
  });
  if (!tx) return { ok: false, reason: 'Transaction not found on this chain' };

  const deadline = Date.now() + (params.timeoutMs ?? 30_000);
  let receipt: Awaited<ReturnType<typeof eth_getTransactionReceipt>> | null = null;
  while (Date.now() < deadline) {
    try {
      receipt = await eth_getTransactionReceipt(rpcRequest, {
        hash: transactionHash as `0x${string}`,
      });
      if (receipt && receipt.status === 'success') break;
      if (receipt && receipt.status === 'reverted') {
        return { ok: false, reason: 'Transaction reverted on chain' };
      }
    } catch {
      // Not mined yet; keep waiting until the deadline.
    }
    await new Promise((r) => setTimeout(r, 2_000));
  }

  if (!receipt || receipt.status !== 'success') {
    return { ok: false, reason: 'Transaction is not confirmed yet' };
  }
  return {
    ok: true,
    receipt,
    from: (tx.from || '').toLowerCase(),
    to: (tx.to || '').toLowerCase(),
  };
}

/**
 * The largest PXO transfer into `toAddress` in this receipt, optionally
 * requiring a particular sender.
 *
 * Largest rather than first: a single transaction can carry several Transfer
 * events — the token's own fee leg is one — and the payment is the big one.
 * Returns 0n when there is no qualifying transfer.
 */
export function largestTransferTo(params: {
  receipt: { logs?: readonly RpcLog[] };
  pxoContractAddress: string;
  toAddress: string;
  fromAddress?: string;
}): bigint {
  const to = params.toAddress.toLowerCase();
  const from = params.fromAddress?.toLowerCase();
  let best = 0n;
  for (const log of params.receipt.logs || []) {
    const parsed = parseTransferLog(log, params.pxoContractAddress);
    if (!parsed || parsed.value === null) continue;
    if (parsed.toAddress !== to) continue;
    if (from && parsed.fromAddress !== from) continue;
    if (parsed.value > best) best = parsed.value;
  }
  return best;
}
