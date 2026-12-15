import { useState, useEffect, useCallback } from 'react';
import api, { getApiError } from '../lib/api';

export interface MaturityTerm {
  id: string;
  label: string;
  term_days: number;
  baseline_annual_yield_percent: number;
}

export type FixedTermCdStatus =
  | 'AWAITING_PXO'
  | 'ACTIVE'
  | 'MATURED'
  | 'REDEEMING'
  | 'PAID'
  | 'RENEWED'
  | 'PAYOUT_FAILED'
  | 'FAILED'
  | 'CANCELLED';

export interface FixedTermCd {
  id: string;
  requested_pxo: string;
  principal_pxo: string | null;
  term_days: number;
  annual_yield_percent: number;
  status: FixedTermCdStatus;
  matured: boolean;
  chain_id: number;
  lock_tx_hash: string | null;
  deposit_date: string | null;
  maturity_date: string | null;
  matured_at: string | null;
  renewed_from_id: string | null;
  interest_pxo: string | null;
  payout_pxo: string | null;
  payout_tx_hash: string | null;
  paid_at: string | null;
  failure_reason: string | null;
  created_at: string;
  /**
   * Interest figures, computed by the API so the formula lives in one place —
   * the same place that pays it out. Null until the certificate is funded.
   */
  elapsed_days: number | null;
  accrued_interest_pxo: string | null;
  current_value_pxo: string | null;
  interest_at_maturity_pxo: string | null;
  total_at_maturity_pxo: string | null;
}

/**
 * The maturity terms behind the dropdown.
 *
 * Rates come from the `maturity_terms` table and are seeded at 0% — there is
 * no admin screen for them yet, so until the CFO runs an UPDATE the dropdown
 * honestly shows 0.00% per year rather than a number nobody approved.
 */
export function useMaturityTerms() {
  const [terms, setTerms] = useState<MaturityTerm[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchTerms = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { data } = await api.get<{ data: MaturityTerm[] }>('/api/exchange/cd/terms');
      setTerms(data.data ?? []);
    } catch (err) {
      setError(getApiError(err, 'Could not load the available terms'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchTerms();
  }, [fetchTerms]);

  return { terms, loading, error, refetch: fetchTerms };
}

/** The signed-in user's certificates, newest first. */
export function useFixedTermCds() {
  const [cds, setCds] = useState<FixedTermCd[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /** Which certificate has an action in flight, so only its buttons lock. */
  const [busyId, setBusyId] = useState<string | null>(null);

  const fetchCds = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { data } = await api.get<{ data: FixedTermCd[] }>('/api/exchange/cd/locks');
      setCds(data.data ?? []);
    } catch (err) {
      setError(getApiError(err, 'Could not load your certificates'));
    } finally {
      setLoading(false);
    }
  }, []);

  const redeem = useCallback(
    async (id: string) => {
      setBusyId(id);
      setError(null);
      try {
        const { data } = await api.post(`/api/exchange/cd/locks/${id}/redeem`, {});
        await fetchCds();
        return data as { payoutPxo: string; interestPxo: string; payoutTxHash: string };
      } catch (err) {
        const message = getApiError(err, 'Could not redeem this certificate');
        setError(message);
        throw new Error(message);
      } finally {
        setBusyId(null);
      }
    },
    [fetchCds],
  );

  const renew = useCallback(
    async (id: string) => {
      setBusyId(id);
      setError(null);
      try {
        const { data } = await api.post(`/api/exchange/cd/locks/${id}/renew`, {});
        await fetchCds();
        return data as { cdId: string; principalPxo: string; maturityDate: string };
      } catch (err) {
        const message = getApiError(err, 'Could not renew this certificate');
        setError(message);
        throw new Error(message);
      } finally {
        setBusyId(null);
      }
    },
    [fetchCds],
  );

  useEffect(() => {
    fetchCds();
  }, [fetchCds]);

  return { cds, loading, error, busyId, redeem, renew, refetch: fetchCds };
}
