-- Migration 007 — certificate maturity, redemption and renewal
-- Created 2026-12-14.
--
-- Adds what the daily maturity worker and the user's Redeem/Renew actions
-- need. Three things here are not just new columns, and are worth reading:
--
-- 1. `matured` duplicates a fact `status` already carries. It is what the UI
--    asked for and what it reads, so the worker sets BOTH in the same update
--    and they are never allowed to disagree: matured = true is written at the
--    same moment as status = 'MATURED'. Treat status as the state machine and
--    `matured` as its cached boolean, not as a second opinion.
--
-- 2. A renewal moves no tokens. The PXO is already in the treasury, so the new
--    certificate has no transfer and therefore no `lock_tx_hash` — which the
--    old CHECK required of anything past AWAITING_PXO. The constraint is
--    rewritten to accept a renewal instead: either a funding transaction or a
--    parent certificate, never neither.
--
-- 3. Redemption pays real PXO out of the treasury, so it needs a claim state.
--    MATURED -> REDEEMING is taken atomically before anything is sent, which
--    is what stops a double-click paying twice.
--
-- STILL A CFO DECISION, now with a default rather than nothing: the day-count
-- basis is 360, in lib/cd-interest.ts, because CETES quotes on 360 and the
-- product is named after it. Interest is simple — no daily compounding, per
-- the spec. Changing the basis to 365 is one constant and changes every payout
-- by ~1.4% of its interest.

ALTER TABLE pxo_cetes_cd
  -- Set by the daily worker, read by the investor's certificate list.
  ADD COLUMN IF NOT EXISTS matured BOOLEAN NOT NULL DEFAULT FALSE,

  -- The certificate this one was rolled over from, and the reason a renewal is
  -- allowed to have no lock_tx_hash.
  ADD COLUMN IF NOT EXISTS renewed_from_id UUID REFERENCES pxo_cetes_cd(id),

  -- The payout legs, recorded for reconciliation: interest is what the formula
  -- produced, payout is what was actually sent on-chain (principal + interest,
  -- truncated to the token's decimals).
  ADD COLUMN IF NOT EXISTS interest_pxo NUMERIC(36, 18),
  ADD COLUMN IF NOT EXISTS payout_pxo NUMERIC(36, 18),
  ADD COLUMN IF NOT EXISTS payout_tx_hash TEXT,
  ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS matured_at TIMESTAMPTZ;

-- No backfill of `matured` on purpose. The worker ticks once at boot and sets
-- it for everything already due, so there is one piece of code that decides
-- what "matured" means rather than two that can disagree.

-- Status gains the three states the new flows need:
--   REDEEMING     — payout claimed, nothing sent yet
--   PAID          — payout confirmed on-chain
--   RENEWED       — rolled into a new certificate (terminal for the old one)
--   PAYOUT_FAILED — the send failed after the claim; needs a human
ALTER TABLE pxo_cetes_cd DROP CONSTRAINT IF EXISTS pxo_cetes_cd_status_known;
ALTER TABLE pxo_cetes_cd ADD CONSTRAINT pxo_cetes_cd_status_known CHECK (
  status IN (
    'AWAITING_PXO', 'ACTIVE', 'MATURED', 'REDEEMING', 'PAID',
    'RENEWED', 'PAYOUT_FAILED', 'FAILED', 'CANCELLED'
  )
);

-- Rewritten: a funded certificate needs either the transaction that funded it
-- or the certificate it was rolled over from.
ALTER TABLE pxo_cetes_cd DROP CONSTRAINT IF EXISTS pxo_cetes_cd_active_is_complete;
ALTER TABLE pxo_cetes_cd ADD CONSTRAINT pxo_cetes_cd_active_is_complete CHECK (
  status IN ('AWAITING_PXO', 'CANCELLED', 'FAILED')
  OR (principal_pxo IS NOT NULL
      AND user_address IS NOT NULL
      AND deposit_date IS NOT NULL
      AND maturity_date IS NOT NULL
      AND (lock_tx_hash IS NOT NULL OR renewed_from_id IS NOT NULL))
);

-- `matured` must not contradict the state machine. Anything the worker or a
-- payout has moved past ACTIVE is matured; nothing before it is.
ALTER TABLE pxo_cetes_cd DROP CONSTRAINT IF EXISTS pxo_cetes_cd_matured_matches_status;
ALTER TABLE pxo_cetes_cd ADD CONSTRAINT pxo_cetes_cd_matured_matches_status CHECK (
  (matured IS TRUE) = (status IN ('MATURED', 'REDEEMING', 'PAID', 'RENEWED', 'PAYOUT_FAILED'))
);

-- One payout transaction per certificate.
CREATE UNIQUE INDEX IF NOT EXISTS pxo_cetes_cd_payout_tx_uidx
  ON pxo_cetes_cd (payout_tx_hash)
  WHERE payout_tx_hash IS NOT NULL;

-- A certificate can only be rolled over once.
CREATE UNIQUE INDEX IF NOT EXISTS pxo_cetes_cd_renewed_from_uidx
  ON pxo_cetes_cd (renewed_from_id)
  WHERE renewed_from_id IS NOT NULL;

-- The worker's sweep: ACTIVE certificates whose maturity_date has passed.
-- Replaces the 005 index, which did not know about `matured`.
--
-- The predicate is `matured = false`, NOT `matured IS FALSE`, and the
-- difference is load-bearing. PostgREST turns the worker's .eq('matured',
-- false) into `matured = false`, and the planner's predicate prover does not
-- treat that as implied by `IS FALSE` even on a NOT NULL column — verified on
-- a 5,000-row table, where the IS FALSE spelling produced a sequential scan
-- and this one an index scan. An index the sweep cannot use is just a slower
-- write path.
DROP INDEX IF EXISTS pxo_cetes_cd_due_idx;
CREATE INDEX IF NOT EXISTS pxo_cetes_cd_due_idx
  ON pxo_cetes_cd (maturity_date)
  WHERE status = 'ACTIVE' AND matured = false;
