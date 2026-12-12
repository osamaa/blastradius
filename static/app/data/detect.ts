/**
 * Forge or standalone? The Forge host injects `window.__bridge` into every
 * Custom UI iframe before the app's script runs. `@forge/bridge` throws at
 * import time when it is missing, so this check comes first and the bridge is
 * only ever loaded with a dynamic import (see forge.ts).
 */
export function isForge(): boolean {
  try {
    const bridge = (globalThis as { __bridge?: { callBridge?: unknown } }).__bridge;
    return typeof bridge?.callBridge === 'function';
  } catch {
    return false;
  }
}

/** Today as YYYY-MM-DD in the given IANA time zone (or the browser's when omitted or invalid). */
export function todayIso(timeZone?: string | null, now: Date = new Date()): string {
  const format = (zone: string | undefined): string => {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
    const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
    return `${get('year')}-${get('month')}-${get('day')}`;
  };
  try {
    return format(timeZone ?? undefined);
  } catch {
    return format(undefined);
  }
}
