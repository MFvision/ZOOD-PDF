import { defineConfig } from '@playwright/test';

// Temporary, never committed: the same specs against another build of the app.
const PORT = Number(process.env.WARRAQ_E2E_PORT ?? 4391);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const DIST = process.env.WARRAQ_E2E_DIST ?? 'dist';

export default defineConfig({
  testDir: './e2e',
  timeout: 120_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: ORIGIN,
    channel: 'chrome',
    headless: true,
    locale: 'en-US',
    acceptDownloads: true,
    viewport: { width: 1400, height: 1000 },
    serviceWorkers: 'block',
  },
  webServer: {
    command: `pnpm exec vite preview --host 127.0.0.1 --port ${PORT} --strictPort --outDir ${DIST}`,
    url: ORIGIN,
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
