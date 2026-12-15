import { toUnits, toTokens } from 'thirdweb';

/**
 * The one place certificate interest is calculated.
 *
 * Simple interest, no compounding: the spec is explicit that a 91-day
 * certificate earns 91 days of the annual rate, not a daily-compounded
 * equivalent.
 *
 *     interest = principal x (annual_yield_percent / 100) x days / BASIS
 *
 * Accrual stops at maturity. Redeeming a week late pays the same as redeeming
 * on the day — the certificate stopped earning when its term ended.
 *
 * DAY_COUNT_BASIS is the open CFO decision, now carrying a default instead of
 * blocking the feature. 360 because CETES quotes on 360 and the product is
 * named after it. On a 91-day certificate at 7%, 365 pays about 1.4% less
 * interest than 360 — small per certificate, not nothing in aggregate, and a
 * one-line change here if the answer is 365.
 */
export const DAY_COUNT_BASIS = 360;

/**
 * Money is integer arithmetic at the column's own scale (NUMERIC(36,18)), not
 * floating point. Division truncates, so a fraction of 1e-18 PXO is dropped
 * rather than invented — the direction that cannot overpay.
 */
const SCALE = 18;
const PERCENT_SCALE = 10_000n; // annual_yield_percent is NUMERIC(7,4)

export interface AccrualInput {
  /** Decimal string, as stored in principal_pxo. */
  principalPxo: string;
  annualYieldPercent: number;
  termDays: number;
  depositDate: string | Date;
  maturityDate: string | Date;
  /** Defaults to now. */
  asOf?: Date;
}

export interface Accrual {
  /** Days counted so far, capped at the term. */
  elapsedDays: number;
  /** Interest accrued to `asOf`, never beyond maturity. Decimal string. */
  interestPxo: string;
  /** principal + interest. Decimal string. */
  totalPxo: string;
  /** Interest the certificate pays once matured, whenever it is claimed. */
  interestAtMaturityPxo: string;
  totalAtMaturityPxo: string;
}

function asDate(value: string | Date): Date {
  return value instanceof Date ? value : new Date(value);
}

const MS_PER_DAY = 86_400_000;

/**
 * Whole days elapsed, clamped to [0, termDays].
 *
 * Floored, so a certificate pays for days completed rather than days started —
 * the same direction as the truncation above, and the one that matches "days
 * of the certificate term".
 */
export function elapsedDaysFor(input: AccrualInput, asOf: Date): number {
  const deposit = asDate(input.depositDate);
  const maturity = asDate(input.maturityDate);
  const effective = asOf.getTime() < maturity.getTime() ? asOf : maturity;
  const days = Math.floor((effective.getTime() - deposit.getTime()) / MS_PER_DAY);
  if (!Number.isFinite(days) || days < 0) return 0;
  return Math.min(days, input.termDays);
}

function interestRawFor(principalRaw: bigint, annualYieldPercent: number, days: number): bigint {
  // 7.5 -> 75000, so the rate is an integer before it touches the division.
  const rateScaled = BigInt(Math.round(annualYieldPercent * Number(PERCENT_SCALE)));
  const denominator = PERCENT_SCALE * 100n * BigInt(DAY_COUNT_BASIS);
  return (principalRaw * rateScaled * BigInt(days)) / denominator;
}

export function calculateAccrual(input: AccrualInput): Accrual {
  const asOf = input.asOf ?? new Date();
  const principalRaw = toUnits(String(input.principalPxo), SCALE);

  const elapsedDays = elapsedDaysFor(input, asOf);
  const interestRaw = interestRawFor(principalRaw, input.annualYieldPercent, elapsedDays);
  const atMaturityRaw = interestRawFor(principalRaw, input.annualYieldPercent, input.termDays);

  return {
    elapsedDays,
    interestPxo: toTokens(interestRaw, SCALE),
    totalPxo: toTokens(principalRaw + interestRaw, SCALE),
    interestAtMaturityPxo: toTokens(atMaturityRaw, SCALE),
    totalAtMaturityPxo: toTokens(principalRaw + atMaturityRaw, SCALE),
  };
}
