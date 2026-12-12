import { expect, test as base, type Locator, type Page } from '@playwright/test';
import { join } from 'node:path';
import { buildDemoOrg } from '../../../src/data/demo-org';
import type { OrgGraph } from '../../../src/engine';

/** One fixed "today" for the tests: the engine in Node and the page compute on the same org. */
export const REF = '2026-12-09';
export const demo: OrgGraph = buildDemoOrg(REF);

/** The package root: Playwright is always started there (`npm run test:ui`). */
export const PACKAGE_ROOT = process.cwd();
export const SCREENSHOTS = join(PACKAGE_ROOT, 'docs', 'screenshots');

export function url(surface: 'studio' | 'issue-panel' | 'macro', params: Record<string, string> = {}): string {
  const query = new URLSearchParams({ ref: REF, theme: 'light', ...params });
  return `/${surface}/?${query.toString()}`;
}

export interface Watch {
  /** Requests to any origin other than the page's own. Must stay empty. */
  crossOrigin: string[];
  /** Console errors, page errors and CSP violations. Must stay empty. */
  errors: string[];
}

/**
 * Every test gets a page that records egress and errors, and fails at the end
 * if there was any: zero cross-origin requests, zero CSP violations, zero
 * uncaught errors, on every surface and in every flow.
 */
export const test = base.extend<{ watch: Watch }>({
  watch: [
    async ({ page, baseURL }, use) => {
      const origin = new URL(baseURL ?? 'http://127.0.0.1').origin;
      const watch: Watch = { crossOrigin: [], errors: [] };
      page.on('request', (request) => {
        const target = request.url();
        if (target.startsWith('data:') || target.startsWith('blob:')) {
          watch.errors.push(`non-file resource requested: ${target.slice(0, 60)}`);
          return;
        }
        if (new URL(target).origin !== origin) watch.crossOrigin.push(target);
      });
      page.on('console', (message) => {
        if (message.type() === 'error') watch.errors.push(`console: ${message.text()}`);
      });
      page.on('pageerror', (error) => watch.errors.push(`page: ${error.message}`));
      await page.addInitScript(() => {
        document.addEventListener('securitypolicyviolation', (event) => {
          console.error(`CSP violation: ${event.violatedDirective} ${event.blockedURI}`);
        });
      });
      await use(watch);
      expect(watch.crossOrigin, 'cross-origin requests').toEqual([]);
      expect(watch.errors, 'console errors, page errors and CSP violations').toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };

/** The number an element shows, read from its `data-value` (the value at rest, not a mid-animation frame). */
export async function valueOf(locator: Locator): Promise<number> {
  await expect(locator).toHaveAttribute('data-value', /^-?\d+(\.\d+)?$/);
  return Number(await locator.getAttribute('data-value'));
}

export async function openStudio(page: Page, params: Record<string, string> = {}): Promise<void> {
  await page.goto(url('studio', params));
  await expect(page.getByTestId('graph-canvas')).toBeVisible();
  await expect(page.locator('.br-studio')).toHaveAttribute('data-status', 'ready');
  // The bundled font has to be in before a screenshot, or the canvas labels are drawn in the fallback.
  await page.evaluate(() => document.fonts.ready);
}

/** Wait until every wave of the shockwave has landed. */
export async function wavesLanded(page: Page): Promise<void> {
  await expect(page.getByTestId('wave-stepper')).toHaveAttribute('data-done', 'true', { timeout: 15_000 });
}

export async function shot(page: Page, name: string): Promise<void> {
  // Let count-up numbers and panel transitions come to rest.
  await page.waitForTimeout(700);
  await page.screenshot({ path: join(SCREENSHOTS, `${name}.png`), animations: 'disabled' });
}

/** A frame of something in motion: no waiting, animations left running. */
export async function snap(page: Page, name: string): Promise<void> {
  await page.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

/** Read the five headline metrics for one column of the diff bar. */
export async function barColumn(page: Page, state: 'before' | 'shocked' | 'healed'): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const key of ['shipConfidence', 'blockedItems', 'orphanedDocs', 'projectedSlipDays', 'spofCount']) {
    out[key] = await valueOf(page.getByTestId(`metric-${key}-${state}`));
  }
  return out;
}

export function pick<T extends object>(metrics: T, keys: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const key of keys) out[key] = (metrics as Record<string, number>)[key]!;
  return out;
}

export const HEADLINE = ['shipConfidence', 'blockedItems', 'orphanedDocs', 'projectedSlipDays', 'spofCount'];
