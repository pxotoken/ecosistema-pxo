import { useState, useEffect, useCallback } from 'react';
import api, { getApiError } from '../lib/api';

export interface StuckPayout {
  id: string;
  user_id: string;
  principal_pxo: string | null;
  term_days: number;
  annual_yield_percent: number;
  status: 'PAYOUT_FAILED' | 'REDEEMING';
  chain_id: number;
  user_address: string | null;
  deposit_date: string | null;
  maturity_date: string | null;
  matured_at: string | null;
  interest_pxo: string | null;
  payout_pxo: string | null;
  payout_tx_hash: string | null;
  failure_reason: string | null;
  updated_at: string;
  /** Principal + interest at maturity, computed by the API. */
  owed_pxo: string | null;
  treasury_address: string | null;
  users: { mail: string | null; wallet_address: string | null } | null;
}

interface UseCdPayoutsResult {
  payouts: StuckPayout[];
  loading: boolean;
  error: string | null;
  busyId: string | null;
  settle: (id: string, transactionHash: string) => Promise<void>;
  release: (id: string, note: string) => Promise<void>;
  refetch: () => void;
}

/**
 * Certificate payouts that stopped and are waiting for a person.
 *
 * Neither action here sends PXO: `settle` records a payment that already
 * happened (the API verifies the hash on-chain first), and `release` hands the
 * certificate back so the investor can redeem through the ordinary path.
 */
export const useCdPayouts = (): UseCdPayoutsResult => {
  const [payouts, setPayouts] = useState<StuckPayout[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const fetchPayouts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { data: result } = await api.get('/api/admin/cd-payouts');
      setPayouts(result.data || []);
    } catch (err) {
      setError(getApiError(err, 'Failed to load stuck payouts'));
    } finally {
      setLoading(false);
    }
  }, []);

  const settle = useCallback(
    async (id: string, transactionHash: string) => {
      setBusyId(id);
      setError(null);
      try {
        await api.post(`/api/admin/cd-payouts/${id}/settle`, { transactionHash });
        await fetchPayouts();
      } catch (err) {
        // The API's refusals are specific — wrong hash, wrong amount, already
        // settled — and more useful than anything generic put in their place.
        const message = getApiError(err, 'Could not settle this certificate');
        setError(message);
        throw new Error(message);
      } finally {
        setBusyId(null);
      }
    },
    [fetchPayouts],
  );

  const release = useCallback(
    async (id: string, note: string) => {
      setBusyId(id);
      setError(null);
      try {
        await api.post(`/api/admin/cd-payouts/${id}/release`, { note });
        await fetchPayouts();
      } catch (err) {
        const message = getApiError(err, 'Could not release this certificate');
        setError(message);
        throw new Error(message);
      } finally {
        setBusyId(null);
      }
    },
    [fetchPayouts],
  );

  useEffect(() => {
    fetchPayouts();
  }, [fetchPayouts]);

  return { payouts, loading, error, busyId, settle, release, refetch: fetchPayouts };
};
