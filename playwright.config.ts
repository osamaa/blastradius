import { defineConfig, devices } from '@playwright/test';

/**
 * UI tests drive the BUILT bundles (the files Forge will serve), each under its
 * own path prefix and behind a Custom-UI-strict Content-Security-Policy. Run
 * `npm run test:ui`, which builds first. `npm run test:ui:install` fetches the
 * browser once (no sudo; it lands under your home folder).
 */
const PORT = 4716;

export default defineConfig({
  testDir: 'static/app/tests',
  outputDir: 'test-results',
  fullyParallel: true,
  forbidOnly: true,
  retries: 0,
  // Two workers: enough to be quick, few enough that the frame-rate measurement is not starved.
  workers: 2,
  reporter: [['list']],
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    viewport: { width: 1600, height: 900 },
    deviceScaleFactor: 1,
    // Screenshots and the engine comparison use one fixed "today", so every run draws the same org.
    locale: 'en-GB',
    timezoneId: 'UTC',
    trace: 'off',
    video: 'off',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 } }],
  webServer: {
    command: 'node static/app/scripts/serve-built.mjs',
    url: `http://127.0.0.1:${PORT}/`,
    reuseExistingServer: true,
    timeout: 20_000,
    env: { PORT: String(PORT) },
  },
});
