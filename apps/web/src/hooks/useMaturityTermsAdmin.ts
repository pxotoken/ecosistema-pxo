import { useState, useEffect, useCallback } from 'react';
import api, { getApiError } from '../lib/api';

export interface AdminMaturityTerm {
  id: string;
  label: string;
  term_days: number;
  /** ANNUALIZED percent as entered: 7.5 means 7.5% per year. */
  baseline_annual_yield_percent: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export type MaturityTermInput = Omit<
  AdminMaturityTerm,
  'id' | 'created_at' | 'updated_at'
>;

interface UseMaturityTermsAdminResult {
  terms: AdminMaturityTerm[];
  loading: boolean;
  error: string | null;
  createTerm: (input: MaturityTermInput) => Promise<AdminMaturityTerm>;
  updateTerm: (id: string, updates: Partial<MaturityTermInput>) => Promise<AdminMaturityTerm>;
  deleteTerm: (id: string) => Promise<void>;
  refetch: () => void;
}

/**
 * Admin view of `maturity_terms` — includes inactive ones, which the
 * user-facing `useMaturityTerms` in useFixedTermCds.ts deliberately does not.
 *
 * These rates are live: each is snapshotted onto the certificates opened
 * against it. Editing one changes what future certificates earn; it does not
 * touch certificates already open.
 */
export const useMaturityTermsAdmin = (): UseMaturityTermsAdminResult => {
  const [terms, setTerms] = useState<AdminMaturityTerm[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const fetchTerms = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { data: result } = await api.get('/api/admin/maturity-terms');
      setTerms(result.data || []);
    } catch (err) {
      setError(getApiError(err, 'Failed to fetch maturity terms'));
      console.error('Error fetching maturity terms:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  const createTerm = useCallback(
    async (input: MaturityTermInput): Promise<AdminMaturityTerm> => {
      try {
        const { data: result } = await api.post('/api/admin/maturity-terms', input);
        await fetchTerms();
        return result.data;
      } catch (err) {
        const message = getApiError(err, 'Failed to create maturity term');
        setError(message);
        throw new Error(message);
      }
    },
    [fetchTerms],
  );

  const updateTerm = useCallback(
    async (id: string, updates: Partial<MaturityTermInput>): Promise<AdminMaturityTerm> => {
      try {
        const { data: result } = await api.put('/api/admin/maturity-terms', { id, ...updates });
        await fetchTerms();
        return result.data;
      } catch (err) {
        const message = getApiError(err, 'Failed to update maturity term');
        setError(message);
        throw new Error(message);
      }
    },
    [fetchTerms],
  );

  const deleteTerm = useCallback(
    async (id: string): Promise<void> => {
      try {
        await api.delete(`/api/admin/maturity-terms?id=${encodeURIComponent(id)}`);
        await fetchTerms();
      } catch (err) {
        // A term with certificates against it cannot be deleted; the API
        // explains what to do instead, so that message is worth surfacing
        // verbatim rather than replacing with a generic failure.
        const message = getApiError(err, 'Failed to delete maturity term');
        setError(message);
        throw new Error(message);
      }
    },
    [fetchTerms],
  );

  useEffect(() => {
    fetchTerms();
  }, [fetchTerms]);

  return {
    terms,
    loading,
    error,
    createTerm,
    updateTerm,
    deleteTerm,
    refetch: fetchTerms,
  };
};
