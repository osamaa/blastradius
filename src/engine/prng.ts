/**
 * Seeded pseudo-random numbers for Monte Carlo mode.
 *
 * mulberry32 uses only 32-bit integer operations and one division, and the
 * triangular distribution below uses only + - * / and Math.sqrt, all of which
 * IEEE-754 defines exactly. The same seed therefore produces the same stream
 * bit for bit in Node and in every browser. `Math.random` is never used.
 */

export type Rng = () => number;

/** Uniform numbers in [0, 1). */
export function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Turn a number or string seed into a 32-bit unsigned integer (FNV-1a for strings). */
export function normalizeSeed(seed: number | string | null | undefined): number {
  if (typeof seed === 'number' && Number.isFinite(seed)) return Math.floor(Math.abs(seed)) >>> 0;
  if (typeof seed === 'string') {
    let h = 0x811c9dc5;
    for (let i = 0; i < seed.length; i++) {
      h ^= seed.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
  }
  return 1;
}

/** Inverse-CDF sample of a triangular distribution with minimum `min`, mode `mode`, maximum `max`. */
export function triangular(u: number, min: number, mode: number, max: number): number {
  const span = max - min;
  if (!(span > 0)) return mode;
  const cut = (mode - min) / span;
  if (u < cut) return min + Math.sqrt(u * span * (mode - min));
  return max - Math.sqrt((1 - u) * span * (max - mode));
}
