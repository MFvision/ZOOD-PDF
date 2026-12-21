import type { Locator, Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { corpus, embedTiles } from './helpers';

/**
 * What `settings-behaviour.spec.ts` stands on: the app started as a person
 * finds it (in a browser, or as the desktop app with the host played by a
 * stand-in), the Settings window driven by its real controls, and what the
 * app then shows read back from the page.
 */

export type Host = 'web' | 'desktop';

export const SETTINGS_KEY = 'zood.settings';

/** Seven small files, each its own tab. */
export const DOCS = [
  corpus('generated/chrome-notonaskh-justified-3pages.pdf'),
  corpus('generated/chrome-cairo-mixed-invoice.pdf'),
  corpus('generated/coretext-sfarabic-mixed-invoice.pdf'),
  corpus('generated/chrome-amiri-tashkeel-ligatures.pdf'),
  corpus('generated/chrome-ibmplex-bidi-stress.pdf'),
  corpus('generated/chrome-vazirmatn-persian-prose.pdf'),
  corpus('generated/chrome-nastaliq-urdu-prose.pdf'),
] as const;

/** Where the desktop stand-in keeps the same files. */
export const pathOf = (n: number) => `C:\\Users\\Sami\\Documents\\file ${n + 1}.pdf`;

export interface Boot {
  host: Host;
  lang?: 'ar' | 'en';
  theme?: 'system' | 'light' | 'dark';
  look?: string;
  /** Kept settings the person starts with (written once, before the first start). */
  seed?: Record<string, unknown>;
  /** Other kept values, by storage key (written once). */
  storage?: Record<string, unknown>;
  /** The tabs of the last run, for the desktop's "Last documents". */
  session?: number[];
}

/** Every error the page reports while a test runs. */
export function watch(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(`page error: ${String(error).slice(0, 300)}`));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const text = message.text();
    // Chrome's note about a policy line it reads only from a header: not the app's.
    if (/frame-ancestors/.test(text)) return;
    errors.push(`console: ${text.slice(0, 300)}`);
  });
  return errors;
}

const base64 = (file: string) => readFileSync(file).toString('base64');
let heldFiles: Record<string, string> | null = null;
const files = () => (heldFiles ??= Object.fromEntries(DOCS.map((file, n) => [pathOf(n), base64(file)])));

/**
 * Starts the app. The seed is written once for the whole browser context
 * (so a reload, and a second window, find what the app itself kept); the
 * desktop host is played again at every load, with what it keeps (the ring,
 * the menu, Put away) held in storage as the real host holds it on disk.
 */
export async function boot(page: Page, given: Boot): Promise<void> {
  await page.addInitScript(
    ({ lang, theme, look, seed, storage }) => {
      if (localStorage.getItem('e2e.seeded')) return;
      localStorage.setItem('e2e.seeded', '1');
      localStorage.setItem('warraq.preferences', JSON.stringify({ lang, ...(theme ? { theme } : {}), ...(look ? { look } : {}) }));
      localStorage.setItem('warraq.fontLibrary', JSON.stringify({ allowed: false }));
      // A person who has seen the welcome tour (the desktop app opens it over the window the first time).
      localStorage.setItem('warraq.tour', JSON.stringify({ seen: true, version: 9999 }));
      if (seed) localStorage.setItem('zood.settings', JSON.stringify(seed));
      else localStorage.removeItem('zood.settings');
      for (const [key, value] of Object.entries(storage ?? {})) localStorage.setItem(key, JSON.stringify(value));
    },
    { lang: given.lang ?? 'en', theme: given.theme, look: given.look, seed: given.seed, storage: given.storage },
  );
  if (given.host === 'desktop') {
    await page.addInitScript(
      ({ held, session }) => {
        Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'Win32', configurable: true });
        const w = window as unknown as Record<string, unknown>;
        const callbacks = new Map<number, (payload: unknown) => void>();
        const listening = new Map<string, number[]>();
        const calls: { cmd: string; args: unknown }[] = [];
        const waiting: { path: string; tool: null }[] = [];
        let next = 1;
        const HOST = 'e2e.host';
        const kept = (): Record<string, unknown> => JSON.parse(localStorage.getItem(HOST) ?? '{}') as Record<string, unknown>;
        const keep = (patch: Record<string, unknown>) => localStorage.setItem(HOST, JSON.stringify({ ...kept(), ...patch }));
        const home = 'C:\\Users\\Sami';
        const ring = () => ({ ring: true, background: true, scale: 1, shortcut: 'CommandOrControl+Alt+Z', dragKey: 'any', dropZone: true, ...((kept().ring as object) ?? {}) });
        const stub = {
          metadata: { currentWindow: { label: 'main' } },
          transformCallback: (callback: (payload: unknown) => void) => {
            const id = next++;
            callbacks.set(id, callback);
            return id;
          },
          unregisterCallback: (id: number) => callbacks.delete(id),
          invoke: (cmd: string, args: Record<string, unknown> | undefined) => {
            if (!cmd.startsWith('plugin:event')) calls.push({ cmd, args });
            switch (cmd) {
              case 'plugin:event|listen': {
                const event = String(args?.event ?? '');
                listening.set(event, [...(listening.get(event) ?? []), Number(args?.handler ?? 0)]);
                return Promise.resolve(next++);
              }
              case 'plugin:event|unlisten':
                return Promise.resolve(null);
              case 'open_requests':
                return Promise.resolve(waiting.splice(0));
              case 'session_load':
                return Promise.resolve(session ? { tabs: session.map((path) => ({ path, page: 1, group: null })), groups: [], active: 0 } : null);
              case 'session_save':
                return Promise.resolve(null);
              case 'read_file_bytes': {
                const text = atob(held[String(args?.path ?? '')] ?? '');
                if (!text) return Promise.reject(new Error(`E_SCOPE: ${String(args?.path)} was not chosen`));
                const bytes = new Uint8Array(text.length);
                for (let i = 0; i < text.length; i += 1) bytes[i] = text.charCodeAt(i);
                return Promise.resolve(bytes.buffer);
              }
              case 'open_document_window':
                return Promise.resolve(null);
              case 'shell_menu_state':
                return Promise.resolve({ kind: 'registry', on: true, ...((kept().menu as object) ?? {}) });
              case 'shell_menu_set':
                keep({ menu: { on: args?.on === true } });
                return Promise.resolve({ kind: 'registry', on: args?.on === true });
              case 'ring_settings':
                return Promise.resolve(ring());
              case 'ring_configure':
                keep({ ring: { ...ring(), ...args } });
                return Promise.resolve(ring());
              case 'ring_reset':
                keep({ ring: {} });
                return Promise.resolve(ring());
              case 'putaway_get':
                return Promise.resolve(kept().putAway ?? { on: true, desktop: true, downloads: true, waitMinutes: 2, madeFollow: true, since: 0, rules: [] });
              case 'putaway_set':
                keep({ putAway: args?.settings });
                return Promise.resolve(args?.settings);
              case 'putaway_places':
                return Promise.resolve({ home, documents: `${home}\\Documents`, pictures: `${home}\\Pictures`, videos: `${home}\\Videos`, music: `${home}\\Music`, desktop: `${home}\\Desktop`, downloads: `${home}\\Downloads` });
              case 'system_user_name':
                return Promise.resolve('Sami');
              case 'plugin:dialog|open':
                return Promise.resolve(w.__pick ?? null);
              case 'update_check':
                return Promise.resolve(null);
              case 'plugin:app|version':
                return Promise.resolve('0.4.42');
              default:
                return Promise.reject(new Error(`not played by this stand-in: ${cmd}`));
            }
          },
        };
        // Seen as the desktop host only once the engine's worker is made, so the
        // engine is the real WebAssembly one (the desktop's own is linked into the host).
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
        w.__calls = calls;
        w.__arrive = (paths: string[]) => {
          for (const path of paths) {
            waiting.push({ path, tool: null });
            for (const handler of listening.get('warraq://open-file') ?? []) callbacks.get(handler)?.({ event: 'warraq://open-file', payload: null });
          }
        };
      },
      { held: files(), session: given.session ? given.session.map(pathOf) : null },
    );
  }
  await page.goto('/');
  await ready(page);
}

export async function ready(page: Page): Promise<void> {
  await expect(page.locator('.shell')).toBeVisible();
  await expect(page.locator('.crash-guard')).toHaveCount(0);
}

/** The host commands the app has sent since this load, by name. */
export const callsOf = (page: Page, cmd: string) =>
  page.evaluate((name) => ((window as unknown as { __calls?: { cmd: string; args: Record<string, unknown> }[] }).__calls ?? []).filter((call) => call.cmd === name), cmd);

export const kept = (page: Page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? '{}') as Record<string, unknown>, SETTINGS_KEY);

export const tabs = (page: Page) => page.getByRole('tablist', { name: /Open documents|المستندات المفتوحة/ }).getByRole('tab');

/** Opens file `n` the way the host does: through the file input in a browser, from outside on the desktop. */
export async function openDoc(page: Page, host: Host, n = 0): Promise<void> {
  const before = await tabs(page).count();
  if (host === 'desktop') await page.evaluate((path) => (window as unknown as { __arrive: (paths: string[]) => void }).__arrive([path]), pathOf(n));
  else await page.locator('input[type="file"]').first().setInputFiles(DOCS[n]!);
  await expect.poll(() => embedTiles(page), `file ${n + 1} is drawn`).toBeGreaterThan(0);
  if (before > 0) await expect.poll(() => tabs(page).count()).toBeGreaterThanOrEqual(before);
}

/* ------------------------------------------------------- the Settings window */

export async function openSettings(page: Page, section: string): Promise<void> {
  const dialog = page.locator('dialog.prefs-dialog');
  if (!(await dialog.evaluate((element) => (element as HTMLDialogElement).open))) await page.keyboard.press('Control+,');
  await expect(dialog).toHaveJSProperty('open', true);
  const item = page.locator(`.prefs-nav-item:has(.prefs-nav-icon-${section})`);
  await item.click();
  await expect(page.locator(`.prefs-nav-item.is-current .prefs-nav-icon-${section}`)).toBeVisible();
}

export async function closeSettings(page: Page): Promise<void> {
  const dialog = page.locator('dialog.prefs-dialog');
  if (await dialog.evaluate((element) => (element as HTMLDialogElement).open)) await page.keyboard.press('Escape');
  await expect(dialog).toHaveJSProperty('open', false);
}

/** The row of the Settings page with exactly this label. */
export const row = (page: Page, label: string): Locator =>
  page.locator('.prefs-page .prefs-row').filter({ has: page.locator('.prefs-row-label').getByText(label, { exact: true }) });

export interface Control {
  choose: (page: Page) => Promise<void>;
  shown: (page: Page) => Promise<void>;
}

/** One of a row's buttons side by side. */
export const choice = (label: string, option: string): Control => ({
  choose: (page) => row(page, label).getByRole('radio', { name: option, exact: true }).click(),
  shown: (page) => expect(row(page, label).getByRole('radio', { name: option, exact: true })).toHaveAttribute('aria-checked', 'true'),
});

/** One of a row's list. */
export const pick = (label: string, value: string): Control => ({
  choose: async (page) => {
    await row(page, label).locator('select').selectOption(value);
  },
  shown: (page) => expect(row(page, label).locator('select')).toHaveValue(value),
});

export const toggle = (label: string, on: boolean): Control => ({
  choose: (page) => row(page, label).locator('input.switch').setChecked(on),
  shown: (page) => expect(row(page, label).locator('input.switch')).toBeChecked({ checked: on }),
});

export const typed = (label: string, value: string): Control => ({
  choose: (page) => row(page, label).locator('input.prefs-text').fill(value),
  shown: (page) => expect(row(page, label).locator('input.prefs-text')).toHaveValue(value),
});

/* -------------------------------------------- the pictures that arrange things */

export type Rows = Record<string, string[]>;

export const rowsOf = (board: Locator): Promise<Rows> =>
  board.evaluate((root) => {
    const rows: Record<string, string[]> = {};
    for (const zone of root.querySelectorAll<HTMLElement>('[data-board-zone]')) rows[zone.dataset.boardZone!] = [...zone.querySelectorAll<HTMLElement>('[data-board-item]')].map((tile) => tile.dataset.boardItem!);
    return rows;
  });

/**
 * Lays a picture out as `wanted`, row by row, the way a person does without
 * a mouse: Delete takes a tile off, a tap picks one up and a tap on a row
 * puts it at the row's end, the arrows move it along. A row is never left
 * empty on the way (the ring keeps at least one).
 */
export async function arrange(board: Locator, wanted: Rows): Promise<void> {
  const tile = (id: string) => board.locator(`[data-board-item="${id}"]`);
  const zone = (id: string) => board.locator(`[data-board-zone="${id}"]`);
  const off = async (id: string, from: string) => {
    await tile(id).focus();
    await tile(id).press('Delete');
    await expect.poll(async () => (await rowsOf(board))[from], `${id} is taken off ${from}`).not.toContain(id);
  };
  const everywhere = Object.values(wanted).flat();
  for (const [name, order] of Object.entries(wanted)) {
    // What is in this row and belongs in none of them goes first, to leave room (one stays while the row would be empty).
    let now = (await rowsOf(board))[name] ?? [];
    for (const id of now.filter((one) => !everywhere.includes(one))) {
      const left = (await rowsOf(board))[name] ?? [];
      if (left.length > 1) await off(id, name);
    }
    for (const id of order) {
      now = (await rowsOf(board))[name] ?? [];
      if (now.includes(id)) continue;
      await tile(id).scrollIntoViewIfNeeded();
      await tile(id).click();
      await zone(name).dispatchEvent('click');
      await expect.poll(async () => (await rowsOf(board))[name], `${id} is put in ${name}`).toContain(id);
    }
    for (const id of ((await rowsOf(board))[name] ?? []).filter((one) => !order.includes(one))) await off(id, name);
    for (const [at, id] of order.entries()) {
      for (let moves = 0; moves < 40; moves += 1) {
        const where = ((await rowsOf(board))[name] ?? []).indexOf(id);
        if (where === at) break;
        await tile(id).focus();
        await tile(id).press(where > at ? 'ArrowUp' : 'ArrowDown');
        await expect.poll(async () => ((await rowsOf(board))[name] ?? []).indexOf(id)).not.toBe(where);
      }
    }
    await expect.poll(async () => (await rowsOf(board))[name], `${name} is laid out`).toEqual(order);
  }
}

/* ----------------------------------------------- what the document view shows */

interface EmbedRegistry {
  getPlugin(id: string): { provides?: () => EmbedPlugin } | null;
}
interface EmbedPlugin {
  getActiveDocumentId(): string;
  forDocument(id: string): { getState(): Record<string, unknown>; getSpreadMode?: () => string };
}
type EmbedElement = { registry: Promise<EmbedRegistry>; shadowRoot: ShadowRoot };

export interface View {
  /** EmbedPDF's own word for the spread: none, odd (two pages) or even (book). */
  spread: string;
  /** The zoom as asked for (a number, or fit-width, fit-page) and as it is. */
  asked: unknown;
  scale: number;
  /** Where the pages on screen stand, left edge and top, in the order they are in the file's view. */
  pages: { left: number; top: number; width: number }[];
  /** How many page thumbnails the Pages panel shows. */
  thumbnails: number;
  /** The filter over the page pictures (night reading). */
  filter: string;
  /** Whether a spread's row of two pages runs right to left. */
  spreadReversed: boolean;
}

export const view = (page: Page): Promise<View> =>
  page.evaluate(async () => {
    const element = document.querySelector('embedpdf-container') as unknown as EmbedElement;
    const registry = await element.registry;
    const id = registry.getPlugin('document-manager')?.provides?.().getActiveDocumentId() ?? '';
    const zoom = registry.getPlugin('zoom')?.provides?.().forDocument(id).getState() ?? {};
    const root = element.shadowRoot;
    const pictures = [...root.querySelectorAll('img')];
    const large = pictures.filter((img) => img.getBoundingClientRect().width > 150);
    const seen = new Set<string>();
    const pages: { left: number; top: number; width: number }[] = [];
    for (const img of large) {
      const box = img.getBoundingClientRect();
      const key = `${Math.round(box.left / 20)}:${Math.round(box.top / 400)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      pages.push({ left: Math.round(box.left), top: Math.round(box.top), width: Math.round(box.width) });
    }
    const first = large[0];
    // The row that holds two pages side by side, if there is one.
    let spreadReversed = false;
    for (const img of large) {
      for (let up: Element | null = img.parentElement; up; up = up.parentElement) {
        const style = getComputedStyle(up);
        const holds = [...up.children].filter((child) => child.querySelector('img') || child.tagName === 'IMG').length;
        if (style.display === 'flex' && style.flexDirection.startsWith('row') && holds >= 2) {
          if (style.flexDirection === 'row-reverse') spreadReversed = true;
          break;
        }
      }
    }
    return {
      spread: registry.getPlugin('spread')?.provides?.().forDocument(id).getSpreadMode?.() ?? '',
      asked: zoom.zoomLevel,
      scale: Number(zoom.currentZoomLevel ?? 0),
      pages,
      thumbnails: pictures.filter((img) => {
        const width = img.getBoundingClientRect().width;
        return width > 20 && width <= 150;
      }).length,
      filter: first ? getComputedStyle(first).filter : '',
      spreadReversed,
    };
  });

/** A value of <html>'s data attributes ("iconSize"), or null when it is not set. */
export const onHtml = (page: Page, name: string) => page.evaluate((key) => document.documentElement.dataset[key] ?? null, name);

/** A computed style of the first element matching `selector`. */
export const styleOf = (page: Page, selector: string, property: string) =>
  page.evaluate(([sel, prop]) => {
    const element = document.querySelector(sel!);
    return element ? getComputedStyle(element).getPropertyValue(prop!).trim() : `no ${sel}`;
  }, [selector, property] as const);

/** How many copies a store of the app's holds (versions, recovery); 0 while the app has not made it. */
export const copiesIn = (page: Page, store: 'zood-versions' | 'zood-recovery') =>
  page.evaluate(
    async (name) =>
      !(await indexedDB.databases()).some((db) => db.name === name)
        ? 0
        : new Promise<number>((resolve) => {
            const open = indexedDB.open(name);
            open.onerror = () => resolve(0);
            open.onsuccess = () => {
              const db = open.result;
              if (!db.objectStoreNames.contains('entries')) return resolve(0);
              const count = db.transaction('entries').objectStore('entries').count();
              count.onsuccess = () => resolve(count.result);
              count.onerror = () => resolve(0);
            };
          }),
    store,
  );

/** Everything the app keeps in the browser, as it stands: every storage key and how many entries each database holds. */
export const everythingKept = (page: Page) =>
  page.evaluate(async () => {
    const storage: Record<string, string> = {};
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i)!;
      storage[key] = localStorage.getItem(key) ?? '';
    }
    const databases: Record<string, number> = {};
    for (const info of await indexedDB.databases()) {
      if (!info.name) continue;
      databases[info.name] = await new Promise<number>((resolve) => {
        const open = indexedDB.open(info.name!);
        open.onerror = () => resolve(-1);
        open.onsuccess = () => {
          const db = open.result;
          const names = [...db.objectStoreNames];
          if (names.length === 0) return resolve(0);
          let total = 0;
          let left = names.length;
          for (const name of names) {
            const count = db.transaction(name).objectStore(name).count();
            count.onsuccess = () => {
              total += count.result;
              if ((left -= 1) === 0) resolve(total);
            };
            count.onerror = () => resolve(-1);
          }
        };
      });
    }
    return { storage, databases };
  });

/**
 * The app is still usable: a file opens and draws, the tools panel can be
 * reached however it starts, and a tool opens in it.
 */
export async function usable(page: Page, host: Host): Promise<void> {
  if ((await tabs(page).count()) === 0 && !(await page.locator('.toolbar').isVisible())) await openDoc(page, host, 0);
  await expect.poll(() => embedTiles(page), 'a document is drawn').toBeGreaterThan(0);
  const pane = page.locator('.pane-end.inspector');
  if (!(await pane.isVisible())) await page.getByRole('toolbar').getByRole('button', { name: /^(Tools panel|لوحة الأدوات)$/ }).click();
  await expect(pane, 'the tools panel can be reached').toBeVisible();
  const back = page.getByRole('button', { name: /^(Back to all tools|العودة إلى كل الأدوات)$/ });
  if (await back.isVisible()) await back.click();
  await pane.locator('.tool-card').filter({ hasText: /Organize|تنظيم/ }).first().click();
  await expect(pane.getByRole('button', { name: /^(Select all|تحديد الكل)$/ }), 'a tool opens').toBeVisible();
}
