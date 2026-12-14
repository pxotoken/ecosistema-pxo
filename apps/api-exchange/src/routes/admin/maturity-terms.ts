import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { getServerSupabase } from '../../lib/supabase.js';
import { requireAdmin } from '../../middleware/admin.js';

/**
 * Maturity-term admin CRUD.
 *
 * Unlike fee ranges, **these numbers are live**. A rate here is snapshotted
 * onto every certificate opened against the term (`pxo_cetes_cd.term_days`,
 * `annual_yield_percent`), and the maturity worker will pay against that
 * snapshot. Editing a term therefore changes what future certificates earn and
 * leaves existing ones alone — which is the behaviour we want, but it means a
 * typo here is money, not a scenario.
 *
 * See migration 005 for the conventions: the percent is ANNUALIZED and stored
 * as entered (7.5 means 7.5% per year), matching fee_ranges and not
 * pricing_rules.
 */

interface CreateBody {
  label: string;
  term_days: number;
  baseline_annual_yield_percent: number;
  is_active?: boolean;
}

interface UpdateBody extends Partial<CreateBody> {
  id: string;
}

interface DeleteQuery {
  id?: string;
}

const EDITABLE = ['label', 'term_days', 'baseline_annual_yield_percent', 'is_active'] as const;

/** Mirrors the CHECK constraints in migration 005. */
function validateFields(b: Partial<CreateBody>, requireAll: boolean): string | null {
  if (requireAll || b.label !== undefined) {
    if (typeof b.label !== 'string' || b.label.trim().length === 0 || b.label.length > 64) {
      return 'label must be 1-64 characters';
    }
  }
  if (requireAll || b.term_days !== undefined) {
    if (typeof b.term_days !== 'number' || !Number.isInteger(b.term_days) || b.term_days <= 0) {
      return 'term_days must be a whole number of days greater than zero';
    }
  }
  if (requireAll || b.baseline_annual_yield_percent !== undefined) {
    const v = b.baseline_annual_yield_percent;
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      return 'baseline_annual_yield_percent must be a number';
    }
    if (v < 0 || v > 100) return 'baseline_annual_yield_percent must be between 0 and 100';
  }
  if (b.is_active !== undefined && typeof b.is_active !== 'boolean') {
    return 'is_active must be true or false';
  }
  return null;
}

export const maturityTermsRoutes: FastifyPluginAsync = async (app: FastifyInstance) => {
  app.addHook('preHandler', requireAdmin);

  // Admin sees inactive terms too — that is the point of the screen. The
  // user-facing list lives at /api/exchange/cd/terms and filters to active.
  app.get('/maturity-terms', async (req, reply) => {
    try {
      const supabase = getServerSupabase();
      const { data, error } = await supabase
        .from('maturity_terms')
        .select('id, label, term_days, baseline_annual_yield_percent, is_active, created_at, updated_at')
        .order('term_days');

      if (error) {
        req.log.error({ err: error }, 'maturity-terms: list failed');
        return reply.code(500).send({ error: 'Failed to list maturity terms' });
      }
      return reply.send({ success: true, data });
    } catch (err) {
      req.log.error({ err }, 'maturity-terms: list threw');
      return reply.code(500).send({ error: 'Failed to list maturity terms' });
    }
  });

  app.post<{ Body: CreateBody }>('/maturity-terms', async (req, reply) => {
    try {
      const body = req.body ?? ({} as CreateBody);
      const invalid = validateFields(body, true);
      if (invalid) return reply.code(400).send({ error: invalid });

      const supabase = getServerSupabase();
      const { data, error } = await supabase
        .from('maturity_terms')
        .insert({
          label: body.label.trim(),
          term_days: body.term_days,
          baseline_annual_yield_percent: body.baseline_annual_yield_percent,
          is_active: body.is_active ?? true,
        })
        .select()
        .single();

      if (error) {
        // term_days is uniquely indexed: two terms of the same length would be
        // ambiguous on the user's dropdown.
        if (error.code === '23505') {
          return reply
            .code(409)
            .send({ error: `A term of ${body.term_days} days already exists.` });
        }
        req.log.error({ err: error }, 'maturity-terms: create failed');
        return reply.code(500).send({ error: 'Failed to create maturity term' });
      }
      return reply.code(201).send({ success: true, data });
    } catch (err) {
      req.log.error({ err }, 'maturity-terms: create threw');
      return reply.code(500).send({ error: 'Failed to create maturity term' });
    }
  });

  app.put<{ Body: UpdateBody }>('/maturity-terms', async (req, reply) => {
    try {
      const { id, ...rest } = req.body ?? ({} as UpdateBody);
      if (!id) return reply.code(400).send({ error: 'Missing required field: id' });

      const invalid = validateFields(rest, false);
      if (invalid) return reply.code(400).send({ error: invalid });

      const updateData: Record<string, unknown> = {};
      for (const key of EDITABLE) {
        if (rest[key] !== undefined) {
          updateData[key] = key === 'label' ? String(rest[key]).trim() : rest[key];
        }
      }
      if (Object.keys(updateData).length === 0) {
        return reply.code(400).send({ error: 'Nothing to update' });
      }
      // updated_at is maintained by the table's trigger, not set here.

      const supabase = getServerSupabase();
      const { data, error } = await supabase
        .from('maturity_terms')
        .update(updateData)
        .eq('id', id)
        .select()
        .single();

      if (error) {
        if (error.code === '23505') {
          return reply
            .code(409)
            .send({ error: `A term of ${rest.term_days} days already exists.` });
        }
        req.log.error({ err: error }, 'maturity-terms: update failed');
        return reply.code(500).send({ error: 'Failed to update maturity term' });
      }
      if (!data) return reply.code(404).send({ error: 'Maturity term not found' });
      return reply.send({ success: true, data });
    } catch (err) {
      req.log.error({ err }, 'maturity-terms: update threw');
      return reply.code(500).send({ error: 'Failed to update maturity term' });
    }
  });

  app.delete<{ Querystring: DeleteQuery }>('/maturity-terms', async (req, reply) => {
    try {
      const { id } = req.query;
      if (!id) return reply.code(400).send({ error: 'Missing required parameter: id' });

      const supabase = getServerSupabase();

      // A certificate's term_id is a NOT NULL foreign key, so deleting a term
      // somebody has money in would fail at the database. Check first, so the
      // answer is a sentence about what to do instead rather than a 500 — and
      // so the count is in it, because "3 certificates" settles the question
      // faster than "it is in use".
      const { count, error: countError } = await supabase
        .from('pxo_cetes_cd')
        .select('id', { count: 'exact', head: true })
        .eq('term_id', id);

      if (countError) {
        req.log.error({ err: countError }, 'maturity-terms: usage check failed');
        return reply.code(500).send({ error: 'Failed to check whether the term is in use' });
      }
      if ((count ?? 0) > 0) {
        return reply.code(409).send({
          error: `This term has ${count} certificate${count === 1 ? '' : 's'} against it and cannot be deleted. Deactivate it instead — it disappears from the user's dropdown and existing certificates keep their own terms.`,
        });
      }

      const { error } = await supabase.from('maturity_terms').delete().eq('id', id);
      if (error) {
        req.log.error({ err: error }, 'maturity-terms: delete failed');
        return reply.code(500).send({ error: 'Failed to delete maturity term' });
      }
      return reply.send({ success: true });
    } catch (err) {
      req.log.error({ err }, 'maturity-terms: delete threw');
      return reply.code(500).send({ error: 'Failed to delete maturity term' });
    }
  });
};
