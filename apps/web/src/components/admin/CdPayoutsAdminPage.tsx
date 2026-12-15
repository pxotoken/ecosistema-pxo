import React, { useState } from 'react';
import { motion } from 'framer-motion';
import { AlertCircle, AlertTriangle, ExternalLink, Loader2, RefreshCw } from 'lucide-react';
import { useCdPayouts, StuckPayout } from '../../hooks/useCdPayouts';
import { getExplorerAddressUrl } from '../../lib/explorer';

function fmtPxo(value: string | null): string {
  if (value === null) return '—';
  const n = Number(value);
  if (!Number.isFinite(n)) return value;
  return n.toLocaleString('en-US', { maximumFractionDigits: 6 });
}

function fmtWhen(value: string | null): string {
  if (!value) return '—';
  return new Date(value).toLocaleString();
}

/**
 * Stuck certificate payouts.
 *
 * A redemption that fails after claiming is left where it stopped rather than
 * retried, because a retry that pays twice is worse than a payout that waits.
 * This is where those land so somebody can finish them.
 *
 * The screen's job is to get an operator to the chain and back: it shows the
 * investor's address, the treasury it should have come from, and the exact
 * amount owed, with explorer links for both. Everything after that is one of
 * two answers — it was paid, or it was not — and the buttons are those two
 * answers, neither of which sends PXO.
 */
export const CdPayoutsAdminPage: React.FC = () => {
  const { payouts, loading, error, busyId, settle, release, refetch } = useCdPayouts();
  const [hashDraft, setHashDraft] = useState<Record<string, string>>({});
  const [noteDraft, setNoteDraft] = useState<Record<string, string>>({});
  const [openAction, setOpenAction] = useState<Record<string, 'settle' | 'release' | null>>({});

  const setAction = (id: string, action: 'settle' | 'release' | null) =>
    setOpenAction((prev) => ({ ...prev, [id]: action }));

  const handleSettle = async (cd: StuckPayout) => {
    try {
      await settle(cd.id, hashDraft[cd.id] ?? '');
      setHashDraft((prev) => ({ ...prev, [cd.id]: '' }));
      setAction(cd.id, null);
    } catch {
      // Message is already in the page-level error banner.
    }
  };

  const handleRelease = async (cd: StuckPayout) => {
    try {
      await release(cd.id, noteDraft[cd.id] ?? '');
      setNoteDraft((prev) => ({ ...prev, [cd.id]: '' }));
      setAction(cd.id, null);
    } catch {
      // As above.
    }
  };

  const inputClass =
    'w-full px-3 py-2 bg-light-glass dark:bg-dark-glass border border-light-border dark:border-dark-border rounded-lg text-sm text-light-text dark:text-dark-text focus:outline-none focus:ring-2 focus:ring-brand-accent';

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-light-text dark:text-dark-text font-editorial">
            Stuck payouts
          </h1>
          <p className="text-light-text-secondary dark:text-dark-text-secondary mt-1 text-sm">
            Certificate redemptions that stopped partway and are waiting on a person.
          </p>
        </div>
        <button
          type="button"
          onClick={refetch}
          className="inline-flex items-center gap-2 shrink-0 px-4 py-2 rounded-lg border border-light-border dark:border-dark-border text-sm font-medium text-light-text dark:text-dark-text hover:bg-light-glass dark:hover:bg-dark-glass transition-colors"
        >
          <RefreshCw className="w-4 h-4" />
          Refresh
        </button>
      </div>

      <div className="flex items-start gap-3 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20 p-4">
        <AlertTriangle className="w-5 h-5 flex-shrink-0 mt-0.5 text-amber-500" />
        <div className="text-sm text-amber-800 dark:text-amber-200 space-y-1">
          <p>
            <strong>Check the chain before you touch either button.</strong> A redemption lands here
            precisely because nobody knows whether the PXO left the treasury.
          </p>
          <p>
            Open the investor's address, look for a transfer from the treasury for the amount owed,
            then: <strong>Mark as paid</strong> if you find one — the hash is verified before it is
            accepted — or <strong>Release</strong> if you do not, which lets the investor redeem
            again. Releasing one that was already paid pays it twice.
          </p>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-lg border border-red-300 dark:border-red-700 bg-red-50 dark:bg-red-900/20 p-3">
          <AlertCircle className="w-5 h-5 text-red-500 flex-shrink-0" />
          <span className="text-sm text-red-700 dark:text-red-300">{error}</span>
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center gap-2 p-10 text-light-text-secondary dark:text-dark-text-secondary">
          <Loader2 className="w-5 h-5 animate-spin" />
          <span className="text-sm">Loading…</span>
        </div>
      ) : payouts.length === 0 ? (
        <div className="bg-light-surface dark:bg-dark-surface rounded-xl border border-light-border dark:border-dark-border p-10 text-center">
          <p className="text-sm text-light-text-secondary dark:text-dark-text-secondary">
            Nothing stuck. Every certificate redemption has completed.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {payouts.map((cd) => (
            <motion.div
              key={cd.id}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              className="bg-light-surface dark:bg-dark-surface rounded-xl border border-light-border dark:border-dark-border p-5 space-y-4"
            >
              <div className="flex items-start justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-lg font-semibold text-light-text dark:text-dark-text">
                      {fmtPxo(cd.owed_pxo)} PXO owed
                    </span>
                    <span
                      className={`text-xs px-2 py-1 rounded-full ${
                        cd.status === 'PAYOUT_FAILED'
                          ? 'bg-red-500/10 text-red-600 dark:text-red-400'
                          : 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
                      }`}
                    >
                      {cd.status === 'PAYOUT_FAILED' ? 'Payout failed' : 'Stuck mid-redemption'}
                    </span>
                  </div>
                  <p className="text-xs text-light-text-secondary dark:text-dark-text-secondary mt-1">
                    {cd.users?.mail ?? cd.user_id} · {cd.term_days} days ·{' '}
                    {Number(cd.annual_yield_percent).toFixed(2)}% · stuck since {fmtWhen(cd.updated_at)}
                  </p>
                </div>
              </div>

              <div className="grid gap-2 text-xs text-light-text-secondary dark:text-dark-text-secondary sm:grid-cols-2">
                <div>
                  Investor wallet:{' '}
                  {cd.user_address ? (
                    <a
                      href={getExplorerAddressUrl(cd.chain_id, cd.user_address)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-mono text-pxo-primary dark:text-dark-text hover:underline"
                    >
                      {cd.user_address.slice(0, 8)}…{cd.user_address.slice(-6)}
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  ) : (
                    '—'
                  )}
                </div>
                <div>
                  Treasury:{' '}
                  {cd.treasury_address ? (
                    <a
                      href={getExplorerAddressUrl(cd.chain_id, cd.treasury_address)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-mono text-pxo-primary dark:text-dark-text hover:underline"
                    >
                      {cd.treasury_address.slice(0, 8)}…{cd.treasury_address.slice(-6)}
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  ) : (
                    '—'
                  )}
                </div>
                <div>Principal: {fmtPxo(cd.principal_pxo)} PXO</div>
                <div>Matured: {fmtWhen(cd.matured_at)}</div>
              </div>

              {cd.failure_reason && (
                <p className="text-xs rounded-lg bg-light-glass dark:bg-dark-glass p-3 font-mono text-light-text-secondary dark:text-dark-text-secondary">
                  {cd.failure_reason}
                </p>
              )}

              {openAction[cd.id] === 'settle' && (
                <div className="space-y-2 rounded-lg border border-light-border dark:border-dark-border p-3">
                  <label
                    htmlFor={`hash-${cd.id}`}
                    className="block text-sm font-medium text-light-text dark:text-dark-text"
                  >
                    Transaction hash of the payment you found
                  </label>
                  <input
                    id={`hash-${cd.id}`}
                    type="text"
                    value={hashDraft[cd.id] ?? ''}
                    onChange={(e) =>
                      setHashDraft((prev) => ({ ...prev, [cd.id]: e.target.value.trim() }))
                    }
                    placeholder="0x…"
                    className={`${inputClass} font-mono`}
                  />
                  <p className="text-xs text-light-text-secondary dark:text-dark-text-secondary">
                    Checked on-chain before it is accepted: it must be a transfer from the treasury
                    to this investor for {fmtPxo(cd.owed_pxo)} PXO.
                  </p>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => setAction(cd.id, null)}
                      className="flex-1 py-2 px-3 text-sm border border-light-border dark:border-dark-border rounded-lg text-light-text dark:text-dark-text hover:bg-light-glass dark:hover:bg-dark-glass transition-colors"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleSettle(cd)}
                      disabled={busyId === cd.id || !(hashDraft[cd.id] ?? '').length}
                      className="flex-1 inline-flex items-center justify-center gap-2 py-2 px-3 text-sm rounded-lg bg-pxo-primary text-white font-medium hover:bg-pxo-primary/90 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                    >
                      {busyId === cd.id && <Loader2 className="w-4 h-4 animate-spin" />}
                      Verify and mark paid
                    </button>
                  </div>
                </div>
              )}

              {openAction[cd.id] === 'release' && (
                <div className="space-y-2 rounded-lg border border-red-300 dark:border-red-700 p-3">
                  <label
                    htmlFor={`note-${cd.id}`}
                    className="block text-sm font-medium text-light-text dark:text-dark-text"
                  >
                    What did you check?
                  </label>
                  <input
                    id={`note-${cd.id}`}
                    type="text"
                    value={noteDraft[cd.id] ?? ''}
                    onChange={(e) =>
                      setNoteDraft((prev) => ({ ...prev, [cd.id]: e.target.value }))
                    }
                    placeholder="No transfer from treasury on Polygonscan between 14:02 and now"
                    className={inputClass}
                  />
                  <p className="text-xs text-red-600 dark:text-red-400">
                    This hands the certificate back to the investor to redeem again. If the PXO did
                    leave the treasury, they will be paid twice. Your note and wallet address are
                    recorded on the certificate.
                  </p>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => setAction(cd.id, null)}
                      className="flex-1 py-2 px-3 text-sm border border-light-border dark:border-dark-border rounded-lg text-light-text dark:text-dark-text hover:bg-light-glass dark:hover:bg-dark-glass transition-colors"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleRelease(cd)}
                      disabled={busyId === cd.id || !(noteDraft[cd.id] ?? '').trim().length}
                      className="flex-1 inline-flex items-center justify-center gap-2 py-2 px-3 text-sm rounded-lg bg-red-600 text-white font-medium hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                    >
                      {busyId === cd.id && <Loader2 className="w-4 h-4 animate-spin" />}
                      Release to investor
                    </button>
                  </div>
                </div>
              )}

              {!openAction[cd.id] && (
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setAction(cd.id, 'settle')}
                    className="flex-1 py-2 px-3 text-sm rounded-lg bg-pxo-primary text-white font-medium hover:bg-pxo-primary/90 transition-colors"
                  >
                    It was paid — mark as paid
                  </button>
                  <button
                    type="button"
                    onClick={() => setAction(cd.id, 'release')}
                    className="flex-1 py-2 px-3 text-sm rounded-lg border border-red-300 dark:border-red-700 text-red-600 dark:text-red-400 font-medium hover:bg-red-500/10 transition-colors"
                  >
                    It was not paid — release
                  </button>
                </div>
              )}
            </motion.div>
          ))}
        </div>
      )}
    </div>
  );
};
