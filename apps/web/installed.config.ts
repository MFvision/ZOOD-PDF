import { defineConfig } from '@playwright/test';

/**
 * What cannot be asked of the installed app, and why. Each is proven in the
 * browser, in CI. Nothing is listed here because it failed: only because its
 * own means (a stand-in, a touch screen) are not there, or because the app is
 * meant to differ.
 */
const NOT_HERE = [
  // They bring a stand-in of the desktop, where the real one is now.
  /open-save\.spec\.ts.*\b(A14|A17|B1|B2|B3):/,
  /save-once\.spec\.ts/,
  /redact-copies\.spec\.ts.*(on the desktop|Library)/,
  /protected-copies\.spec\.ts.*Combine in the quick window/,
  // They bring a stand-in of the model, which the app downloads for itself.
  /wallet\.spec\.ts.*"remember that" keeps a note/,
  /learn-details\.spec\.ts.*the chat keeps what you say of yourself/,
  // Right only in a browser: no timestamps there; fonts of the computer that it cannot reach; a page loaded again starts at Home.
  /signatures\.spec\.ts.*the browser build says why/,
  /convert-quality\.spec\.ts.*PowerPoint to PDF and back: each text in a face/,
  /combine\.spec\.ts.*from the home screen: add, reorder/,
  // EmbedPDF's own Print, which the app replaces with its own.
  /typed-on-page\.spec\.ts.*with a menu or a window of the viewer open/,
  // These machines have no touch screen.
  /typed-on-page\.spec\.ts.*under a finger/,
];

/**
 * The browser tests, run in the installed Windows app (`e2e/installed.ts`):
 * `ZOOD_APP=<path to warraq-desktop.exe>`. No server and no build: the app
 * brings its own page and its own engine. One at a time: there is one app.
 */
export default defineConfig({
  testDir: './e2e',
  grepInvert: NOT_HERE,
  timeout: 180_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: { baseURL: 'http://tauri.localhost', locale: 'en-US' },
});
