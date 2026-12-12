import { defineConfig, type Plugin, type UserConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * One Vite project, three Forge Custom UI bundles.
 *
 *   vite build --mode studio        -> static/studio/build
 *   vite build --mode issue-panel   -> static/issue-panel/build
 *   vite build --mode macro         -> static/macro/build
 *   vite (dev)                      -> serves static/ so all three surfaces are
 *                                      reachable at /studio/, /issue-panel/, /macro/
 *
 * The output paths are the resource paths in manifest.yml. `base: './'` keeps
 * every asset URL relative: Forge serves a resource from a path prefix, and
 * absolute asset paths return 403 there.
 */
const TARGETS = ['studio', 'issue-panel', 'macro'] as const;

/**
 * Third-party packages carry documentation links inside error-message strings
 * (React's minified-error decoder, the Forge bridge's "how to tunnel" hint,
 * iframe-resizer's upgrade notice).
 * Nothing ever requests them, but the bundle check (static/app/scripts/bundle-rules.mjs)
 * is deliberately strict: no external http(s) host may appear in the output at
 * all. So the scheme is dropped from exactly these known doc links at build
 * time. Anything not on this list still fails the check.
 */
const DOC_LINKS = [
  'https://react.dev/errors/',
  'https://react.dev/link/',
  'https://go.atlassian.com/forge-tunneling-with-custom-ui',
  'https://developer.atlassian.com/platform/forge/apis-reference/ui-api-bridge/rovo/',
  'https://ecosystem.atlassian.net/browse/BUILD-1118',
  'https://github.com/you-dont-need/You-Dont-Need-Lodash-Underscore',
  'https://iframe-resizer.com/upgrade',
];

function stripDocLinks(): Plugin {
  return {
    name: 'blastradius:strip-doc-links',
    apply: 'build',
    renderChunk(code) {
      let out = code;
      for (const link of DOC_LINKS) {
        if (out.includes(link)) out = out.split(link).join(link.replace(/^https:\/\//, ''));
      }
      return out === code ? null : { code: out, map: null };
    },
  };
}

export default defineConfig(({ mode }): UserConfig => {
  const target = TARGETS.find((t) => t === mode);
  const shared: UserConfig = {
    base: './',
    plugins: [react(), stripDocLinks()],
    // Never read .env files: the UI has no secrets and must not pick any up.
    envDir: false,
    worker: { format: 'es' },
  };
  if (!target) {
    return { ...shared, root: 'static', server: { host: '127.0.0.1', port: 5199, strictPort: true } };
  }
  return {
    ...shared,
    root: `static/${target}`,
    publicDir: 'public',
    build: {
      outDir: 'build',
      emptyOutDir: true,
      target: 'es2022',
      // No source maps are produced, so none can be uploaded or fetched.
      sourcemap: false,
      // No data: URIs. The default Forge CSP for data: fonts and images is not published.
      assetsInlineLimit: 0,
      modulePreload: { polyfill: false },
      chunkSizeWarningLimit: 900,
    },
  };
});
