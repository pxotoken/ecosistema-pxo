import React, { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { X } from 'lucide-react';
import { AdminMaturityTerm, MaturityTermInput } from '../../hooks/useMaturityTermsAdmin';

interface MaturityTermModalProps {
  term: AdminMaturityTerm | null;
  isOpen: boolean;
  onClose: () => void;
  onSave: (input: MaturityTermInput) => Promise<void>;
}

/**
 * Numeric fields are STRINGS while editing — same reason as FeeRangeModal:
 * holding them as numbers turns a cleared box into a 0 that the user then has
 * to type around. Parsed once, on submit.
 */
interface Draft {
  label: string;
  term_days: string;
  baseline_annual_yield_percent: string;
  is_active: boolean;
}

const EMPTY: Draft = {
  label: '',
  term_days: '',
  baseline_annual_yield_percent: '',
  is_active: true,
};

export const MaturityTermModal: React.FC<MaturityTermModalProps> = ({
  term,
  isOpen,
  onClose,
  onSave,
}) => {
  const [form, setForm] = useState<Draft>(EMPTY);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setForm(
      term
        ? {
            label: term.label,
            term_days: String(term.term_days),
            baseline_annual_yield_percent: String(term.baseline_annual_yield_percent),
            is_active: term.is_active,
          }
        : EMPTY,
    );
    setError(null);
  }, [term, isOpen]);

  if (!isOpen) return null;

  /** Mirrors the API and the table's CHECK constraints. */
  const parse = (): { input: MaturityTermInput } | { error: string } => {
    const label = form.label.trim();
    if (!label) return { error: 'Enter a label — this is what the user sees in the dropdown.' };
    if (label.length > 64) return { error: 'Label must be 64 characters or fewer.' };

    const term_days = Number.parseInt(form.term_days, 10);
    const yieldPercent = Number.parseFloat(form.baseline_annual_yield_percent);

    // An empty box is genuinely empty rather than silently 0, so it is named
    // as missing instead of passing as a valid zero.
    if (!Number.isFinite(term_days)) return { error: 'Enter the term in days.' };
    if (term_days <= 0) return { error: 'Term must be at least one day.' };
    if (!Number.isFinite(yieldPercent)) return { error: 'Enter an annual yield.' };
    if (yieldPercent < 0 || yieldPercent > 100) {
      return { error: 'Annual yield must be between 0 and 100.' };
    }

    return {
      input: {
        label,
        term_days,
        baseline_annual_yield_percent: yieldPercent,
        is_active: form.is_active,
      },
    };
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parse();
    if ('error' in parsed) {
      setError(parsed.error);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSave(parsed.input);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save');
    } finally {
      setSaving(false);
    }
  };

  const inputClass =
    'w-full px-4 py-2 bg-light-glass dark:bg-dark-glass border border-light-border dark:border-dark-border rounded-lg text-light-text dark:text-dark-text focus:outline-none focus:ring-2 focus:ring-brand-accent';

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 px-4 py-6 overflow-y-auto">
      <motion.div
        initial={{ opacity: 0, scale: 0.97 }}
        animate={{ opacity: 1, scale: 1 }}
        className="bg-light-surface dark:bg-dark-surface w-full max-w-lg rounded-2xl border border-light-border dark:border-dark-border p-6"
      >
        <div className="flex items-center justify-between mb-5">
          <h3 className="text-lg font-semibold text-light-text dark:text-dark-text">
            {term ? 'Edit maturity term' : 'New maturity term'}
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="text-light-text-secondary dark:text-dark-text-secondary hover:opacity-80"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label
              htmlFor="term-label"
              className="block text-sm font-medium text-light-text dark:text-dark-text mb-2"
            >
              Label
            </label>
            <input
              id="term-label"
              type="text"
              value={form.label}
              onChange={(e) => setForm({ ...form, label: e.target.value })}
              maxLength={64}
              placeholder="91 days"
              className={inputClass}
            />
            <p className="mt-1 text-xs text-light-text-secondary dark:text-dark-text-secondary">
              Shown in the investor's dropdown. Free text — it does not have to match the day count.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="term-days"
                className="block text-sm font-medium text-light-text dark:text-dark-text mb-2"
              >
                Term (days)
              </label>
              <input
                id="term-days"
                type="number"
                min="1"
                step="1"
                value={form.term_days}
                onChange={(e) => setForm({ ...form, term_days: e.target.value })}
                placeholder="91"
                className={inputClass}
              />
            </div>
            <div>
              <label
                htmlFor="term-yield"
                className="block text-sm font-medium text-light-text dark:text-dark-text mb-2"
              >
                Annual yield % (7.5 = 7.5%)
              </label>
              <input
                id="term-yield"
                type="number"
                min="0"
                max="100"
                step="any"
                value={form.baseline_annual_yield_percent}
                onChange={(e) =>
                  setForm({ ...form, baseline_annual_yield_percent: e.target.value })
                }
                placeholder="7.5"
                className={inputClass}
              />
            </div>
          </div>

          <div className="flex items-start gap-3 rounded-lg border border-light-border dark:border-dark-border p-3">
            <input
              id="term-active"
              type="checkbox"
              checked={form.is_active}
              onChange={(e) => setForm({ ...form, is_active: e.target.checked })}
              className="mt-0.5 h-4 w-4 accent-pxo-primary"
            />
            <label htmlFor="term-active" className="text-sm text-light-text dark:text-dark-text">
              Available to investors
              <span className="block text-xs text-light-text-secondary dark:text-dark-text-secondary">
                Unchecking removes it from the dropdown. Certificates already open keep their own
                term and rate.
              </span>
            </label>
          </div>

          {error && <p className="text-sm text-red-500">{error}</p>}

          <div className="flex gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 py-2 px-4 border border-light-border dark:border-dark-border rounded-lg text-light-text dark:text-dark-text hover:bg-light-glass dark:hover:bg-dark-glass transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="flex-1 py-2 px-4 rounded-lg bg-pxo-primary text-white font-medium hover:bg-pxo-primary/90 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {saving ? 'Saving…' : 'Save'}
            </button>
          </div>
        </form>
      </motion.div>
    </div>
  );
};
