import React, { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { X } from 'lucide-react';
import {
  AdminInvestmentType,
  InvestmentTypeCreateInput,
  INVESTMENT_SLUG_RE,
} from '../../hooks/useInvestmentTypesAdmin';

interface InvestmentTypeModalProps {
  type: AdminInvestmentType | null;
  isOpen: boolean;
  onClose: () => void;
  /** On edit, `name` is sent back unchanged — the API refuses a rename. */
  onSave: (input: InvestmentTypeCreateInput) => Promise<void>;
}

/** Numeric fields stay strings while editing — see FeeRangeModal for why. */
interface Draft {
  name: string;
  display_name: string;
  apy_percent: string;
  is_active: boolean;
}

const EMPTY: Draft = {
  name: '',
  display_name: '',
  apy_percent: '',
  is_active: true,
};

export const InvestmentTypeModal: React.FC<InvestmentTypeModalProps> = ({
  type,
  isOpen,
  onClose,
  onSave,
}) => {
  const [form, setForm] = useState<Draft>(EMPTY);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isEdit = Boolean(type);

  useEffect(() => {
    if (!isOpen) return;
    setForm(
      type
        ? {
            name: type.name,
            display_name: type.display_name,
            apy_percent: String(type.apy_percent),
            is_active: type.is_active,
          }
        : EMPTY,
    );
    setError(null);
  }, [type, isOpen]);

  if (!isOpen) return null;

  /** Mirrors the API and the table's CHECK constraints. */
  const parse = (): { input: InvestmentTypeCreateInput } | { error: string } => {
    const display_name = form.display_name.trim();
    if (!display_name) return { error: 'Enter a display name — this is what the card shows.' };
    if (display_name.length > 64) return { error: 'Display name must be 64 characters or fewer.' };

    if (!isEdit && !INVESTMENT_SLUG_RE.test(form.name)) {
      return {
        error: 'Identifier must be lowercase letters, digits and single hyphens — e.g. "pxo-bond".',
      };
    }

    const apy = Number.parseFloat(form.apy_percent);
    if (!Number.isFinite(apy)) return { error: 'Enter a headline APY.' };
    if (apy < 0 || apy > 100) return { error: 'APY must be between 0 and 100.' };

    return {
      input: {
        name: form.name,
        display_name,
        apy_percent: apy,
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
            {isEdit ? 'Edit investment' : 'New investment'}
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
              htmlFor="inv-display-name"
              className="block text-sm font-medium text-light-text dark:text-dark-text mb-2"
            >
              Display name
            </label>
            <input
              id="inv-display-name"
              type="text"
              value={form.display_name}
              onChange={(e) => setForm({ ...form, display_name: e.target.value })}
              maxLength={64}
              placeholder="CETES"
              className={inputClass}
            />
            <p className="mt-1 text-xs text-light-text-secondary dark:text-dark-text-secondary">
              Shown on the card and as the title of the product page. Safe to change at any time.
            </p>
          </div>

          <div>
            <label
              htmlFor="inv-name"
              className="block text-sm font-medium text-light-text dark:text-dark-text mb-2"
            >
              Identifier {isEdit && <span className="font-normal">(fixed)</span>}
            </label>
            <input
              id="inv-name"
              type="text"
              value={form.name}
              // Strip as they type rather than rejecting on submit, same as the
              // fee-range concept field.
              onChange={(e) =>
                setForm({ ...form, name: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') })
              }
              disabled={isEdit}
              maxLength={64}
              placeholder="pxo-bond"
              className={`${inputClass} font-mono disabled:opacity-60 disabled:cursor-not-allowed`}
            />
            <p className="mt-1 text-xs text-light-text-secondary dark:text-dark-text-secondary">
              {isEdit
                ? 'This is the address of the product page, so it cannot be changed — a link someone saved would stop working. The display name above is the one to edit.'
                : 'Used in the page address: /dashboard/investments/<identifier>. Chosen once and fixed afterwards.'}
            </p>
          </div>

          <div>
            <label
              htmlFor="inv-apy"
              className="block text-sm font-medium text-light-text dark:text-dark-text mb-2"
            >
              Headline APY % (5.49 = 5.49%)
            </label>
            <input
              id="inv-apy"
              type="number"
              min="0"
              max="100"
              step="any"
              value={form.apy_percent}
              onChange={(e) => setForm({ ...form, apy_percent: e.target.value })}
              placeholder="5.49"
              className={inputClass}
            />
            <p className="mt-1 text-xs text-light-text-secondary dark:text-dark-text-secondary">
              Advertised on the card. What a certificate actually earns is the rate on the maturity
              term the investor picks.
            </p>
          </div>

          <div className="flex items-start gap-3 rounded-lg border border-light-border dark:border-dark-border p-3">
            <input
              id="inv-active"
              type="checkbox"
              checked={form.is_active}
              onChange={(e) => setForm({ ...form, is_active: e.target.checked })}
              className="mt-0.5 h-4 w-4 accent-pxo-primary"
            />
            <label htmlFor="inv-active" className="text-sm text-light-text dark:text-dark-text">
              Show on the Investments screen
              <span className="block text-xs text-light-text-secondary dark:text-dark-text-secondary">
                Unchecking removes the card and closes the product page. Certificates already open
                are untouched.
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
