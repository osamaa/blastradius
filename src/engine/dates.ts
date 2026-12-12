/**
 * Calendar and business-day math on plain integers (days since 1970-01-01).
 *
 * No `Date` object and no time zones: an ISO date is converted to a day number
 * with the proleptic Gregorian civil-date algorithm, so the result is identical
 * in every runtime. Business days are Monday to Friday; public holidays are not
 * modelled.
 */

import type { IsoDate } from './types';

/** A Monday, used when a graph carries no valid reference date. */
export const DEFAULT_REFERENCE_DATE: IsoDate = '2026-01-05';

function floorDiv(a: number, b: number): number {
  return Math.floor(a / b);
}

function floorMod(a: number, b: number): number {
  return a - b * Math.floor(a / b);
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return leap ? 29 : 28;
  }
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

/** Days since 1970-01-01 for an ISO date (or date-time); null when missing or invalid. */
export function toDayNumber(iso: string | null | undefined): number | null {
  if (typeof iso !== 'string' || iso.length < 10) return null;
  const y = Number(iso.slice(0, 4));
  const m = Number(iso.slice(5, 7));
  const d = Number(iso.slice(8, 10));
  if (iso[4] !== '-' || iso[7] !== '-') return null;
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
  if (m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) return null;
  const yy = m <= 2 ? y - 1 : y;
  const era = floorDiv(yy, 400);
  const yoe = yy - era * 400;
  const doy = floorDiv(153 * (m + (m > 2 ? -3 : 9)) + 2, 5) + d - 1;
  const doe = yoe * 365 + floorDiv(yoe, 4) - floorDiv(yoe, 100) + doy;
  return era * 146097 + doe - 719468;
}

/** ISO date for a day number. */
export function fromDayNumber(day: number): IsoDate {
  const z = Math.floor(day) + 719468;
  const era = floorDiv(z, 146097);
  const doe = z - era * 146097;
  const yoe = floorDiv(doe - floorDiv(doe, 1460) + floorDiv(doe, 36524) - floorDiv(doe, 146096), 365);
  const doy = doe - (365 * yoe + floorDiv(yoe, 4) - floorDiv(yoe, 100));
  const mp = floorDiv(5 * doy + 2, 153);
  const d = doy - floorDiv(153 * mp + 2, 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  const y = yoe + era * 400 + (m <= 2 ? 1 : 0);
  const pad = (n: number, width: number): string => String(n).padStart(width, '0');
  return `${pad(y, 4)}-${pad(m, 2)}-${pad(d, 2)}`;
}

/** 0 = Monday ... 6 = Sunday. */
export function weekdayIndex(day: number): number {
  return floorMod(day + 3, 7); // 1970-01-01 was a Thursday
}

export function isBusinessDay(day: number): boolean {
  return weekdayIndex(day) < 5;
}

/**
 * Position of a day on the business-day axis. Increases by one per business
 * day; Saturday and Sunday share the index of the following Monday.
 */
export function businessIndex(day: number): number {
  return 5 * floorDiv(day + 3, 7) + Math.min(weekdayIndex(day), 5);
}

/**
 * Signed number of business days from `from` to `to`. A weekend endpoint counts
 * as the following Monday. Mon -> Fri of the same week is 4; Fri -> Mon is 1.
 */
export function businessDaysBetween(from: number, to: number): number {
  return businessIndex(to) - businessIndex(from);
}

/**
 * The business day `count` business days after `day` (before, when negative).
 * A weekend start is first rolled forward to Monday, so adding 0 to a Saturday
 * returns the Monday.
 */
export function addBusinessDays(day: number, count: number): number {
  const target = businessIndex(day) + Math.trunc(count);
  return 7 * floorDiv(target, 5) + floorMod(target, 5) - 3;
}

export function addBusinessDaysIso(iso: IsoDate, count: number): IsoDate {
  const day = toDayNumber(iso) ?? (toDayNumber(DEFAULT_REFERENCE_DATE) as number);
  return fromDayNumber(addBusinessDays(day, count));
}

/** Null when either date is missing or invalid. */
export function businessDaysBetweenIso(from: IsoDate | null | undefined, to: IsoDate | null | undefined): number | null {
  const a = toDayNumber(from);
  const b = toDayNumber(to);
  return a === null || b === null ? null : businessDaysBetween(a, b);
}

export function addCalendarDaysIso(iso: IsoDate, count: number): IsoDate {
  const day = toDayNumber(iso) ?? (toDayNumber(DEFAULT_REFERENCE_DATE) as number);
  return fromDayNumber(day + Math.trunc(count));
}

/** Round a fractional business-day offset up to whole days, forgiving float noise. */
export function wholeDays(offset: number): number {
  if (!(offset > 0)) return 0;
  return Math.ceil(offset - 1e-9);
}
