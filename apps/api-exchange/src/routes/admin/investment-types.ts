import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { getServerSupabase } from '../../lib/supabase.js';
import { requireAdmin } from '../../middleware/admin.js';

/**
 * Investment-type admin CRUD — the cards on the Investments screen.
 *
 * `apy_percent` here is the HEADLINE on the card. It is not what a certificate
 * earns: that is the rate on the maturity term the investor picks, which is
 * snapshotted onto the certificate (see admin/maturity-terms.ts and migration
 * 006). Two rates for the same money is a known state while the product is
 * being tried out, not an oversight — but it means editing this number changes
 * what is advertised and nothing about what is paid.
 *
 * `name` is the slug in /dashboard/investments/<name>. It is settable at
 * creation and not editable afterwards: the whole reason the display name is a
 * separate column is so renaming the product cannot break a link somebody has.
 */

interface CreateBody {
  name: string;
  display_name: string;
  apy_percent: number;
  is_active?: boolean;
}

/** `name` is absent on purpose — see the note above. */
interface UpdateBody {
  id: string;
  display_name?: string;
  apy_percent?: number;
  is_active?: boolean;
}

interface DeleteQuery {
  id?: string;
}

const EDITABLE = ['display_name', 'apy_percent', 'is_active'] as const;

/** Mirrors the CHECK constraints in migration 006. */
const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

function validateFields(b: Partial<CreateBody>, requireAll: boolean): string | null {
  if (requireAll) {
    if (typeof b.name !== 'string' || !SLUG_RE.test(b.name) || b.name.length > 64) {
      return 'name must be lowercase letters, digits and single hyphens — for example "pxo-bond"';
    }
  }
  if (requireAll || b.display_name !== undefined) {
    const v = b.display_name;
    if (typeof v !== 'string' || v.trim().length === 0 || v.length > 64) {
      return 'display_name must be 1-64 characters';
    }
  }
  if (requireAll || b.apy_percent !== undefined) {
    const v = b.apy_percent;
    if (typeof v !== 'number' || !Number.isFinite(v)) return 'apy_percent must be a number';
    if (v < 0 || v > 100) return 'apy_percent must be between 0 and 100';
  }
  if (b.is_active !== undefined && typeof b.is_active !== 'boolean') {
    return 'is_active must be true or false';
  }
  return null;
}

export const investmentTypesRoutes: FastifyPluginAsync = async (app: FastifyInstance) => {
  app.addHook('preHandler', requireAdmin);

  // Admin sees inactive types too. The investor-facing list is
  // /api/exchange/investments/types and filters to active.
  app.get('/investment-types', async (req, reply) => {
    try {
      const supabase = getServerSupabase();
      const { data, error } = await supabase
        .from('investment_types')
        .select('id, name, display_name, apy_percent, is_active, created_at, updated_at')
        .order('display_name');

      if (error) {
        req.log.error({ err: error }, 'investment-types: list failed');
        return reply.code(500).send({ error: 'Failed to list investment types' });
      }
      return reply.send({ success: true, data });
    } catch (err) {
      req.log.error({ err }, 'investment-types: list threw');
      return reply.code(500).send({ error: 'Failed to list investment types' });
    }
  });

  app.post<{ Body: CreateBody }>('/investment-types', async (req, reply) => {
    try {
      const body = req.body ?? ({} as CreateBody);
      const invalid = validateFields(body, true);
      if (invalid) return reply.code(400).send({ error: invalid });

      const supabase = getServerSupabase();
      const { data, error } = await supabase
        .from('investment_types')
        .insert({
          name: body.name,
          display_name: body.display_name.trim(),
          apy_percent: body.apy_percent,
          is_active: body.is_active ?? true,
        })
        .select()
        .single();

      if (error) {
        if (error.code === '23505') {
          return reply
            .code(409)
            .send({ error: `An investment type with the identifier "${body.name}" already exists.` });
        }
        req.log.error({ err: error }, 'investment-types: create failed');
        return reply.code(500).send({ error: 'Failed to create investment type' });
      }
      return reply.code(201).send({ success: true, data });
    } catch (err) {
      req.log.error({ err }, 'investment-types: create threw');
      return reply.code(500).send({ error: 'Failed to create investment type' });
    }
  });

  app.put<{ Body: UpdateBody }>('/investment-types', async (req, reply) => {
    try {
      const body = req.body ?? ({} as UpdateBody);
      const { id } = body;
      if (!id) return reply.code(400).send({ error: 'Missing required field: id' });

      // Reject rather than ignore: silently dropping a rename would leave the
      // caller believing the URL changed when it did not.
      if ('name' in body) {
        return reply.code(400).send({
          error:
            'The identifier cannot be changed — it is the URL of the product page. Edit the display name instead.',
        });
      }

      const invalid = validateFields(body, false);
      if (invalid) return reply.code(400).send({ error: invalid });

      const updateData: Record<string, unknown> = {};
      for (const key of EDITABLE) {
        if (body[key] !== undefined) {
          updateData[key] = key === 'display_name' ? String(body[key]).trim() : body[key];
        }
      }
      if (Object.keys(updateData).length === 0) {
        return reply.code(400).send({ error: 'Nothing to update' });
      }
      // updated_at is maintained by the table's trigger, not set here.

      const supabase = getServerSupabase();
      const { data, error } = await supabase
        .from('investment_types')
        .update(updateData)
        .eq('id', id)
        .select()
        .single();

      if (error) {
        req.log.error({ err: error }, 'investment-types: update failed');
        return reply.code(500).send({ error: 'Failed to update investment type' });
      }
      if (!data) return reply.code(404).send({ error: 'Investment type not found' });
      return reply.send({ success: true, data });
    } catch (err) {
      req.log.error({ err }, 'investment-types: update threw');
      return reply.code(500).send({ error: 'Failed to update investment type' });
    }
  });

  app.delete<{ Querystring: DeleteQuery }>('/investment-types', async (req, reply) => {
    try {
      const { id } = req.query;
      if (!id) return reply.code(400).send({ error: 'Missing required parameter: id' });

      const supabase = getServerSupabase();

      // Certificates reference the type, so deleting one that has been sold
      // would fail at the database. Same treatment as maturity terms: say how
      // many, and say what to do instead.
      const { count, error: countError } = await supabase
        .from('pxo_cetes_cd')
        .select('id', { count: 'exact', head: true })
        .eq('investment_type_id', id);

      if (countError) {
        req.log.error({ err: countError }, 'investment-types: usage check failed');
        return reply.code(500).send({ error: 'Failed to check whether the type is in use' });
      }
      if ((count ?? 0) > 0) {
        return reply.code(409).send({
          error: `This product has ${count} certificate${count === 1 ? '' : 's'} against it and cannot be deleted. Deactivate it instead — the card disappears from the Investments screen and existing certificates are untouched.`,
        });
      }

      const { error } = await supabase.from('investment_types').delete().eq('id', id);
      if (error) {
        req.log.error({ err: error }, 'investment-types: delete failed');
        return reply.code(500).send({ error: 'Failed to delete investment type' });
      }
      return reply.send({ success: true });
    } catch (err) {
      req.log.error({ err }, 'investment-types: delete threw');
      return reply.code(500).send({ error: 'Failed to delete investment type' });
    }
  });
};
