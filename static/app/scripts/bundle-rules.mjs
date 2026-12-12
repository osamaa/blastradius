/**
 * The rules every built Custom UI bundle must pass before it goes to Forge.
 * Used by `npm run build:ui` (fails the build) and by the Playwright suite.
 *
 *  1. Zero egress: no built file may mention an external http(s) host. XML
 *     namespace strings (w3.org) are the only exception; they are identifiers,
 *     never fetched.
 *  2. Strict CSP: no eval, no new Function, no inline <script>, no blob: or
 *     data: script sources, no source-map references.
 *  3. Relative assets only: index.html may not reference "/absolute" paths
 *     (Forge serves a resource from a path prefix; absolute paths 403).
 *  4. Everything the manifest names is there: index.html and the icons.
 */

import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, relative, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PACKAGE_ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..');

/** Resource directories and the files manifest.yml references in each. */
export const BUNDLES = [
  { key: 'studio', dir: 'static/studio/build', required: ['index.html', 'icon.svg', 'rebalance-agent.svg'] },
  { key: 'issue-panel', dir: 'static/issue-panel/build', required: ['index.html', 'icon.svg'] },
  { key: 'macro', dir: 'static/macro/build', required: ['index.html', 'icon.svg'] },
];

const TEXT_EXTENSIONS = new Set(['.html', '.js', '.mjs', '.css', '.svg', '.json', '.map', '.txt', '.webmanifest']);
/** Hosts that only ever appear as XML / SVG namespace identifiers. */
const NAMESPACE_HOSTS = new Set(['www.w3.org']);

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...walk(path));
    else out.push(path);
  }
  return out;
}

/** Scan one piece of text. Returns a list of { rule, detail }. */
export function scanText(text, fileName) {
  const found = [];
  const isHtml = fileName.endsWith('.html');
  const isScript = fileName.endsWith('.js') || fileName.endsWith('.mjs');

  for (const match of text.matchAll(/\bhttps?:\/\/([a-z0-9.-]+)([^\s"'`)\\<>]*)/gi)) {
    const host = match[1].toLowerCase();
    if (NAMESPACE_HOSTS.has(host)) continue;
    found.push({ rule: 'external-url', detail: match[0].slice(0, 120) });
  }
  // Protocol-relative URLs in markup and styles are external too.
  if (isHtml || fileName.endsWith('.css')) {
    for (const match of text.matchAll(/(?:src|href)\s*=\s*["']\/\/[^"']+|url\(\s*["']?\/\/[^)"']+/gi)) {
      found.push({ rule: 'external-url', detail: match[0].slice(0, 120) });
    }
  }
  if (isScript || isHtml) {
    if (/(^|[^.\w$])eval\s*\(/.test(text)) found.push({ rule: 'eval', detail: 'eval(' });
    if (/\bnew\s+Function\s*\(/.test(text)) found.push({ rule: 'new-function', detail: 'new Function(' });
    if (/\bimportScripts\s*\(/.test(text)) found.push({ rule: 'import-scripts', detail: 'importScripts(' });
    if (/createObjectURL\s*\(/.test(text)) found.push({ rule: 'blob-url', detail: 'URL.createObjectURL(' });
    if (/["'`]blob:/.test(text)) found.push({ rule: 'blob-url', detail: 'blob:' });
  }
  if (/[#@]\s*sourceMappingURL\s*=/.test(text)) found.push({ rule: 'source-map', detail: 'sourceMappingURL' });
  if (isHtml) {
    for (const match of text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
      const attrs = match[1];
      const body = match[2].trim();
      if (!/\bsrc\s*=/.test(attrs) || body.length > 0) found.push({ rule: 'inline-script', detail: match[0].slice(0, 80) });
    }
    if (/\son[a-z]+\s*=\s*["']/i.test(text)) found.push({ rule: 'inline-handler', detail: 'on*= attribute' });
    if (/<style\b/i.test(text)) found.push({ rule: 'inline-style-tag', detail: '<style>' });
    for (const match of text.matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/gi)) {
      const url = match[1];
      if (url.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(url)) found.push({ rule: 'absolute-asset', detail: url.slice(0, 120) });
    }
  }
  if (fileName.endsWith('.css')) {
    for (const match of text.matchAll(/url\(\s*["']?([^)"']+)["']?\s*\)/gi)) {
      const url = match[1];
      if (url.startsWith('/') || url.startsWith('data:')) found.push({ rule: 'absolute-asset', detail: url.slice(0, 80) });
    }
    if (/@import\s/i.test(text)) found.push({ rule: 'css-import', detail: '@import' });
  }
  return found;
}

/** Scan the three bundles on disk. */
export function scanBundles(root = PACKAGE_ROOT) {
  const violations = [];
  const bundles = [];
  for (const bundle of BUNDLES) {
    const dir = join(root, bundle.dir);
    if (!existsSync(dir)) {
      violations.push({ bundle: bundle.key, file: bundle.dir, rule: 'missing-bundle', detail: 'Run `npm run build:ui` first.' });
      continue;
    }
    for (const required of bundle.required) {
      if (!existsSync(join(dir, required))) violations.push({ bundle: bundle.key, file: required, rule: 'missing-file', detail: `manifest.yml references ${required}` });
    }
    const files = walk(dir);
    let bytes = 0;
    let scripts = 0;
    for (const file of files) {
      const size = statSync(file).size;
      bytes += size;
      const name = relative(dir, file);
      if (extname(file) === '.js') scripts += size;
      if (extname(file) === '.map') violations.push({ bundle: bundle.key, file: name, rule: 'source-map', detail: 'A source map file was emitted.' });
      if (!TEXT_EXTENSIONS.has(extname(file))) continue;
      for (const item of scanText(readFileSync(file, 'utf8'), name)) violations.push({ bundle: bundle.key, file: name, ...item });
    }
    bundles.push({ key: bundle.key, dir: bundle.dir, files: files.length, bytes, scriptBytes: scripts });
  }
  return { violations, bundles };
}
