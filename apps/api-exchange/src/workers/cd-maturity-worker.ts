import { getServerSupabase } from '../lib/supabase.js';
import { env } from '../config/env.js';
import type { FastifyBaseLogger } from 'fastify';

/**
 * Daily certificate-maturity sweep.
 *
 * One job: flip ACTIVE certificates whose maturity_date has passed to
 * MATURED/matured=true, which is what puts Redeem and Renew in front of the
 * investor. It moves no money — redemption and renewal are user-initiated —
 * so a missed or repeated run costs nothing but a day's delay.
 *
 * Scheduled for midnight in Mexico City, which is 06:00 UTC. Mexico abolished
 * DST in 2022, so the offset is a constant -6 all year; if that ever changes,
 * CD_MATURITY_WORKER_UTC_HOUR is the knob, and this comment is the reason it
 * exists.
 *
 * The sweep is a single conditional UPDATE: idempotent, so running it twice
 * is a no-op, and it is safe to run at boot as well as on the schedule. That
 * boot tick is also what matures certificates that came due while the service
 * was down, and what backfills the column migration 007 deliberately left
 * empty.
 */

const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;

/** Milliseconds until the next occurrence of `utcHour`:00 UTC. */
export function msUntilNextRun(utcHour: number, from: Date = new Date()): number {
  const next = new Date(from);
  next.setUTCHours(utcHour, 0, 0, 0);
  if (next.getTime() <= from.getTime()) {
    next.setTime(next.getTime() + MS_PER_DAY);
  }
  return next.getTime() - from.getTime();
}

async function sweep(log: FastifyBaseLogger): Promise<void> {
  const supabase = getServerSupabase();
  const nowIso = new Date().toISOString();

  // status and matured are written together so they can never disagree; the
  // table has a CHECK that enforces the same thing.
  const { data, error } = await supabase
    .from('pxo_cetes_cd')
    .update({ status: 'MATURED', matured: true, matured_at: nowIso })
    .eq('status', 'ACTIVE')
    .eq('matured', false)
    .lte('maturity_date', nowIso)
    .select('id, user_id, principal_pxo, term_days, maturity_date');

  if (error) {
    log.error({ err: error }, 'cd-maturity-worker: sweep failed');
    return;
  }
  if (!data || data.length === 0) {
    log.debug('cd-maturity-worker: nothing due');
    return;
  }

  log.info(
    { count: data.length, ids: data.map((row) => row.id) },
    'cd-maturity-worker: certificates matured',
  );
}

export function startCdMaturityWorker(log: FastifyBaseLogger): { stop: () => void } {
  if (!env.CD_MATURITY_WORKER_ENABLED) {
    log.info('cd-maturity-worker: disabled by env (CD_MATURITY_WORKER_ENABLED=false)');
    return { stop: () => {} };
  }

  const utcHour = env.CD_MATURITY_WORKER_UTC_HOUR;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let stopped = false;

  const tick = async () => {
    if (running) {
      log.debug('cd-maturity-worker: previous run still going, skipping');
      return;
    }
    running = true;
    try {
      await sweep(log);
    } catch (err) {
      log.error({ err }, 'cd-maturity-worker: run failed');
    } finally {
      running = false;
    }
  };

  // setTimeout rather than a 24h setInterval: an interval started at an
  // arbitrary boot time would fire at that time every day, not at midnight,
  // and would drift further with every restart.
  const scheduleNext = () => {
    if (stopped) return;
    const delay = msUntilNextRun(utcHour);
    timer = setTimeout(async () => {
      await tick();
      scheduleNext();
    }, delay);
    log.info(
      { nextRunInHours: Math.round((delay / MS_PER_HOUR) * 10) / 10, utcHour },
      'cd-maturity-worker: next run scheduled',
    );
  };

  tick()
    .then(scheduleNext)
    .catch((err) => {
      log.error({ err }, 'cd-maturity-worker: boot run failed');
      scheduleNext();
    });

  return {
    stop: () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      log.info('cd-maturity-worker: stopped');
    },
  };
}
