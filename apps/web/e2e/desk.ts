import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { chooseTool, documentStatus } from './helpers';
import { bigPdf } from './bigFile';

/**
 * What the opening and saving specs share: made-up files of so many pages,
 * a page deleted the way a person does it, the app's own stores read back,
 * and the desktop host played by a stand-in whose files can be changed,
 * refused and written while the app runs.
 */

/** A made-up file of `pages` sheets, each headed "Sheet N" (or `word`, five letters, of the same length to the byte). */
export const sheets = (pages: number, word = 'Sheet'): Buffer => {
  if (word.length !== 5) throw new Error('five letters, so the size stays the same');
  return Buffer.from(bigPdf(pages).toString('latin1').replaceAll('Sheet', word), 'latin1');
};

export const tabsOf = (page: Page) => page.getByRole('tablist', { name: 'Open documents' }).getByRole('tab');
export const inFront = (page: Page) => page.getByRole('tablist', { name: 'Open documents' }).getByRole('tab', { selected: true });
export const saveButton = (page: Page) => page.getByRole('toolbar').getByRole('button', { name: 'Save', exact: true });

/** File > Open, in a browser. */
export async function give(page: Page, name: string, buffer: Buffer): Promise<void> {
  await page.locator('input[type="file"].sr-only').first().setInputFiles({ name, mimeType: 'application/pdf', buffer });
}

/** The file is on screen, with this many pages, and settled. */
export async function shows(page: Page, pages: number): Promise<void> {
  await expect(documentStatus(page)).toContainText(`of ${pages}`);
}

/** Page `n` deleted in Organize pages, which leaves `left`. */
export async function deletePage(page: Page, n: number, left: number): Promise<void> {
  await chooseTool(page, 'Organize pages');
  const grid = page.getByRole('listbox', { name: 'Pages' });
  await grid.getByRole('option', { name: `Page ${n}`, exact: true }).click();
  const pane = page.locator('.pane-end');
  await pane.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(grid.getByRole('option')).toHaveCount(left);
  await pane.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(documentStatus(page)).toContainText('Edited');
  await shows(page, left);
}

export interface Kept {
  key: string;
  name: string;
  bytes: Buffer;
}

/** What one of the app's stores (`zood-recovery`, `zood-versions`) holds. */
export async function kept(page: Page, store: string): Promise<Kept[]> {
  const found = await page.evaluate(async (name) => {
    // Only once the app has made it: an empty one made here would lack its store.
    if (!(await indexedDB.databases()).some((one) => one.name === name)) return [];
    return new Promise<{ key: string; name: string; text: string }[]>((resolve) => {
      const opening = indexedDB.open(name);
      opening.onerror = () => resolve([]);
      opening.onsuccess = () => {
        const db = opening.result;
        if (!db.objectStoreNames.contains('entries')) return resolve([]);
        const all = db.transaction('entries').objectStore('entries').getAll();
        all.onerror = () => resolve([]);
        all.onsuccess = () => {
          const read = (bytes: ArrayBuffer) => {
            let text = '';
            const view = new Uint8Array(bytes);
            for (let at = 0; at < view.length; at += 8192) text += String.fromCharCode(...view.subarray(at, at + 8192));
            return text;
          };
          resolve((all.result as { key: string; value: { name: string; bytes: ArrayBuffer } }[]).map((one) => ({ key: one.key, name: one.value.name, text: read(one.value.bytes) })));
          db.close();
        };
      };
    });
  }, store);
  return found.map(({ key, name, text }) => ({ key, name, bytes: Buffer.from(text, 'latin1') }));
}

export interface DeskFiles {
  /** What each path holds, as base64; a string starting with `E_` is the host's refusal to read it. */
  files: Record<string, string>;
  /** Files named on the command line of this launch. */
  waiting?: string[];
  session?: { tabs: { path: string; page: number; group: null }[]; groups: []; active: number | null };
  settings?: object;
  /** What the save panel answers: a path, or `=` for the one it suggested. */
  savePath?: string;
}

/** What the stand-in shows of itself, as `onDesk` reads it. */
export interface Desk {
  files: Record<string, string>;
  savePath: string | null;
  /** The save panel stays open: it answers nothing until `answerPanels`. */
  holdPanel?: boolean;
  /** Every panel still open is answered with `savePath`, and the next ones answer at once again. */
  answerPanels: () => void;
  calls: { cmd: string; args: Record<string, unknown> }[];
  arrive: (paths: string[]) => void;
  /** An event of the host, to everything that listens for it. */
  emit: (event: string, payload: unknown) => void;
}

/**
 * The desktop host, played: saves land in `files`, and a path can be changed or refused while the app runs.
 * A command it does not know is asked of `window.__plays`, which a spec may set before this (`addInitScript`).
 */
export async function desktop(page: Page, given: DeskFiles): Promise<void> {
  await page.addInitScript((start) => {
    // The welcome tour and the question about fonts, both the desktop's own, are over.
    localStorage.setItem('warraq.tour', JSON.stringify({ seen: true, version: 100000 }));
    localStorage.setItem('warraq.fontLibrary', JSON.stringify({ allowed: false }));
    if (start.settings) localStorage.setItem('zood.settings', JSON.stringify(start.settings));
    const callbacks = new Map<number, (payload: unknown) => void>();
    const listening = new Map<string, number[]>();
    const emit = (event: string, payload: unknown) => {
      for (const id of listening.get(event) ?? []) callbacks.get(id)?.({ event, payload });
    };
    let next = 1;
    const files: Record<string, string> = { ...start.files };
    const waiting = (start.waiting ?? []).map((path) => ({ path, tool: null }));
    const panels: (() => void)[] = [];
    const chosen = (suggested?: string) => (desk.savePath === '=' ? suggested : desk.savePath);
    const desk = {
      files,
      savePath: start.savePath ?? null,
      holdPanel: false,
      answerPanels: () => {
        desk.holdPanel = false;
        for (const answer of panels.splice(0)) answer();
      },
      calls: [] as { cmd: string; args: unknown }[],
      arrive: (paths: string[]) => {
        for (const path of paths) {
          waiting.push({ path, tool: null });
          emit('warraq://open-file', null);
        }
      },
      emit,
    };
    const quiet = ['session_save', 'unsaved_report', 'open_report', 'close_words', 'recent_remember', 'recent_forget', 'profile_get', 'plugin:event|unlisten'];
    const stub = {
      metadata: { currentWindow: { label: 'main' } },
      transformCallback: (callback: (payload: unknown) => void) => {
        const id = next++;
        callbacks.set(id, callback);
        return id;
      },
      unregisterCallback: (id: number) => callbacks.delete(id),
      invoke: (cmd: string, args: unknown, options?: { headers?: Record<string, string> }) => {
        const path = decodeURIComponent(options?.headers?.['x-warraq-path'] ?? '');
        desk.calls.push({ cmd, args: args instanceof Uint8Array ? { path } : args });
        const given = args as { path?: string; event?: string; handler?: number; options?: { defaultPath?: string } };
        if (quiet.includes(cmd)) return Promise.resolve(null);
        switch (cmd) {
          case 'open_requests':
            return Promise.resolve(waiting.splice(0));
          case 'session_load':
            return Promise.resolve(start.session ?? null);
          case 'plugin:dialog|save':
            if (desk.holdPanel) return new Promise((resolve) => panels.push(() => resolve(chosen(given.options?.defaultPath))));
            return Promise.resolve(chosen(given.options?.defaultPath));
          case 'save_file': {
            let text = '';
            const bytes = args as Uint8Array;
            for (let at = 0; at < bytes.length; at += 8192) text += String.fromCharCode(...bytes.subarray(at, at + 8192));
            files[path] = btoa(text);
            return Promise.resolve(null);
          }
          case 'read_file_bytes': {
            const held = files[given.path ?? ''];
            if (held === undefined) return Promise.reject(new Error(`E_IO: ${given.path}: The system cannot find the file specified. (os error 2)`));
            if (held.startsWith('E_')) return Promise.reject(new Error(held));
            const text = atob(held);
            const bytes = new Uint8Array(text.length);
            for (let at = 0; at < text.length; at += 1) bytes[at] = text.charCodeAt(at);
            return Promise.resolve(bytes.buffer);
          }
          case 'plugin:event|listen':
            listening.set(given.event ?? '', [...(listening.get(given.event ?? '') ?? []), given.handler ?? 0]);
            return Promise.resolve(next++);
          default: {
            const played = (window as unknown as { __plays?: Record<string, (args: unknown) => unknown> }).__plays?.[cmd];
            return played ? Promise.resolve(played(args)) : Promise.reject(new Error(`not played by this stand-in: ${cmd}`));
          }
        }
      },
    };
    // Seen as the desktop host only once the engine's worker is made, so the
    // engine is the WebAssembly one (the desktop's own is linked into the host).
    let shown = false;
    window.Worker = new Proxy(window.Worker, {
      construct(target, parameters) {
        const made = Reflect.construct(target, parameters) as Worker;
        shown = true;
        return made;
      },
    });
    Object.defineProperty(window, '__TAURI_INTERNALS__', { get: () => (shown ? stub : undefined), configurable: true });
    (window as unknown as { __desk: unknown }).__desk = desk;
  }, given);
  await page.goto('/');
  await expect(page.locator('.shell')).toBeVisible();
}

/** Asks (or tells) the stand-in something, in the page. */
export function onDesk<T, A = null>(page: Page, ask: (desk: Desk, given: A) => T, given: A = null as A): Promise<T> {
  return page.evaluate(`(${ask.toString()})(window.__desk, ${JSON.stringify(given)})`) as Promise<T>;
}

export const base64 = (bytes: Buffer): string => bytes.toString('base64');
