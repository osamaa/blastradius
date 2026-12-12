#!/usr/bin/env node
/**
 * Serves the three built bundles exactly as they are on disk, each under its
 * own path prefix (as Forge does), with a Content-Security-Policy at least as
 * strict as a Custom UI iframe without any `permissions.external`:
 * same-origin scripts, styles, fonts, images and workers only; inline styles
 * allowed (manifest: permissions.content.styles = unsafe-inline); no eval, no
 * inline scripts, no blob: or data: sources, no network beyond this origin.
 *
 *   /studio/  /issue-panel/  /macro/
 *
 * Used by Playwright (`npm run test:ui`) and by `npm run preview:ui`.
 */

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
const PORT = Number(process.env.PORT ?? 4716);
const SURFACES = ['studio', 'issue-panel', 'macro'];

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
};

export const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self'",
  "worker-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://localhost');
    let path = decodeURIComponent(url.pathname);
    if (path === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': CSP });
      res.end(`<!doctype html><meta charset="utf-8"><title>BlastRadius bundles</title><ul>${SURFACES.map((s) => `<li><a href="./${s}/">${s}</a></li>`).join('')}</ul>`);
      return;
    }
    const surface = SURFACES.find((s) => path === `/${s}` || path.startsWith(`/${s}/`));
    if (!surface) {
      res.writeHead(404).end('Not found');
      return;
    }
    if (path === `/${surface}`) {
      res.writeHead(302, { location: `/${surface}/${url.search}` }).end();
      return;
    }
    let rest = path.slice(surface.length + 2);
    if (rest === '') rest = 'index.html';
    const base = join(ROOT, surface, 'build');
    const file = normalize(join(base, rest));
    if (file !== base && !file.startsWith(base + sep)) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    const info = await stat(file);
    if (!info.isFile()) throw new Error('not a file');
    res.writeHead(200, {
      'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
      'content-security-policy': CSP,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    res.end(await readFile(file));
  } catch {
    res.writeHead(404).end('Not found');
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`BlastRadius bundles on http://127.0.0.1:${PORT}/  (${SURFACES.map((s) => `/${s}/`).join('  ')})`);
});
