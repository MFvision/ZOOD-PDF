import { defineConfig } from '@playwright/test';
const PORT = Number(process.env.WARRAQ_E2E_PORT ?? 4399);
export default defineConfig({
  testDir: './e2e', testMatch: /bt-.*\.spec\.ts/, timeout: 60_000, expect: { timeout: 8_000 }, workers: 3, fullyParallel: true, reporter: [['list']],
  outputDir: '/tmp/bt-results',
  use: { baseURL: `http://127.0.0.1:${PORT}`, headless: true, launchOptions: { executablePath: '/opt/pw-browsers/chromium' }, locale: 'en-US', viewport: { width: 1400, height: 1000 }, serviceWorkers: 'block' },
  webServer: { command: `pnpm exec vite preview --outDir ${process.env.BT_DIST ?? '/tmp/web-dist'} --host 127.0.0.1 --port ${PORT} --strictPort`, url: `http://127.0.0.1:${PORT}`, reuseExistingServer: true, timeout: 60_000 },
});
