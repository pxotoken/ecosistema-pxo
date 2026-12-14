import React, { useState } from 'react';
import { motion } from 'framer-motion';
import { Plus, Pencil, Trash2, Loader2, AlertCircle, Info } from 'lucide-react';
import {
  useMaturityTermsAdmin,
  AdminMaturityTerm,
  MaturityTermInput,
} from '../../hooks/useMaturityTermsAdmin';
import { MaturityTermModal } from './MaturityTermModal';

/**
 * Maturity terms — the tenors and rates behind the Investments dropdown.
 *
 * Shaped like the Fee by range screen, but the banner says the opposite thing,
 * and that difference is the point: fee ranges are a scratchpad nothing reads,
 * while a rate here is copied onto every certificate opened against the term
 * and is what the maturity worker will pay.
 */
export const MaturityTermsAdminPage: React.FC = () => {
  const { terms, loading, error, createTerm, updateTerm, deleteTerm } = useMaturityTermsAdmin();
  const [selected, setSelected] = useState<AdminMaturityTerm | null>(null);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const handleSave = async (input: MaturityTermInput) => {
    if (selected) await updateTerm(selected.id, input);
    else await createTerm(input);
  };

  const handleDelete = async (term: AdminMaturityTerm) => {
    setDeletingId(term.id);
    try {
      await deleteTerm(term.id);
    } catch {
      // The hook has put the API's explanation into `error`, which the banner
      // above the table renders. Swallowed here so a refused delete does not
      // surface as an unhandled rejection.
    } finally {
      setDeletingId(null);
    }
  };

  const unconfigured = terms.filter((t) => t.is_active && Number(t.baseline_annual_yield_percent) === 0);

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-light-text dark:text-dark-text font-editorial">
            Maturity terms
          </h1>
          <p className="text-light-text-secondary dark:text-dark-text-secondary mt-1 text-sm">
            The tenors and annual rates investors can choose when locking PXO.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setSelected(null);
            setIsModalOpen(true);
          }}
          className="inline-flex items-center gap-2 shrink-0 px-4 py-2 rounded-lg bg-pxo-primary text-white text-sm font-medium hover:bg-pxo-primary/90 transition-colors"
        >
          <Plus className="w-4 h-4" />
          New term
        </button>
      </div>

      <div className="flex items-start gap-3 rounded-lg border border-light-border dark:border-dark-border bg-light-glass dark:bg-dark-glass p-4">
        <Info className="w-5 h-5 flex-shrink-0 mt-0.5 text-light-text-secondary dark:text-dark-text-secondary" />
        <p className="text-sm text-light-text-secondary dark:text-dark-text-secondary">
          These rates are <strong>live</strong>. A rate is copied onto each certificate at the
          moment it is opened, so a change here affects new certificates only — the ones already
          open keep the rate they were sold at. The rate shown on the Investments card comes from
          a separate field on the investment type; <strong>this</strong> is the one that pays.
        </p>
      </div>

      {unconfigured.length > 0 && (
        <div className="flex items-start gap-3 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20 p-4">
          <AlertCircle className="w-5 h-5 flex-shrink-0 mt-0.5 text-amber-500" />
          <p className="text-sm text-amber-800 dark:text-amber-200">
            {unconfigured.length} active {unconfigured.length === 1 ? 'term is' : 'terms are'} set
            to 0% — investors can select {unconfigured.length === 1 ? 'it' : 'them'} and earn
            nothing. Set a rate, or make {unconfigured.length === 1 ? 'it' : 'them'} unavailable.
          </p>
        </div>
      )}

      {error && (
        <div className="flex items-center gap-2 rounded-lg border border-red-300 dark:border-red-700 bg-red-50 dark:bg-red-900/20 p-3">
          <AlertCircle className="w-5 h-5 text-red-500 flex-shrink-0" />
          <span className="text-sm text-red-700 dark:text-red-300">{error}</span>
        </div>
      )}

      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        className="bg-light-surface dark:bg-dark-surface rounded-xl border border-light-border dark:border-dark-border overflow-hidden"
      >
        {loading ? (
          <div className="flex items-center justify-center gap-2 p-10 text-light-text-secondary dark:text-dark-text-secondary">
            <Loader2 className="w-5 h-5 animate-spin" />
            <span className="text-sm">Loading…</span>
          </div>
        ) : terms.length === 0 ? (
          <div className="p-10 text-center text-sm text-light-text-secondary dark:text-dark-text-secondary">
            No terms yet. Add one to give investors something to choose.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-light-border dark:border-dark-border text-left text-light-text-secondary dark:text-dark-text-secondary">
                  <th className="px-4 py-3 font-medium">Label</th>
                  <th className="px-4 py-3 font-medium text-right">Days</th>
                  <th className="px-4 py-3 font-medium text-right">Annual yield</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">Updated</th>
                  <th className="px-4 py-3" />
                </tr>
              </thead>
              <tbody className="divide-y divide-light-border dark:divide-dark-border">
                {terms.map((t) => (
                  <tr
                    key={t.id}
                    className={`text-light-text dark:text-dark-text ${t.is_active ? '' : 'opacity-60'}`}
                  >
                    <td className="px-4 py-3">{t.label}</td>
                    <td className="px-4 py-3 text-right tabular-nums">{t.term_days}</td>
                    <td className="px-4 py-3 text-right tabular-nums">
                      {Number(t.baseline_annual_yield_percent).toFixed(2)}%
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`text-xs px-2 py-1 rounded-full ${
                          t.is_active
                            ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                            : 'bg-light-glass dark:bg-dark-glass text-light-text-secondary dark:text-dark-text-secondary'
                        }`}
                      >
                        {t.is_active ? 'Available' : 'Hidden'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-light-text-secondary dark:text-dark-text-secondary">
                      {t.updated_at ? new Date(t.updated_at).toLocaleDateString() : '—'}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center justify-end gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            setSelected(t);
                            setIsModalOpen(true);
                          }}
                          aria-label={`Edit ${t.label}`}
                          className="p-2 rounded-lg text-light-text-secondary dark:text-dark-text-secondary hover:bg-light-glass dark:hover:bg-dark-glass transition-colors"
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(t)}
                          disabled={deletingId === t.id}
                          aria-label={`Delete ${t.label}`}
                          className="p-2 rounded-lg text-red-500 hover:bg-red-500/10 disabled:opacity-50 transition-colors"
                        >
                          {deletingId === t.id ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : (
                            <Trash2 className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </motion.div>

      <MaturityTermModal
        term={selected}
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onSave={handleSave}
      />
    </div>
  );
};
