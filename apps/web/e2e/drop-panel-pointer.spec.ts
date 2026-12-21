import { expect } from '@playwright/test';
import { test } from './helpers';
import type { Page } from '@playwright/test';

/**
 * docs/testing/regressions.md, entry 1: files dragged onto the drop panel at
 * the top of the screen lit a tile that was not the one under the pointer,
 * and could land on it. Fixed once, it came back with a later update.
 *
 * The real panel (`?dropzone=1`, packages/ui/src/sort/DropZone.tsx) on a
 * screen at 200%, against a stand-in for the desktop host that says where
 * the pointer is exactly as `src-tauri/src/sort.rs` does. For every target
 * of the panel, in Arabic and in English: the pointer over its middle lights
 * that target and no other, and files let go there go to it.
 */

test.use({ deviceScaleFactor: 2, viewport: { width: 660, height: 290 } });

interface Call {
  cmd: string;
  args: Record<string, unknown> | undefined;
}

/** The panel, open with a picture and a PDF in hand, in `lang`. */
async function openPanel(page: Page, lang: 'ar' | 'en') {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript((language) => {
    localStorage.setItem('warraq.preferences', JSON.stringify({ lang: language }));
    const callbacks = new Map<number, (event: unknown) => void>();
    const listeners: { event: string; handler: number }[] = [];
    const calls: unknown[] = [];
    let next = 1;
    const w = window as unknown as Record<string, unknown>;
    w.__calls = calls;
    w.__listening = () => listeners.map((one) => one.event);
    w.__emit = (event: string, payload: unknown) => {
      for (const one of listeners) if (one.event === event) callbacks.get(one.handler)?.({ event, payload });
    };
    w.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'dropzone' } },
      transformCallback(callback: (event: unknown) => void) {
        const id = next++;
        callbacks.set(id, callback);
        return id;
      },
      unregisterCallback(id: number) {
        callbacks.delete(id);
      },
      invoke(cmd: string, args: { event: string; handler: number } | undefined) {
        calls.push({ cmd, args });
        if (cmd === 'plugin:event|listen' && args) {
          listeners.push({ event: args.event, handler: args.handler });
          return Promise.resolve(listeners.length);
        }
        if (cmd === 'shelf_items') return Promise.resolve([]);
        if (cmd === 'shelf_has_phone') return Promise.resolve(false);
        return Promise.resolve(null);
      },
    };
  }, lang);
  await page.goto('/?dropzone=1');
  await expect.poll(() => page.evaluate(() => (window as unknown as { __listening: () => string[] }).__listening())).toContain('drop://pointer');
  await emit(page, 'drop://state', { look: 'open', count: 0, over: false });
  await emit(page, 'drop://hand', { names: ['صورة.png', 'عقد.pdf'], pictures: [], gone: [] });
  await emit(page, 'drop://state', { look: 'over', count: 0, over: true });
  await expect(page.locator('.zood-drop-stow')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
}

const emit = (page: Page, event: string, payload: unknown) =>
  page.evaluate(([name, sent]) => (window as unknown as { __emit: (event: string, payload: unknown) => void }).__emit(name as string, sent), [event, payload] as const);

const callsOf = (page: Page, cmd: string) =>
  page.evaluate((name) => (window as unknown as { __calls: Call[] }).__calls.filter((call) => call.cmd === name), cmd);

/** Every target of the panel: what it stands for, and its middle in CSS pixels. */
async function targets(page: Page) {
  const found = await page.locator('[data-drop]').evaluateAll((elements) =>
    elements.map((element) => {
      const box = element.getBoundingClientRect();
      return { id: (element as HTMLElement).dataset.drop ?? '', x: box.x + box.width / 2, y: box.y + box.height / 2, left: box.x };
    }),
  );
  expect(found.length, 'the panel shows its tiles, its formats and its pills').toBeGreaterThanOrEqual(6);
  return found;
}

/** What is lit now: each lit target's `data-drop`, once. */
const lit = (page: Page) =>
  page.locator('[data-drop].is-hot').evaluateAll((elements) => [...new Set(elements.map((element) => (element as HTMLElement).dataset.drop))]);

/**
 * How the host says "the pointer is at this place of the page", for a place
 * given in CSS pixels on this screen at 200%:
 * - Windows gives real pixels (twice the CSS ones here), which the host
 *   divides by the window's scale, 2, and says so;
 * - a Mac gives points, the page's own, and nothing is divided (scale 0);
 * - "Windows, wrong scale" is the fault that came back: the host took the
 *   window for 100% (it was made beside a screen of another scale), so it
 *   sent the real pixels undivided. The page knows its own ratio and puts
 *   it right.
 */
const HOSTS = {
  Windows: (x: number, y: number): [number, number, number] => [(x * 2) / 2, (y * 2) / 2, 2],
  'a Mac': (x: number, y: number): [number, number, number] => [x, y, 0],
  'Windows, wrong scale': (x: number, y: number): [number, number, number] => [x * 2, y * 2, 1],
} as const;

for (const lang of ['ar', 'en'] as const) {
  test.describe(`the drop panel in ${lang === 'ar' ? 'Arabic' : 'English'}, on a screen at 200%`, () => {
    test('lays its tiles out from the side the language reads from', async ({ page, stayLocal: _ }) => {
      await openPanel(page, lang);
      const tiles = (await targets(page)).filter((target) => target.id.startsWith('tile:'));
      expect(tiles.length).toBeGreaterThanOrEqual(2);
      // The first tile is on the right in Arabic, on the left in English.
      if (lang === 'ar') expect(tiles[0]!.left).toBeGreaterThan(tiles[1]!.left);
      else expect(tiles[0]!.left).toBeLessThan(tiles[1]!.left);
    });

    for (const [host, say] of Object.entries(HOSTS)) {
      test(`lights the target under the pointer and no other (${host})`, async ({ page, stayLocal: _ }) => {
        await openPanel(page, lang);
        for (const target of await targets(page)) {
          await emit(page, 'drop://pointer', say(target.x, target.y));
          await expect.poll(() => lit(page), `the pointer is over ${target.id}`).toEqual([target.id]);
        }
        // Off every target (the panel's top corner): nothing is lit.
        await emit(page, 'drop://pointer', say(3, 3));
        await expect.poll(() => lit(page)).toEqual([]);
      });

      test(`sends files let go on a pill to that pill, and on the shelf's place to the shelf (${host})`, async ({ page, stayLocal: _ }) => {
        await openPanel(page, lang);
        const all = await targets(page);
        const tools = all.find((target) => target.id === 'more:tools');
        const keep = all.find((target) => target.id === 'keep');
        expect(tools, 'All tools is on the panel').toBeTruthy();
        expect(keep, 'the place that keeps files on the shelf is on the panel').toBeTruthy();
        const dropped = (id: number, at: { x: number; y: number }) => {
          const [x, y, scale] = say(at.x, at.y);
          return { id, paths: ['/tmp/صورة.png', '/tmp/عقد.pdf'], names: ['صورة.png', 'عقد.pdf'], sizes: [10, 20], missed: 0, x, y, scale };
        };
        await emit(page, 'drop://dropped', dropped(7, tools!));
        await expect.poll(() => callsOf(page, 'zone_act')).toEqual([{ cmd: 'zone_act', args: { id: 7, act: 'tools' } }]);
        await emit(page, 'drop://dropped', dropped(8, keep!));
        await expect.poll(() => callsOf(page, 'zone_keep')).toEqual([{ cmd: 'zone_keep', args: { id: 8 } }]);
        expect(await callsOf(page, 'zone_took'), 'nothing was made into another format').toEqual([]);
      });
    }
  });
}
