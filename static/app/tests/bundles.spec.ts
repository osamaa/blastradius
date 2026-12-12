import { expect, test } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The built output, as Forge will receive it. No browser needed: zero egress
 * and strict CSP are properties of the files, so they are checked on the files
 * (static/app/scripts/bundle-rules.mjs, the same scanner that ends `npm run build:ui`).
 */
const ROOT = process.cwd();
const BUNDLES = [
  { key: 'studio', dir: 'static/studio/build', files: ['index.html', 'icon.svg', 'rebalance-agent.svg'] },
  { key: 'issue-panel', dir: 'static/issue-panel/build', files: ['index.html', 'icon.svg'] },
  { key: 'macro', dir: 'static/macro/build', files: ['index.html', 'icon.svg'] },
];

test.describe('built bundles', () => {
  test('reference no external host, use no eval or inline script, and keep every asset relative', () => {
    const run = spawnSync(process.execPath, ['static/app/scripts/check-bundles.mjs', '--json'], { cwd: ROOT, encoding: 'utf8' });
    const report = JSON.parse(run.stdout) as { violations: unknown[]; bundles: Array<{ key: string; files: number }> };
    expect(report.violations).toEqual([]);
    expect(run.status).toBe(0);
    expect(report.bundles.map((b) => b.key)).toEqual(['studio', 'issue-panel', 'macro']);
    for (const bundle of report.bundles) expect(bundle.files).toBeGreaterThan(3);
  });

  test('sit exactly where manifest.yml points, with the icons it names', () => {
    const manifest = readFileSync(join(ROOT, 'manifest.yml'), 'utf8');
    for (const bundle of BUNDLES) {
      expect(manifest).toContain(`path: ${bundle.dir}`);
      for (const file of bundle.files) expect(existsSync(join(ROOT, bundle.dir, file)), `${bundle.dir}/${file}`).toBe(true);
    }
    expect(manifest).toContain('icon: resource:studio;icon.svg');
    expect(manifest).toContain('icon: resource:issue-panel;icon.svg');
    expect(manifest).toContain('icon: resource:macro;icon.svg');
    expect(manifest).toContain('icon: resource:studio;rebalance-agent.svg');
  });

  test('load their script and stylesheet by relative path only', () => {
    for (const bundle of BUNDLES) {
      const html = readFileSync(join(ROOT, bundle.dir, 'index.html'), 'utf8');
      const refs = [...html.matchAll(/\b(?:src|href)="([^"]+)"/g)].map((m) => m[1]!);
      expect(refs.length).toBeGreaterThanOrEqual(3);
      for (const ref of refs) expect(ref.startsWith('./')).toBe(true);
    }
  });
});
