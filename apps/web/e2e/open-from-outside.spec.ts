import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { INVOICE, corpus, test } from './helpers';

/**
 * A PDF opened from outside the window on the desktop: double-clicked in
 * Explorer, "Open with", or handed over by a second launch while the app
 * runs (`apps/desktop/src-tauri/src/open_queue.rs`, `state/AppContext.tsx`).
 *
 * The owner double-clicked a PDF on his PC and it did not open; he had to
 * look for it among the tabs brought back from the last run (2026-12-21).
 * What these pin: the file asked for always ends up as the tab in front,
 * several arriving together all open, and one that cannot be read says so
 * by name instead of nothing happening.
 *
 * The host is played by a stand-in put in before the app boots: it answers
 * the few commands this path uses (`open_requests`, `read_file_bytes`,
 * `session_load`) and delivers `warraq://open-file` as the host does. It
 * shows itself only once the engine's worker exists, so the engine stays
 * the real WebAssembly one.
 */

const THREE_PAGES = corpus('generated/chrome-notonaskh-justified-3pages.pdf');
const MIXED = corpus('generated/chrome-cairo-mixed-invoice.pdf');

const A = 'C:\\Users\\me\\Documents\\عقد الإيجار.pdf';
const B = 'C:\\Users\\me\\Documents\\report two.pdf';
const C = 'C:\\Users\\me\\Documents\\invoice.pdf';
const LOCKED = 'C:\\Users\\me\\OneDrive\\held by another app.pdf';

const base64 = (file: string) => readFileSync(file).toString('base64');

interface Waiting {
  path: string;
  tool: string | null;
}

interface Given {
  /** What each path holds, as base64; a string starting with `E_` is the host's refusal to read it. */
  files: Record<string, string>;
  /** Files named on the command line of this launch. */
  waiting?: Waiting[];
  /** The window this page is: `main` (the default) or a document window's (`doc-1`). */
  label?: string;
  /** Settings > Viewing > Open documents in, as the person left it. */
  openIn?: 'tabs' | 'windows';
  /** The tabs of the last run (`session.rs`). */
  session?: { tabs: { path: string; page: number; group: null }[]; groups: []; active: number | null } | null;
}

async function desktopApp(page: Page, given: Given) {
  await page.addInitScript((start) => {
    const w = window as unknown as Record<string, unknown>;
    if (start.openIn) localStorage.setItem('zood.settings', JSON.stringify({ openIn: start.openIn }));
    /** The document windows the page asked the host for. */
    const windows: { path?: string; tool?: string | null }[] = [];
    w.__windows = windows;
    const callbacks = new Map<number, (payload: unknown) => void>();
    const listening = new Map<string, number>();
    let next = 1;
    const waiting = [...(start.waiting ?? [])];
    const files = start.files;
    const stub = {
      metadata: { currentWindow: { label: start.label ?? 'main' } },
      transformCallback: (callback: (payload: unknown) => void) => {
        const id = next++;
        callbacks.set(id, callback);
        return id;
      },
      unregisterCallback: (id: number) => callbacks.delete(id),
      invoke: (cmd: string, args: { path?: string; tool?: string | null; event?: string; handler?: number }) => {
        switch (cmd) {
          case 'open_document_window':
            windows.push({ path: args.path, tool: args.tool ?? null });
            return Promise.resolve(`doc-${windows.length}`);
          case 'open_requests':
            return Promise.resolve(waiting.splice(0));
          case 'session_load':
            return Promise.resolve(start.session ?? null);
          // Nothing kept yet. Not answered, each is told as a failure over the pages the
          // tests look at, when the desktop is seen before they are read.
          case 'session_save':
          case 'profile_get':
          case 'saved_signatures_get':
          case 'recent_remember':
            return Promise.resolve(null);
          // Asked by every start and every opening, and answered here as a computer that keeps nothing yet does.
          // Refused, each came out as an error notice of its own: seen only on a busy machine, where it was there
          // before the test had looked (2026-12-31).
          case 'profile_get':
          case 'saved_signatures_get':
          case 'recent_remember':
            return Promise.resolve(null);
          case 'read_file_bytes': {
            const held = files[args.path ?? ''];
            if (held === undefined) return Promise.reject(new Error(`E_SCOPE: ${args.path} was not chosen`));
            if (held.startsWith('E_')) return Promise.reject(new Error(held));
            const text = atob(held);
            const bytes = new Uint8Array(text.length);
            for (let i = 0; i < text.length; i += 1) bytes[i] = text.charCodeAt(i);
            return Promise.resolve(bytes.buffer);
          }
          case 'plugin:event|listen':
            listening.set(args.event ?? '', args.handler ?? 0);
            return Promise.resolve(next++);
          case 'plugin:event|unlisten':
            return Promise.resolve(null);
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
    const announce = () => callbacks.get(listening.get('warraq://open-file') ?? 0)?.({ event: 'warraq://open-file', payload: null });
    /** A second launch handing files over: each waits, then the window is told. */
    w.__arrive = (paths: string[], tool: string | null = null) => {
      for (const path of paths) {
        waiting.push({ path, tool });
        announce();
      }
    };
    /** A file left waiting that the window was never told about. */
    w.__wait = (path: string) => waiting.push({ path, tool: null });
  }, given);
  await page.goto('/');
  await expect(page.locator('.shell')).toBeVisible();
}

const arrive = (page: Page, paths: string[]) => page.evaluate((list) => (window as unknown as { __arrive: (paths: string[]) => void }).__arrive(list), paths);

const tabsOf = (page: Page) => page.getByRole('tablist', { name: 'Open documents' }).getByRole('tab');
const inFront = (page: Page) => page.getByRole('tablist', { name: 'Open documents' }).getByRole('tab', { selected: true });

test('a double-clicked PDF opens in front of the tabs brought back from the last run, even twelve of them', async ({ page, stayLocal: _ }) => {
  // Twelve tabs were the most there could be: the file asked for was turned
  // away with a passing note, and the window opened on tabs with nothing shown.
  const last = Array.from({ length: 12 }, (_unused, n) => `C:\\Users\\me\\Documents\\last ${n + 1}.pdf`);
  await desktopApp(page, {
    files: { [A]: base64(THREE_PAGES), ...Object.fromEntries(last.map((path) => [path, base64(MIXED)])) },
    waiting: [{ path: A, tool: null }],
    session: { tabs: last.map((path) => ({ path, page: 1, group: null })), groups: [], active: 3 },
  });
  await expect(tabsOf(page)).toHaveCount(13);
  await expect(inFront(page)).toHaveCount(1);
  await expect(inFront(page)).toContainText('عقد الإيجار');
  await expect(page.locator('.banner-error')).toHaveCount(0);
});

test('a PDF double-clicked while the app runs opens in front', async ({ page, stayLocal: _ }) => {
  await desktopApp(page, { files: { [A]: base64(THREE_PAGES), [B]: base64(MIXED) }, waiting: [{ path: A, tool: null }] });
  await expect(tabsOf(page)).toHaveCount(1);
  await arrive(page, [B]);
  await expect(tabsOf(page)).toHaveCount(2);
  await expect(inFront(page)).toContainText('report two');
  // The same file double-clicked again: its tab comes to the front, not a second one.
  await arrive(page, [A]);
  await expect(inFront(page)).toContainText('عقد الإيجار');
  await expect(tabsOf(page)).toHaveCount(2);
});

test('PDFs that arrive together all open', async ({ page, stayLocal: _ }) => {
  // Three selected in Explorer, then Enter: Windows starts the app once for
  // each. The newest open used to win, and the ones before it were dropped.
  await desktopApp(page, { files: { [A]: base64(THREE_PAGES), [B]: base64(MIXED), [C]: base64(INVOICE) } });
  await expect(tabsOf(page)).toHaveCount(0);
  await arrive(page, [A, B, C]);
  await expect(tabsOf(page)).toHaveCount(3);
  await expect(inFront(page)).toContainText('invoice');
  const names = await page.locator('.tab:not(.tab-home) .tab-title').allTextContents();
  expect(names.map((name) => name.trim())).toEqual(['عقد الإيجار', 'report two', 'invoice']);
});

test('several files named by one launch all open', async ({ page, stayLocal: _ }) => {
  await desktopApp(page, {
    files: { [A]: base64(THREE_PAGES), [B]: base64(MIXED) },
    waiting: [
      { path: A, tool: null },
      { path: B, tool: null },
    ],
  });
  await expect(tabsOf(page)).toHaveCount(2);
  await expect(inFront(page)).toContainText('report two');
});

test('a file that cannot be read says so by name, and the others still open', async ({ page, stayLocal: _ }) => {
  await desktopApp(page, {
    files: {
      [A]: base64(THREE_PAGES),
      [B]: base64(MIXED),
      [LOCKED]: `E_IO: ${LOCKED}: The process cannot access the file because it is being used by another process. (os error 32)`,
    },
    waiting: [{ path: A, tool: null }],
  });
  await expect(tabsOf(page)).toHaveCount(1);
  await arrive(page, [LOCKED, B]);
  const banner = page.locator('.banner-error');
  await expect(banner).toContainText('“held by another app” could not be read');
  await expect(banner).toContainText('Another app may be holding it');
  await expect(tabsOf(page)).toHaveCount(2);
  await expect(inFront(page)).toContainText('report two');
});

test('at start, a file that cannot be read says so, and the last run’s front tab shows under it', async ({ page, stayLocal: _ }) => {
  await desktopApp(page, {
    files: {
      [A]: base64(THREE_PAGES),
      [B]: base64(MIXED),
      [LOCKED]: `E_IO: ${LOCKED}: The system cannot find the file specified. (os error 2)`,
    },
    waiting: [{ path: LOCKED, tool: null }],
    session: {
      tabs: [
        { path: A, page: 1, group: null },
        { path: B, page: 1, group: null },
      ],
      groups: [],
      active: 1,
    },
  });
  await expect(page.locator('.banner-error')).toContainText('“held by another app” was not opened: it is no longer where it was');
  await expect(tabsOf(page)).toHaveCount(2);
  await expect(inFront(page)).toContainText('report two');
});

test('a file announced before the window listened is opened when the window comes to the front', async ({ page, stayLocal: _ }) => {
  await desktopApp(page, { files: { [A]: base64(THREE_PAGES), [B]: base64(MIXED) }, waiting: [{ path: A, tool: null }] });
  await expect(tabsOf(page)).toHaveCount(1);
  await page.evaluate((path) => (window as unknown as { __wait: (path: string) => void }).__wait(path), B);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(tabsOf(page)).toHaveCount(2);
  await expect(inFront(page)).toContainText('report two');
});

/**
 * Settings > Viewing > "Open documents in: New windows" (`doc_window.rs`).
 * A file from outside reaches the main window first; with a document open
 * there it goes to a window of its own, and so does the tool it was to open
 * at. That tool was applied to the main window's document instead: a quick
 * "Sign" opened Fill & sign on the wrong file, a quick "Print" printed it.
 */
const windowsAsked = (page: Page) => page.evaluate(() => (window as unknown as { __windows: { path?: string; tool?: string | null }[] }).__windows);
const toolOpen = (page: Page) => page.getByRole('button', { name: 'Back to all tools' });

test('with "New windows" on, a PDF from outside gets a window of its own, and its tool goes with it', async ({ page, stayLocal: _ }) => {
  await desktopApp(page, { files: { [A]: base64(THREE_PAGES), [B]: base64(MIXED), [C]: base64(INVOICE) }, waiting: [{ path: A, tool: null }], openIn: 'windows' });
  // The first document opens here: there is nothing to keep apart yet.
  await expect(tabsOf(page)).toHaveCount(1);
  expect(await windowsAsked(page)).toEqual([]);
  await page.evaluate((path) => (window as unknown as { __arrive: (paths: string[], tool: string) => void }).__arrive([path], 'fillSign'), B);
  await expect.poll(() => windowsAsked(page)).toEqual([{ path: B, tool: 'fillSign' }]);
  await arrive(page, [C]);
  await expect.poll(() => windowsAsked(page)).toEqual([
    { path: B, tool: 'fillSign' },
    { path: C, tool: null },
  ]);
  // This window keeps its own document, and no tool opened on it.
  await expect(tabsOf(page)).toHaveCount(1);
  await expect(inFront(page)).toContainText('عقد الإيجار');
  await expect(toolOpen(page)).toHaveCount(0);
  await expect(page.locator('.banner-error')).toHaveCount(0);
});

test('a document window opens its own file at the tool that came with it', async ({ page, stayLocal: _ }) => {
  await desktopApp(page, { files: { [B]: base64(MIXED) }, waiting: [{ path: B, tool: 'fillSign' }], label: 'doc-1', openIn: 'windows' });
  await expect(tabsOf(page)).toHaveCount(1);
  await expect(inFront(page)).toContainText('report two');
  await expect(toolOpen(page)).toBeVisible();
  // Its own file opens here, not in yet another window.
  expect(await windowsAsked(page)).toEqual([]);
});
