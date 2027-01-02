import { defineConfig } from '@playwright/test';
import browser from './playwright.config';

/**
 * The same browser tests with the engine of the Mac app: native code, and
 * PDFium painting the engine's pictures. A browser build has neither, so a
 * tool that was wrong only there passed every check (2027-01-01).
 */
const PORT = Number(process.env.WARRAQ_E2E_PORT ?? 4391);

export default defineConfig({
  ...browser,
  webServer: { command: `node e2e/computer/start.mjs ${PORT}`, url: `http://127.0.0.1:${PORT}`, reuseExistingServer: false, timeout: 60_000 },
});
