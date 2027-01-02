import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { chooseTool, corpus, documentStatus, enterEditText, openPdf, pageBox, test, useAction } from './helpers';

/**
 * Quit, or a window's close button, in the same breath as a change. The
 * desktop host asks before it closes over unsaved work, by the number the
 * page last reported, and that number was a moment behind: on a slow
 * computer a letter typed into a form was reported a second and a half later,
 * and Quit pressed in that time said nothing (2026-12-31).
 *
 * The host is played by a stand-in put in before the app boots. Its `quit`
 * does what `src-tauri/src/quit.rs` does: a number reported is enough;
 * otherwise the page is asked, and waited for. A page that does not listen
 * for the question is closed over, as it was.
 */
const fixture = (name: string): string => fileURLToPath(new URL(`../../../tests/fixtures/forms/${name}`, import.meta.url));
const THREE_PAGES = corpus('generated/chrome-notonaskh-justified-3pages.pdf');

interface Stand {
  reported: number;
  /** Documents open, and details being typed, as the page has told the host. */
  open: number;
  typing: boolean;
  /** The store refuses what it is given. */
  refuses: boolean;
  /** My details, as the computer's own store holds them. */
  details: string | null;
  /** Quit as `quit.rs` does it: the page is asked when it has a document open or details being typed. */
  quit(): Promise<{ unsaved: number; took: number; asked: boolean }>;
}

async function desktopApp(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('warraq.tour', JSON.stringify({ seen: true, version: 100000 }));
    const callbacks = new Map<number, (payload: unknown) => void>();
    const listening = new Map<string, number>();
    const answers = new Map<number, (count: number) => void>();
    let next = 1;
    let asked = 0;
    const stand: Stand = {
      reported: 0,
      open: 0,
      typing: false,
      refuses: false,
      details: null,
      quit: async () => {
        const at = performance.now();
        const ask = callbacks.get(listening.get('warraq://unsaved-ask') ?? 0);
        let unsaved = stand.reported;
        const toAsk = ask && (stand.typing || (unsaved === 0 && stand.open > 0));
        if (toAsk) {
          const number = (asked += 1);
          const answer = await new Promise<number>((resolve) => {
            answers.set(number, resolve);
            // No answer in the host's three seconds: it says it is not sure (-1 here).
            setTimeout(() => resolve(-1), 3000);
            ask({ event: 'warraq://unsaved-ask', payload: number });
          });
          unsaved = unsaved > 0 ? Math.max(unsaved, answer) : answer;
        }
        return { unsaved, took: performance.now() - at, asked: Boolean(toAsk) };
      },
    };
    const stub = {
      metadata: { currentWindow: { label: 'main' } },
      transformCallback: (callback: (payload: unknown) => void) => {
        const id = next++;
        callbacks.set(id, callback);
        return id;
      },
      unregisterCallback: (id: number) => callbacks.delete(id),
      invoke: (cmd: string, args: { event?: string; handler?: number; count?: number; asked?: number; json?: string; typing?: boolean }) => {
        switch (cmd) {
          case 'unsaved_report':
            stand.reported = args.count ?? 0;
            return Promise.resolve(null);
          case 'unsaved_answer':
            answers.get(args.asked ?? 0)?.(args.count ?? 0);
            return Promise.resolve(null);
          case 'open_report':
            stand.open = args.count ?? 0;
            return Promise.resolve(null);
          case 'typing_report':
            stand.typing = args.typing === true;
            return Promise.resolve(null);
          case 'profile_get':
            return Promise.resolve(stand.details);
          case 'profile_set':
            if (stand.refuses) return Promise.reject(new Error('E_KEYCHAIN: refused'));
            stand.details = args.json ?? null;
            return Promise.resolve(null);
          case 'open_requests':
            return Promise.resolve([]);
          case 'session_load':
          case 'session_save':
          case 'close_words':
          case 'recent_remember':
          case 'recent_forget':
          case 'plugin:event|unlisten':
            return Promise.resolve(null);
          case 'plugin:event|listen':
            listening.set(args.event ?? '', args.handler ?? 0);
            return Promise.resolve(next++);
          default:
            return Promise.reject(new Error(`not played by this stand-in: ${cmd}`));
        }
      },
    };
    // Seen as the desktop host only once the engine's worker is made, so the
    // engine is the WebAssembly one (the desktop's own is linked into the host).
    let shown = false;
    const RealWorker = window.Worker;
    window.Worker = new Proxy(RealWorker, {
      construct(target, parameters) {
        const made = Reflect.construct(target, parameters) as Worker;
        shown = true;
        return made;
      },
    });
    Object.defineProperty(window, '__TAURI_INTERNALS__', { get: () => (shown ? stub : undefined), configurable: true });
    (window as unknown as { __stand: Stand }).__stand = stand;
  });
  await page.goto('/');
}

const quit = (page: Page) => page.evaluate(() => (window as unknown as { __stand: Stand }).__stand.quit());
const slowed = async (page: Page, rate: number) => (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate });

test('nothing changed: Quit is answered at once, with nothing to ask about', async ({ page, stayLocal: _ }) => {
  await desktopApp(page);
  await openPdf(page, THREE_PAGES);
  await expect(documentStatus(page)).toContainText('Page 1 of 3');
  // Read, not changed: a click on the page and a key that turns it.
  const box = await pageBox(page);
  await page.mouse.click(box.x + box.width / 2, box.y + 200);
  await page.keyboard.press('PageDown');
  const read = await quit(page);
  expect(read.unsaved).toBe(0);
  expect(read.took).toBeLessThan(1000);
  await page.waitForTimeout(3200);
  const idle = await quit(page);
  expect(idle.unsaved).toBe(0);
  expect(idle.took).toBeLessThan(100);
});

test.describe('details typed in Settings and not saved, then Quit', () => {
  const host = <K extends keyof Stand>(page: Page, key: K) => page.evaluate((k) => (window as unknown as { __stand: Stand }).__stand[k], key) as Promise<Stand[K]>;
  const typeName = async (page: Page) => {
    await page.getByRole('menubar').getByRole('menuitem', { name: 'ZOOD PDF' }).click();
    await page.getByRole('menuitem', { name: /^Settings…/ }).click();
    const sheet = page.getByRole('dialog', { name: 'Settings' });
    await sheet.getByRole('navigation').getByRole('button', { name: 'My details', exact: true }).click();
    await sheet.getByLabel('Name (English)', { exact: true }).fill('Salem Test');
  };

  // The first day: nothing is open yet, and the host asked no window then.
  for (const open of [true, false])
    test(`at once, with ${open ? 'a' : 'no'} document open: they are kept, and nothing is asked`, async ({ page, stayLocal: _ }) => {
      await desktopApp(page);
      if (open) await openPdf(page, THREE_PAGES);
      await typeName(page);
      expect(await quit(page)).toMatchObject({ unsaved: 0, asked: true });
      expect(await host(page, 'details')).toContain('Salem Test');
      expect(await host(page, 'typing')).toBe(false);
    });

  test('a second later: they are kept already, and no window has to be asked', async ({ page, stayLocal: _ }) => {
    await desktopApp(page);
    await typeName(page);
    await expect.poll(() => host(page, 'details')).toContain('Salem Test');
    await expect.poll(() => host(page, 'typing')).toBe(false);
    expect(await quit(page)).toMatchObject({ unsaved: 0, asked: false });
  });

  test('the store refuses them: the host is not told that nothing is unsaved, and the page says so', async ({ page, stayLocal: _ }) => {
    await desktopApp(page);
    await page.evaluate(() => void ((window as unknown as { __stand: Stand }).__stand.refuses = true));
    await typeName(page);
    expect((await quit(page)).unsaved).toBe(-1);
    await expect(page.getByText('Your details were not saved', { exact: false }).first()).toBeVisible();
  });
});

for (const rate of [1, 6]) {
  test(`a letter typed into a form, then Quit at once${rate > 1 ? ', on a slow computer' : ''}`, async ({ page, stayLocal: _ }) => {
    await desktopApp(page);
    await openPdf(page, fixture('choices-plain.pdf'));
    await chooseTool(page, 'Fill & sign');
    await page.locator('embedpdf-container').locator('input[name="needed"]').click();
    await slowed(page, rate);
    await page.keyboard.press('a');
    expect((await quit(page)).unsaved).toBe(1);
  });
}

test('a stroke the pen has not written yet, then Quit at once', async ({ page, stayLocal: _ }) => {
  await desktopApp(page);
  await openPdf(page, THREE_PAGES);
  await chooseTool(page, 'Comment');
  await useAction(page, 'Draw');
  const box = await pageBox(page);
  await page.mouse.move(box.x + 100, box.y + 120);
  await page.mouse.down();
  await page.mouse.move(box.x + 180, box.y + 200, { steps: 6 });
  await page.mouse.up();
  expect((await quit(page)).unsaved).toBe(1);
});

test('a page deleted in Organize pages, then Quit at once', async ({ page, stayLocal: _ }) => {
  await desktopApp(page);
  await openPdf(page, THREE_PAGES);
  await chooseTool(page, 'Organize');
  await page.getByRole('listbox', { name: 'Pages' }).getByRole('option', { name: 'Page 2', exact: true }).click();
  await slowed(page, 6);
  // Pressed inside the page, and Quit with it: nothing can come between.
  const button = page.locator('.pane-end').getByRole('button', { name: 'Delete', exact: true });
  const said = await button.evaluate((node) => {
    (node as HTMLElement).click();
    return (window as unknown as { __stand: Stand }).__stand.quit();
  });
  expect(said.unsaved).toBe(1);
});

test('words typed in an edit box that is still open are asked about, and not once they are given up', async ({ page, stayLocal: _ }) => {
  await desktopApp(page);
  await openPdf(page, THREE_PAGES);
  await enterEditText(page);
  await page.locator('section[data-page="1"] .edit-box').first().click();
  const area = page.locator('.paragraph-editor-area');
  await expect(area).toBeFocused();
  expect((await quit(page)).unsaved).toBe(0);
  await page.keyboard.type(' new');
  expect((await quit(page)).unsaved).toBe(1);
  await page.keyboard.press('Escape');
  await expect(area).toHaveCount(0);
  expect((await quit(page)).unsaved).toBe(0);
});

test('words typed in the box of Add text are asked about while it is open, and not once they are given up', async ({ page, stayLocal: _ }) => {
  await desktopApp(page);
  await openPdf(page, THREE_PAGES);
  const first = await enterEditText(page);
  await page.getByRole('button', { name: 'Add text' }).click();
  await first.locator('.edit-place-target').click({ position: { x: 120, y: 60 } });
  const box = page.getByRole('textbox', { name: 'New text' });
  await expect(box).toBeFocused();
  expect((await quit(page)).unsaved).toBe(0);
  await page.keyboard.type('Nora');
  expect((await quit(page)).unsaved).toBe(1);
  await page.keyboard.press('Escape');
  await expect(box).toHaveCount(0);
  expect((await quit(page)).unsaved).toBe(0);
});

test('a text moved in an edit box that is still open is asked about', async ({ page, stayLocal: _ }) => {
  await desktopApp(page);
  await openPdf(page, THREE_PAGES);
  const first = await enterEditText(page);
  await first.locator('.edit-box').first().click();
  await expect(page.locator('.paragraph-editor-area')).toBeFocused();
  await page.locator('.paragraph-editor').getByRole('button', { name: 'Move', exact: true }).focus();
  expect((await quit(page)).unsaved).toBe(0);
  await page.keyboard.press('Shift+ArrowDown');
  expect((await quit(page)).unsaved).toBe(1);
});

test('words being typed on a page from Fill & sign are asked about, and not once they are given up', async ({ page, stayLocal: _ }) => {
  // The window's own close button does not take the keyboard from the box, so nothing had put the words on the page.
  await desktopApp(page);
  await openPdf(page, THREE_PAGES);
  await chooseTool(page, 'Fill & sign');
  await useAction(page, 'Type on the page');
  const sheet = await pageBox(page);
  await page.mouse.click(sheet.x + sheet.width * 0.3, sheet.y + 40);
  const box = page.locator('textarea.embed-text-input');
  await expect(box).toBeFocused();
  expect((await quit(page)).unsaved).toBe(0);
  await page.keyboard.type('Nora');
  expect((await quit(page)).unsaved).toBe(1);
  // Escape keeps them (`mark-keys.spec.ts`): Cancel is what gives them up.
  await page.locator('.embed-text').getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(box).toHaveCount(0);
  expect((await quit(page)).unsaved).toBe(0);
});
