import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { corpus, openPdf, test } from './helpers';

/**
 * ZOOD ended from Task Manager, or by a crash, a second after something was
 * stored (L178): the page's own storage is not on the disk yet. Here the next
 * start is a page whose storage is as it was before the change, with what the
 * host had kept (`kept_page.rs`), which hands it over before any script runs.
 */

const FILE = corpus('generated/chrome-notonaskh-justified-3pages.pdf');

interface Entry {
  key: string;
  at: number;
  value: string | null;
}

/** ZOOD on the computer: the host keeps what the page hands it, newest of each. */
async function computer(page: Page, storage: Record<string, string>, kept: Entry[]) {
  await page.addInitScript(
    ([stored, given]) => {
      for (const [key, value] of Object.entries(stored)) localStorage.setItem(key, value);
      const host = window as unknown as { __zoodKept: unknown; __disk: Entry[] };
      host.__zoodKept = given;
      host.__disk = [...given];
      let next = 1;
      const internals = {
        metadata: { currentWindow: { label: 'main' } },
        transformCallback: () => next++,
        unregisterCallback: () => undefined,
        invoke: (cmd: string, args: { entries: Entry[] }) => {
          if (cmd === 'page_keep') {
            const keys = args.entries.map((one) => one.key);
            host.__disk = [...host.__disk.filter((one) => !keys.includes(one.key)), ...args.entries];
            return Promise.resolve(null);
          }
          return cmd.startsWith('plugin:event') ? Promise.resolve(next++) : Promise.reject(new Error(`not in this test: ${cmd}`));
        },
      };
      // Seen as the desktop host only once the engine's worker is made, so the
      // engine is the WebAssembly one (as in quit-unsaved.spec.ts).
      let shown = false;
      window.Worker = new Proxy(window.Worker, {
        construct(target, parameters) {
          shown = true;
          return Reflect.construct(target, parameters) as Worker;
        },
      });
      Object.defineProperty(window, '__TAURI_INTERNALS__', { get: () => (shown ? internals : undefined), configurable: true });
    },
    [storage, kept] as const,
  );
  await page.goto('/');
}

const stored = (page: Page) => page.evaluate(() => ({ ...localStorage }) as Record<string, string>);
const disk = (page: Page) => page.evaluate(() => (window as unknown as { __disk: Entry[] }).__disk);

test('the dark look chosen and a file opened just before: both are there at the next start', async ({ page, context, stayLocal: _ }) => {
  const first = { 'warraq.tour': JSON.stringify({ seen: true, version: 100000 }), 'warraq.preferences': JSON.stringify({ lang: 'en', theme: 'light' }) };
  await computer(page, first, []);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  const before = await stored(page);
  await page.getByRole('menubar').getByRole('menuitem', { name: 'View' }).click();
  await page.getByRole('menuitemradio', { name: 'Appearance: Dark' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await openPdf(page, FILE);
  await expect.poll(async () => (await disk(page)).map((one) => one.key)).toContain('warraq.recent');
  const kept = await disk(page);
  await page.close();

  const again = await context.newPage();
  await again.addInitScript(() => localStorage.clear());
  await computer(again, before, kept);
  await expect(again.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(again.locator('.recent-card', { hasText: 'chrome-notonaskh-justified-3pages' })).toBeVisible();
});
