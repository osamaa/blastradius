#!/usr/bin/env node
/** Last step of `npm run build:ui`: fail the build if a bundle breaks a Forge rule. */

import { scanBundles } from './bundle-rules.mjs';

const { violations, bundles } = scanBundles();
if (process.argv.includes('--json')) {
  // Machine-readable, for the test suite. The exit code still says pass or fail.
  console.log(JSON.stringify({ violations, bundles }));
  process.exit(violations.length > 0 ? 1 : 0);
}
const kb = (n) => `${(n / 1024).toFixed(1)} kB`;
for (const b of bundles) console.log(`  ${b.key.padEnd(12)} ${String(b.files).padStart(3)} files  ${kb(b.bytes).padStart(10)} total  ${kb(b.scriptBytes).padStart(10)} js`);
if (violations.length > 0) {
  console.error(`\nBundle check FAILED: ${violations.length} violation(s)`);
  for (const v of violations) console.error(`  [${v.rule}] ${v.bundle}/${v.file}: ${v.detail}`);
  process.exit(1);
}
console.log('Bundle check passed: zero external hosts, no eval, no inline scripts, relative assets only.');
