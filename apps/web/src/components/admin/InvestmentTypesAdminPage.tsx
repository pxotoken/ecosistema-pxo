import React, { useState } from 'react';
import { motion } from 'framer-motion';
import { Plus, Pencil, Trash2, Loader2, AlertCircle, Info } from 'lucide-react';
import {
  useInvestmentTypesAdmin,
  AdminInvestmentType,
  InvestmentTypeCreateInput,
} from '../../hooks/useInvestmentTypesAdmin';
import { InvestmentTypeModal } from './InvestmentTypeModal';

/**
 * Investment types — the cards on the Investments screen.
 *
 * Same shape as Fee by range and Maturity terms. The banner is the one piece
 * that has to be read: this APY is advertising, and the rate that actually
 * pays lives on the maturity term.
 */
export const InvestmentTypesAdminPage: React.FC = () => {
  const { types, loading, error, createType, updateType, deleteType } = useInvestmentTypesAdmin();
  const [selected, setSelected] = useState<AdminInvestmentType | null>(null);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const handleSave = async (input: InvestmentTypeCreateInput) => {
    if (selected) {
      // `name` is deliberately dropped: it is the product's URL and the API
      // refuses to change it.
      const { name: _unused, ...updates } = input;
      void _unused;
      await updateType(selected.id, updates);
    } else {
      await createType(input);
    }
  };

  const handleDelete = async (type: AdminInvestmentType) => {
    setDeletingId(type.id);
    try {
      await deleteType(type.id);
    } catch {
      // The hook has put the API's explanation into `error`, rendered above the
      // table. Swallowed so a refused delete is not an unhandled rejection.
    } finally {
      setDeletingId(null);
    }
  };

  const unconfigured = types.filter((t) => t.is_active && Number(t.apy_percent) === 0);

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-light-text dark:text-dark-text font-editorial">
            Investment types
          </h1>
          <p className="text-light-text-secondary dark:text-dark-text-secondary mt-1 text-sm">
            The products offered on the Investments screen — one card per active row.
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
          New investment
        </button>
      </div>

      <div className="flex items-start gap-3 rounded-lg border border-light-border dark:border-dark-border bg-light-glass dark:bg-dark-glass p-4">
        <Info className="w-5 h-5 flex-shrink-0 mt-0.5 text-light-text-secondary dark:text-dark-text-secondary" />
        <p className="text-sm text-light-text-secondary dark:text-dark-text-secondary">
          The APY here is <strong>the headline on the card</strong> — it is advertising, and it is
          not what a certificate earns. The rate that pays is the one on the maturity term the
          investor picks, under <strong>Maturity Terms</strong>. If the two disagree, the investor
          sees one number on the card and a different one on the next screen.
        </p>
      </div>

      {unconfigured.length > 0 && (
        <div className="flex items-start gap-3 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20 p-4">
          <AlertCircle className="w-5 h-5 flex-shrink-0 mt-0.5 text-amber-500" />
          <p className="text-sm text-amber-800 dark:text-amber-200">
            {unconfigured.length} live {unconfigured.length === 1 ? 'card is' : 'cards are'}{' '}
            advertising 0.00% APY. Set a headline rate, or hide{' '}
            {unconfigured.length === 1 ? 'it' : 'them'} until there is one.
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
        ) : types.length === 0 ? (
          <div className="p-10 text-center text-sm text-light-text-secondary dark:text-dark-text-secondary">
            No investments yet. Add one to put a card on the Investments screen.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-light-border dark:border-dark-border text-left text-light-text-secondary dark:text-dark-text-secondary">
                  <th className="px-4 py-3 font-medium">Display name</th>
                  <th className="px-4 py-3 font-medium">Identifier</th>
                  <th className="px-4 py-3 font-medium text-right">Headline APY</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">Updated</th>
                  <th className="px-4 py-3" />
                </tr>
              </thead>
              <tbody className="divide-y divide-light-border dark:divide-dark-border">
                {types.map((t) => (
                  <tr
                    key={t.id}
                    className={`text-light-text dark:text-dark-text ${t.is_active ? '' : 'opacity-60'}`}
                  >
                    <td className="px-4 py-3">{t.display_name}</td>
                    <td className="px-4 py-3 font-mono text-light-text-secondary dark:text-dark-text-secondary">
                      {t.name}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums">
                      {Number(t.apy_percent).toFixed(2)}%
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`text-xs px-2 py-1 rounded-full ${
                          t.is_active
                            ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                            : 'bg-light-glass dark:bg-dark-glass text-light-text-secondary dark:text-dark-text-secondary'
                        }`}
                      >
                        {t.is_active ? 'Live' : 'Hidden'}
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
                          aria-label={`Edit ${t.display_name}`}
                          className="p-2 rounded-lg text-light-text-secondary dark:text-dark-text-secondary hover:bg-light-glass dark:hover:bg-dark-glass transition-colors"
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(t)}
                          disabled={deletingId === t.id}
                          aria-label={`Delete ${t.display_name}`}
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

      <InvestmentTypeModal
        type={selected}
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onSave={handleSave}
      />
    </div>
  );
};
