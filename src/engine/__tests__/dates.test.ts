import { describe, expect, it } from 'vitest';
import {
  addBusinessDays,
  addBusinessDaysIso,
  addCalendarDaysIso,
  businessDaysBetween,
  businessDaysBetweenIso,
  fromDayNumber,
  isBusinessDay,
  toDayNumber,
  weekdayIndex,
  wholeDays,
} from '../dates';
import { mulberry32, normalizeSeed, triangular } from '../prng';

describe('calendar math', () => {
  it('converts ISO dates to day numbers and back', () => {
    expect(toDayNumber('1970-01-01')).toBe(0);
    expect(toDayNumber('1970-01-02')).toBe(1);
    expect(toDayNumber('2000-03-01')).toBe(11017);
    for (const iso of ['2026-01-05', '2026-12-09', '2027-02-28', '2028-02-29', '1999-12-31', '2100-03-01']) {
      expect(fromDayNumber(toDayNumber(iso) as number)).toBe(iso);
    }
  });

  it('accepts date-times and rejects invalid or missing dates', () => {
    expect(toDayNumber('2026-12-09T23:59:59.000Z')).toBe(toDayNumber('2026-12-09'));
    for (const bad of ['2026-02-30', '2027-02-29', '2026-13-01', '2026-00-10', 'not a date', '20261209', '', null, undefined]) {
      expect(toDayNumber(bad)).toBeNull();
    }
  });

  it('knows the days of the week', () => {
    expect(weekdayIndex(toDayNumber('2026-01-05') as number)).toBe(0); // Monday
    expect(weekdayIndex(toDayNumber('2026-12-09') as number)).toBe(2); // Wednesday
    expect(isBusinessDay(toDayNumber('2026-01-09') as number)).toBe(true); // Friday
    expect(isBusinessDay(toDayNumber('2026-01-10') as number)).toBe(false); // Saturday
    expect(isBusinessDay(toDayNumber('2026-01-11') as number)).toBe(false); // Sunday
  });
});

describe('business-day math', () => {
  it('adds business days, skipping weekends', () => {
    expect(addBusinessDaysIso('2026-12-09', 5)).toBe('2026-12-16'); // Wed + 5 = next Wed
    expect(addBusinessDaysIso('2026-01-09', 1)).toBe('2026-01-12'); // Fri + 1 = Mon
    expect(addBusinessDaysIso('2026-01-05', 4)).toBe('2026-01-09'); // Mon + 4 = Fri
    expect(addBusinessDaysIso('2026-01-05', 10)).toBe('2026-01-19'); // two weeks
    expect(addBusinessDaysIso('2026-01-05', 20)).toBe('2026-02-02'); // four weeks
    expect(addBusinessDaysIso('2026-12-30', 3)).toBe('2027-01-04'); // across the year end
  });

  it('subtracts business days', () => {
    expect(addBusinessDaysIso('2026-01-12', -1)).toBe('2026-01-09'); // Mon - 1 = Fri
    expect(addBusinessDaysIso('2026-01-14', -5)).toBe('2026-01-07');
  });

  it('rolls a weekend start forward to Monday', () => {
    expect(addBusinessDaysIso('2026-01-10', 0)).toBe('2026-01-12');
    expect(addBusinessDaysIso('2026-01-11', 0)).toBe('2026-01-12');
    expect(addBusinessDaysIso('2026-01-10', 1)).toBe('2026-01-13');
  });

  it('counts business days between dates', () => {
    expect(businessDaysBetweenIso('2026-01-05', '2026-01-09')).toBe(4); // Mon -> Fri
    expect(businessDaysBetweenIso('2026-01-09', '2026-01-12')).toBe(1); // Fri -> Mon
    expect(businessDaysBetweenIso('2026-01-05', '2026-01-19')).toBe(10);
    expect(businessDaysBetweenIso('2026-01-10', '2026-01-12')).toBe(0); // Sat counts as Mon
    expect(businessDaysBetweenIso('2026-01-19', '2026-01-05')).toBe(-10);
    expect(businessDaysBetweenIso('2026-01-05', '2026-01-05')).toBe(0);
    expect(businessDaysBetweenIso(null, '2026-01-05')).toBeNull();
    expect(businessDaysBetweenIso('2026-01-05', 'garbage')).toBeNull();
  });

  it('add and between are inverses for every business day and offset', () => {
    const start = toDayNumber('2026-01-01') as number;
    for (let d = start; d < start + 60; d++) {
      if (!isBusinessDay(d)) continue;
      for (let k = -45; k <= 45; k++) {
        const target = addBusinessDays(d, k);
        expect(isBusinessDay(target)).toBe(true);
        expect(businessDaysBetween(d, target)).toBe(k);
      }
    }
  });

  it('matches a naive day-by-day walk', () => {
    const start = toDayNumber('2026-03-02') as number; // Monday
    let cursor = start;
    for (let k = 1; k <= 120; k++) {
      do cursor++;
      while (!isBusinessDay(cursor));
      expect(addBusinessDays(start, k)).toBe(cursor);
    }
  });

  it('adds calendar days and rounds fractional offsets up', () => {
    expect(addCalendarDaysIso('2026-02-27', 3)).toBe('2026-03-02');
    expect(addCalendarDaysIso('2026-01-05', -5)).toBe('2025-12-31');
    expect(wholeDays(0)).toBe(0);
    expect(wholeDays(-2)).toBe(0);
    expect(wholeDays(4)).toBe(4);
    expect(wholeDays(4.0000000001)).toBe(4); // float noise is not a day
    expect(wholeDays(4.2)).toBe(5);
  });
});

describe('seeded random numbers', () => {
  it('is reproducible and stays in [0, 1)', () => {
    const a = mulberry32(123);
    const b = mulberry32(123);
    const c = mulberry32(124);
    const first = Array.from({ length: 1000 }, () => a());
    expect(Array.from({ length: 1000 }, () => b())).toEqual(first);
    expect(Array.from({ length: 1000 }, () => c())).not.toEqual(first);
    expect(Math.min(...first)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...first)).toBeLessThan(1);
    const mean = first.reduce((s, x) => s + x, 0) / first.length;
    expect(mean).toBeGreaterThan(0.45);
    expect(mean).toBeLessThan(0.55);
  });

  it('pins the first values of the stream, so a platform that differs is caught', () => {
    const rng = mulberry32(1);
    expect([rng(), rng(), rng()].map((x) => Math.floor(x * 2 ** 32))).toEqual([2693262067, 11749833, 2265367787]);
  });

  it('normalizes seeds', () => {
    expect(normalizeSeed(7)).toBe(7);
    expect(normalizeSeed(-7.9)).toBe(7);
    expect(normalizeSeed('launch')).toBe(normalizeSeed('launch'));
    expect(normalizeSeed('launch')).not.toBe(normalizeSeed('legal'));
    expect(normalizeSeed(undefined)).toBe(1);
    expect(normalizeSeed(Number.NaN)).toBe(1);
  });

  it('samples a triangular distribution inside its bounds with the right mean', () => {
    expect(triangular(0, 0.8, 1, 1.5)).toBe(0.8);
    expect(triangular(0.999999999, 0.8, 1, 1.5)).toBeCloseTo(1.5, 3);
    expect(triangular(0.5, 2, 2, 2)).toBe(2);
    const rng = mulberry32(9);
    let sum = 0;
    const n = 20000;
    for (let i = 0; i < n; i++) {
      const x = triangular(rng(), 0.8, 1, 1.5);
      expect(x).toBeGreaterThanOrEqual(0.8);
      expect(x).toBeLessThanOrEqual(1.5);
      sum += x;
    }
    expect(sum / n).toBeCloseTo((0.8 + 1 + 1.5) / 3, 2);
  });
});
