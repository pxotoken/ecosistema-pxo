import { useState, useEffect, useCallback } from 'react';
import api, { getApiError } from '../lib/api';

/** Lowercase letters, digits and single hyphens — matches the API and the table's CHECK. */
export const INVESTMENT_SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export interface AdminInvestmentType {
  id: string;
  /** Slug, and the URL segment of the product page. Fixed after creation. */
  name: string;
  display_name: string;
  /** Headline percent as entered: 5.49 means 5.49% APY. Display only. */
  apy_percent: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export type InvestmentTypeCreateInput = Omit<
  AdminInvestmentType,
  'id' | 'created_at' | 'updated_at'
>;

/** `name` is absent: the API refuses a rename, since it is the product's URL. */
export type InvestmentTypeUpdateInput = Omit<InvestmentTypeCreateInput, 'name'>;

interface UseInvestmentTypesAdminResult {
  types: AdminInvestmentType[];
  loading: boolean;
  error: string | null;
  createType: (input: InvestmentTypeCreateInput) => Promise<AdminInvestmentType>;
  updateType: (
    id: string,
    updates: Partial<InvestmentTypeUpdateInput>,
  ) => Promise<AdminInvestmentType>;
  deleteType: (id: string) => Promise<void>;
  refetch: () => void;
}

/**
 * Admin view of `investment_types` — the cards on the Investments screen,
 * including inactive ones, which the investor-facing `useInvestmentTypes`
 * deliberately does not return.
 *
 * `apy_percent` is the headline on the card, not what a certificate earns.
 * The rate that pays is the one on the maturity term the investor picks.
 */
export const useInvestmentTypesAdmin = (): UseInvestmentTypesAdminResult => {
  const [types, setTypes] = useState<AdminInvestmentType[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const fetchTypes = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { data: result } = await api.get('/api/admin/investment-types');
      setTypes(result.data || []);
    } catch (err) {
      setError(getApiError(err, 'Failed to fetch investment types'));
      console.error('Error fetching investment types:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  const createType = useCallback(
    async (input: InvestmentTypeCreateInput): Promise<AdminInvestmentType> => {
      try {
        const { data: result } = await api.post('/api/admin/investment-types', input);
        await fetchTypes();
        return result.data;
      } catch (err) {
        const message = getApiError(err, 'Failed to create investment type');
        setError(message);
        throw new Error(message);
      }
    },
    [fetchTypes],
  );

  const updateType = useCallback(
    async (
      id: string,
      updates: Partial<InvestmentTypeUpdateInput>,
    ): Promise<AdminInvestmentType> => {
      try {
        const { data: result } = await api.put('/api/admin/investment-types', { id, ...updates });
        await fetchTypes();
        return result.data;
      } catch (err) {
        const message = getApiError(err, 'Failed to update investment type');
        setError(message);
        throw new Error(message);
      }
    },
    [fetchTypes],
  );

  const deleteType = useCallback(
    async (id: string): Promise<void> => {
      try {
        await api.delete(`/api/admin/investment-types?id=${encodeURIComponent(id)}`);
        await fetchTypes();
      } catch (err) {
        // A product with certificates against it cannot be deleted; the API
        // explains what to do instead, so surface that message verbatim.
        const message = getApiError(err, 'Failed to delete investment type');
        setError(message);
        throw new Error(message);
      }
    },
    [fetchTypes],
  );

  useEffect(() => {
    fetchTypes();
  }, [fetchTypes]);

  return {
    types,
    loading,
    error,
    createType,
    updateType,
    deleteType,
    refetch: fetchTypes,
  };
};
