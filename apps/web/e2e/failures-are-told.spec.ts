import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { chooseTool, corpus, documentStatus, openPdf, runsOn, test } from './helpers';

/**
 * No silent failures (the sweep of 2026-12-21, and the owner's "it does
 * nothing" and "it forgot"). When something the person did, or something
 * the app keeps for them, could not be done, the window says so in words,
 * and nothing stored is written over.
 *
 * The desktop host is played by a stand-in put in before the app boots
 * (as in `open-from-outside.spec.ts`), with commands that can be made to
 * fail: reading My details, saving the session, writing a file.
 */

const THREE_PAGES = corpus('generated/chrome-notonaskh-justified-3pages.pdf');
const A = 'C:\\Users\\me\\Documents\\contract.pdf';
const B = 'C:\\Users\\me\\Documents\\report.pdf';

const base64 = (file: string) => readFileSync(file).toString('base64');

/** My details as the credential store holds them: made up. */
const STORED = JSON.stringify({
  v: 2,
  profiles: [
    {
      id: 'p1',
      name: 'Me',
      details: { nameEn: 'Sample Person', email: 'sample.person@example.sa', nationality: 'سعودي' },
      addresses: [],
      banks: [],
      custom: [],
    },
  ],
  memory: [{ id: 'm1', text: 'My office is on the third floor', source: 'typed', at: 1 }],
  memoryOn: true,
  memoryToCloud: false,
});

interface Given {
  files?: Record<string, string>;
  waiting?: { path: string; tool: null }[];
  /** What `profile` holds in the credential store. */
  profile?: string | null;
  /** Commands that refuse, with what they say. */
  failing?: Record<string, string>;
  /** Seen as the desktop from the first moment (no document is opened in such a test). */
  fromStart?: boolean;
}

interface Stand {
  failing: Record<string, string>;
  profile: string | null;
  /** Where the save panel says to write; null: closed without choosing. */
  savePath: string | null;
  calls: { cmd: string; args: unknown }[];
  arrive(paths: string[]): void;
}

async function desktopApp(page: Page, given: Given) {
  // The Windows app, with its menus in the page: the Mac app's are the system's own.
  await runsOn(page, 'Win32');
  await page.addInitScript((start) => {
    // The desktop app opens its welcome tour on a first run: these are not first runs.
    localStorage.setItem('warraq.tour', JSON.stringify({ seen: true, version: 100000 }));
    const callbacks = new Map<number, (payload: unknown) => void>();
    const listening = new Map<string, number>();
    let next = 1;
    const waiting = [...(start.waiting ?? [])];
    const files = start.files ?? {};
    const stand: Stand = {
      failing: { ...(start.failing ?? {}) },
      profile: start.profile ?? null,
      savePath: 'C:\\Users\\me\\Documents\\page-1.png',
      calls: [],
      arrive: (paths) => {
        for (const path of paths) {
          waiting.push({ path, tool: null });
          callbacks.get(listening.get('warraq://open-file') ?? 0)?.({ event: 'warraq://open-file', payload: null });
        }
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
      invoke: (cmd: string, args: { path?: string; event?: string; handler?: number; json?: string }) => {
        if (!cmd.startsWith('plugin:event')) stand.calls.push({ cmd, args: args instanceof Uint8Array ? null : args });
        if (cmd in stand.failing) return Promise.reject(new Error(stand.failing[cmd]));
        switch (cmd) {
          case 'open_requests':
            return Promise.resolve(waiting.splice(0));
          case 'session_load':
          case 'session_save':
          case 'unsaved_report':
          case 'open_report':
          case 'close_words':
          case 'recent_remember':
          case 'recent_forget':
          case 'save_file':
          case 'profile_delete':
            return Promise.resolve(null);
          case 'profile_get':
            return Promise.resolve(stand.profile);
          case 'profile_set':
            stand.profile = args.json ?? null;
            return Promise.resolve(null);
          case 'plugin:dialog|save':
            return Promise.resolve(stand.savePath);
          case 'read_file_bytes': {
            const held = files[args.path ?? ''];
            if (held === undefined) return Promise.reject(new Error(`E_SCOPE: ${args.path} was not chosen`));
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
    let shown = start.fromStart === true;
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
  }, given);
  await page.goto('/');
  await expect(page.locator('.shell')).toBeVisible();
}

const stand = <T>(page: Page, read: (stand: Stand) => T) => page.evaluate(`(${read.toString()})(window.__stand)`) as Promise<T>;
const callsOf = (page: Page, cmd: string) => page.evaluate((name) => (window as unknown as { __stand: Stand }).__stand.calls.filter((call) => call.cmd === name), cmd);
const failNow = (page: Page, cmd: string, message: string | null) =>
  page.evaluate(
    ([name, text]) => {
      const failing = (window as unknown as { __stand: Stand }).__stand.failing;
      if (text === null) delete failing[name as string];
      else failing[name as string] = text;
    },
    [cmd, message] as const,
  );

const notice = (page: Page, kind: string) => page.locator(`.banner-error[data-failure="${kind}"]`);

async function myDetails(page: Page) {
  await page.getByRole('menubar').getByRole('menuitem', { name: 'ZOOD PDF' }).click();
  await page.getByRole('menuitem', { name: /^Settings…/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Settings' });
  await sheet.getByRole('navigation').getByRole('button', { name: 'My details', exact: true }).click();
  return sheet;
}

test('My details that cannot be read are said, are never shown as empty, and are not written over', async ({ page, stayLocal: _ }) => {
  // The owner: "after three months it does not know who I am". A read the
  // credential store refused was shown as empty details, and the next save
  // replaced the stored ones (D2).
  await desktopApp(page, { profile: STORED, failing: { profile_get: 'E_KEYCHAIN: the credential store is locked' }, files: { [A]: base64(THREE_PAGES) }, waiting: [{ path: A, tool: null }] });
  await expect(page.getByRole('tablist', { name: 'Open documents' }).getByRole('tab')).toHaveCount(1);

  const sheet = await myDetails(page);
  // Said in the page itself, with a way to try again; no empty form, no Save.
  await expect(sheet.locator('[data-wallet="unreadable"]')).toContainText('could not be read just now');
  await expect(sheet.locator('[data-wallet="unreadable"]')).toContainText('nothing was changed');
  await expect(sheet.getByLabel('E-mail')).toHaveCount(0);
  await expect(notice(page, 'detailsRead')).toContainText('Your saved details (My details) could not be read just now');
  // Nothing was written, and what is stored is as it was.
  expect(await callsOf(page, 'profile_set')).toEqual([]);
  expect(await stand(page, (s) => s.profile)).toBe(STORED);

  // The credential store answers again: Try again brings the stored details back.
  await failNow(page, 'profile_get', null);
  // By the keyboard: the button leaves the page the moment the details are
  // read, and another part of the window asking for them (Fill & sign, the
  // chat) may have read them first, which is as good.
  await sheet
    .locator('[data-wallet="unreadable"]')
    .getByRole('button', { name: 'Try again' })
    .press('Enter', { timeout: 5000 })
    .catch((gone: unknown) => console.log(`Try again was already gone: ${String(gone).slice(0, 60)}`));
  await expect(sheet.getByLabel('E-mail')).toHaveValue('sample.person@example.sa');
  await expect(notice(page, 'detailsRead')).toHaveCount(0);

  // A change saved now is saved on top of them, not instead of them.
  await sheet.getByLabel('E-mail').fill('new.address@example.sa');
  await sheet.getByRole('button', { name: 'Save my details' }).click();
  await expect.poll(async () => (await callsOf(page, 'profile_set')).length).toBe(1);
  const kept = JSON.parse((await stand(page, (s) => s.profile)) ?? '{}') as { profiles: { details: Record<string, string> }[]; memory: { text: string }[] };
  expect(kept.profiles[0]?.details.email).toBe('new.address@example.sa');
  expect(kept.profiles[0]?.details.nameEn).toBe('Sample Person');
  expect(kept.profiles[0]?.details.nationality).toBe('سعودي');
  expect(kept.memory.map((fact) => fact.text)).toEqual(['My office is on the third floor']);
});

test('the same in Arabic: the words are there, right to left', async ({ page, stayLocal: _ }) => {
  await page.addInitScript(() => localStorage.setItem('warraq.preferences', JSON.stringify({ lang: 'ar' })));
  await desktopApp(page, { profile: STORED, failing: { profile_get: 'E_KEYCHAIN: locked' }, files: { [A]: base64(THREE_PAGES) }, waiting: [{ path: A, tool: null }] });
  await expect(page.getByRole('tablist').getByRole('tab').first()).toBeVisible();
  await page.getByRole('menubar').getByRole('menuitem').first().click();
  await page.getByRole('menuitem', { name: /^الإعدادات/ }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('navigation').getByRole('button', { name: 'بياناتي', exact: true }).click();
  await expect(sheet.locator('[data-wallet="unreadable"]')).toContainText('تعذّرت قراءة بياناتك المحفوظة');
  await expect(notice(page, 'detailsRead')).toContainText('هي ما زالت محفوظة ولم يتغيّر فيها شيء');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  expect(await callsOf(page, 'profile_set')).toEqual([]);
});

test('tabs that could not be remembered are said, and the notice goes once they are', async ({ page, stayLocal: _ }) => {
  // "Closing the app with tabs open: the tabs are not there next time; no notice at either end."
  await desktopApp(page, {
    files: { [A]: base64(THREE_PAGES), [B]: base64(THREE_PAGES) },
    waiting: [{ path: A, tool: null }],
    failing: { session_save: 'E_IO: session.json: There is not enough space on the disk. (os error 112)' },
  });
  await expect(page.getByRole('tablist', { name: 'Open documents' }).getByRole('tab')).toHaveCount(1);
  await expect(notice(page, 'sessionSave')).toContainText('Your open tabs could not be remembered');
  // Tried more than once before saying so.
  expect((await callsOf(page, 'session_save')).length).toBeGreaterThanOrEqual(3);
  // No code and no path in what the person reads.
  await expect(notice(page, 'sessionSave')).not.toContainText('E_IO');
  await expect(notice(page, 'sessionSave')).not.toContainText('session.json');

  // The disk has room again: the next change is kept, and the notice is taken back.
  await failNow(page, 'session_save', null);
  await stand(page, (s) => s.arrive(['C:\\Users\\me\\Documents\\report.pdf']));
  await expect(page.getByRole('tablist', { name: 'Open documents' }).getByRole('tab')).toHaveCount(2);
  await expect(notice(page, 'sessionSave')).toHaveCount(0);
});

test('a file the native save could not write is said, not "nothing happens"', async ({ page, stayLocal: _ }) => {
  // A download the viewer component makes (a signature picture, an attachment)
  // goes through the native save panel on the desktop.
  await desktopApp(page, { fromStart: true, failing: { save_file: 'E_IO: Access is denied. (os error 5)' } });
  await page.evaluate(() => {
    const link = document.createElement('a');
    link.download = 'page-1.png';
    link.href = 'data:image/png;base64,iVBORw0KGgo=';
    document.body.append(link);
    link.click();
  });
  await expect(notice(page, 'fileSave')).toContainText('The file was not saved');
  expect((await callsOf(page, 'save_file')).length).toBe(1);

  // The same download once the folder allows it: written, and the notice goes.
  await failNow(page, 'save_file', null);
  await page.evaluate(() => (document.querySelector('a[download]') as HTMLAnchorElement).click());
  await expect(notice(page, 'fileSave')).toHaveCount(0);
  expect((await callsOf(page, 'save_file')).length).toBe(2);

  // A panel closed without choosing is not a failure: nothing is written, nothing is said.
  await stand(page, (s) => {
    s.savePath = null;
  });
  await page.evaluate(() => (document.querySelector('a[download]') as HTMLAnchorElement).click());
  await expect.poll(async () => (await callsOf(page, 'plugin:dialog|save')).length).toBe(3);
  await expect(notice(page, 'fileSave')).toHaveCount(0);
  expect((await callsOf(page, 'save_file')).length).toBe(2);
});

test('autosave that cannot keep its copy says so, and says to save by hand', async ({ page, stayLocal: _ }) => {
  // "No recovery copy is kept (storage full or blocked) and nothing says autosave is not working."
  await page.addInitScript(() => {
    const w = window as unknown as { __recoveryFull: boolean };
    w.__recoveryFull = true;
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
      if (w.__recoveryFull && this.transaction.db.name === 'zood-recovery') throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
      return put.apply(this, args);
    };
  });
  // Autosave runs every minute: the clock is moved on rather than waited for.
  await page.clock.install();
  await page.goto('/');
  await openPdf(page, THREE_PAGES);
  await chooseTool(page, 'Organize');
  const pane = page.locator('.pane-end');
  await pane.getByRole('button', { name: 'Select all', exact: true }).click();
  await pane.getByRole('button', { name: 'Rotate clockwise', exact: true }).click();
  await pane.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(documentStatus(page)).toContainText('Edited');

  await page.clock.fastForward(65_000);
  await expect(notice(page, 'autosave')).toContainText('The automatic safety copy could not be kept');
  await expect(notice(page, 'autosave')).toContainText('Save your work now');
  // The work itself is untouched.
  await expect(documentStatus(page)).toContainText('Edited');

  // Dismissed, it does not come back every minute while storage is still full.
  await notice(page, 'autosave').getByRole('button', { name: 'Dismiss' }).click();
  await page.clock.fastForward(65_000);
  await expect(notice(page, 'autosave')).toHaveCount(0);

  // Storage has room again: a copy is kept, and a later failure would be said anew.
  await page.evaluate(() => {
    (window as unknown as { __recoveryFull: boolean }).__recoveryFull = false;
  });
  await page.clock.fastForward(65_000);
  const kept = () =>
    page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          const open = indexedDB.open('zood-recovery');
          open.onerror = () => resolve(0);
          open.onsuccess = () => {
            const db = open.result;
            if (!db.objectStoreNames.contains('entries')) return resolve(0);
            const count = db.transaction('entries').objectStore('entries').count();
            count.onsuccess = () => resolve(count.result);
            count.onerror = () => resolve(0);
          };
        }),
    );
  await expect.poll(kept).toBe(1);
});
