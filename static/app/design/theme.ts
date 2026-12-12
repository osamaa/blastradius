/**
 * Theme plumbing. Inside Forge the host sets `data-color-mode` on <html> (after
 * `view.theme.enable()`); locally this file does. Either way the canvas, which
 * cannot use CSS variables directly, re-reads its colours when the attribute
 * changes.
 */

export type ColorMode = 'light' | 'dark';

const THEME_KEY = 'blastradius.theme';

export function currentMode(): ColorMode {
  return document.documentElement.getAttribute('data-color-mode') === 'dark' ? 'dark' : 'light';
}

function stored(): ColorMode | null {
  try {
    const value = globalThis.localStorage.getItem(THEME_KEY);
    return value === 'dark' || value === 'light' ? value : null;
  } catch {
    return null;
  }
}

/** Local preview only: explicit request, then the stored choice, then the system preference. */
export function applyLocalTheme(requested?: string | null): ColorMode {
  let mode: ColorMode;
  if (requested === 'dark' || requested === 'light') mode = requested;
  else mode = stored() ?? (globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  document.documentElement.setAttribute('data-color-mode', mode);
  return mode;
}

export function setLocalTheme(mode: ColorMode): void {
  document.documentElement.setAttribute('data-color-mode', mode);
  try {
    globalThis.localStorage.setItem(THEME_KEY, mode);
  } catch {
    // Storage refused: the choice lasts for this page only.
  }
}

/** Calls back whenever the theme attributes on <html> change. Returns an unsubscribe. */
export function onThemeChange(callback: () => void): () => void {
  const observer = new MutationObserver(callback);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-color-mode', 'data-theme', 'style', 'class'] });
  return () => observer.disconnect();
}

export function prefersReducedMotion(): boolean {
  return !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

/** Calls back when the reduced-motion preference changes. Returns an unsubscribe. */
export function onReducedMotionChange(callback: (reduced: boolean) => void): () => void {
  const query = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
  if (!query) return () => {};
  const listener = (event: MediaQueryListEvent): void => callback(event.matches);
  query.addEventListener('change', listener);
  return () => query.removeEventListener('change', listener);
}
