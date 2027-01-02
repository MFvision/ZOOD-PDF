import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { strToU8, zipSync } from 'fflate';
import { INVOICE, test } from './helpers';

/**
 * Quick View (packages/ui/src/peek/PeekApp.tsx): Space on a file in File
 * Explorer shows it. The real window's page (`?peek=1`) with the real core,
 * against a stand-in for the desktop host that says which file is selected
 * exactly as `src-tauri/src/quick_view/` does, and hands over the file's
 * bytes when asked. What the keys do in File Explorer is the host's part and
 * runs only on Windows; this proves what the window then shows, for each
 * kind of file, in both languages.
 */

test.use({ viewport: { width: 900, height: 760 } });

const fixture = (path: string) => fileURLToPath(new URL(`../../../tests/${path}`, import.meta.url));

interface View {
  name: string;
  path: string;
  size: number;
  modified: number | null;
  folder: boolean;
  items: number | null;
  onlineOnly: boolean;
  selected: number;
}

/** A tiny PNG: 2 by 1 pixels. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEklEQVR4nGP8z8Dwn4GBgYEJRAAAFAYCAbeYdFoAAAAASUVORK5CYII=', 'base64');

const FILES: Record<string, Buffer> = {
  'C:\\Docs\\فاتورة.pdf': readFileSync(INVOICE),
  'C:\\Docs\\خطاب.docx': readFileSync(fixture('fixtures/create/report-ar.docx')),
  'C:\\Docs\\budget.xlsx': readFileSync(fixture('fixtures/create/budget-ar.xlsx')),
  'C:\\Docs\\شعار.png': PNG,
  'C:\\Docs\\ملاحظات.txt': Buffer.from('اجتماع الأحد الساعة ٩\nRoom 4, second floor', 'utf8'),
  'C:\\Docs\\files.zip': Buffer.from(zipSync({ 'عقود/': new Uint8Array(), 'عقود/عقد ١.pdf': strToU8('one'), 'readme.txt': strToU8('hello there') })),
  'C:\\Docs\\setup.exe': Buffer.from([0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0, 4, 0, 0, 0, 0xff, 0xff]),
  'C:\\Docs\\تقرير.doc': readFileSync(fixture('fixtures/legacy/report-ar.doc')),
  'C:\\Docs\\budget.xls': readFileSync(fixture('fixtures/legacy/budget-ar.xls')),
  'C:\\Docs\\عرض.ppt': readFileSync(fixture('fixtures/legacy/slides-ar.ppt')),
  // An iPhone photo no browser here can draw: only its first bytes matter.
  'C:\\Docs\\IMG_0042.HEIC': Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic', 'latin1'), Buffer.alloc(64)]),
  'C:\\Docs\\cloud.pdf': readFileSync(INVOICE),
};

const view = (path: string, more: Partial<View> = {}): View => ({
  name: path.slice(path.lastIndexOf('\\') + 1),
  path,
  size: FILES[path]?.length ?? 0,
  modified: 1_766_750_000,
  folder: false,
  items: null,
  onlineOnly: false,
  selected: 1,
  ...more,
});

interface Call {
  cmd: string;
  args: Record<string, unknown> | undefined;
}

/** The window's page, with `first` as the file Space was pressed on. */
async function openWindow(page: Page, lang: 'ar' | 'en', first: View | null) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const files = Object.fromEntries(Object.entries(FILES).map(([path, bytes]) => [path, bytes.toString('base64')]));
  await page.addInitScript(
    ({ language, files, first }) => {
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
        metadata: { currentWindow: { label: 'peek' } },
        transformCallback(callback: (event: unknown) => void) {
          const id = next++;
          callbacks.set(id, callback);
          return id;
        },
        unregisterCallback(id: number) {
          callbacks.delete(id);
        },
        invoke(cmd: string, args: { event: string; handler: number; path: string } | undefined) {
          calls.push({ cmd, args });
          if (cmd === 'plugin:event|listen' && args) {
            listeners.push({ event: args.event, handler: args.handler });
            return Promise.resolve(listeners.length);
          }
          // Windows has a picture of the photo (a 2 by 2 BMP), and of nothing else here.
          if (cmd === 'peek_picture' && args) {
            if (!args.path.endsWith('.HEIC')) return Promise.resolve(new ArrayBuffer(0));
            const text = atob('Qk1GAAAAAAAAADYAAAAoAAAAAgAAAAIAAAABABgAAAAAABAAAAATCwAAEwsAAAAAAAAAAAAA/wAA////AAAAAP8A/wAAAA==');
            return Promise.resolve(Uint8Array.from(text, (letter) => letter.charCodeAt(0)).buffer);
          }
          if (cmd === 'peek_current') return Promise.resolve(first);
          if (cmd === 'read_file_bytes' && args) {
            const found = (files as Record<string, string>)[args.path];
            if (!found) return Promise.reject(new Error('E_IO: gone'));
            const text = atob(found);
            const bytes = new Uint8Array(text.length);
            for (let k = 0; k < text.length; k += 1) bytes[k] = text.charCodeAt(k);
            return Promise.resolve(bytes.buffer);
          }
          return Promise.resolve(null);
        },
      };
    },
    { language: lang, files, first },
  );
  await page.goto('/?peek=1&core=wasm');
  await expect.poll(() => page.evaluate(() => (window as unknown as { __listening: () => string[] }).__listening())).toContain('peek://show');
}

const show = (page: Page, next: View) =>
  page.evaluate((sent) => (window as unknown as { __emit: (event: string, payload: unknown) => void }).__emit('peek://show', sent), next);

const callsOf = (page: Page, cmd: string) =>
  page.evaluate((name) => (window as unknown as { __calls: Call[] }).__calls.filter((call) => call.cmd === name), cmd);

/** How much of the first page is not white paper: a page that was really drawn has ink on it. */
const inkOnFirstPage = (page: Page) =>
  page.locator('.peek-page canvas').first().evaluate((element) => {
    const canvas = element as HTMLCanvasElement;
    const pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
    let dark = 0;
    for (let k = 0; k < pixels.length; k += 4) if (pixels[k]! < 128 && pixels[k + 1]! < 128 && pixels[k + 2]! < 128) dark += 1;
    return dark;
  });

test('a PDF is shown as its pages, and opens in the editor from there', async ({ page }) => {
  await openWindow(page, 'en', view('C:\\Docs\\فاتورة.pdf', { selected: 3 }));
  await expect(page.getByRole('heading', { name: 'فاتورة.pdf' })).toBeVisible();
  await expect(page.locator('.peek-page canvas[data-drawn]').first()).toBeVisible();
  expect(await inkOnFirstPage(page), 'the invoice has words on its first page').toBeGreaterThan(200);
  await expect(page.locator('.peek-name p')).toContainText('PDF');
  await expect(page.locator('.peek-name p')).toContainText('Pages: 1');
  await expect(page.locator('.peek-name p')).toContainText('+2 more selected');
  await expect(page.locator('.peek-foot')).toHaveText('Space or Esc closes · the arrow keys show the next file');

  await page.getByRole('button', { name: 'Open in ZOOD PDF' }).click();
  expect((await callsOf(page, 'peek_open')).map((call) => call.args)).toEqual([{ how: 'editor' }]);
  await page.getByRole('button', { name: 'Close' }).click();
  expect(await callsOf(page, 'peek_close')).toHaveLength(1);
});

test('the window follows the selection through every kind of file', async ({ page }) => {
  await openWindow(page, 'en', view('C:\\Docs\\خطاب.docx'));

  // A Word file: made into pages in memory, and offered as a PDF.
  await expect(page.locator('.peek[data-kind="document"] .peek-page canvas[data-drawn]').first()).toBeVisible({ timeout: 30_000 });
  expect(await inkOnFirstPage(page), 'the letter has words on its first page').toBeGreaterThan(200);
  await page.getByRole('button', { name: 'Make a PDF' }).click();
  expect((await callsOf(page, 'peek_open')).map((call) => call.args)).toEqual([{ how: 'topdf' }]);

  // An Excel file.
  await show(page, view('C:\\Docs\\budget.xlsx'));
  await expect(page.getByRole('heading', { name: 'budget.xlsx' })).toBeVisible();
  await expect(page.locator('.peek[data-kind="document"] .peek-page canvas[data-drawn]').first()).toBeVisible({ timeout: 30_000 });

  // A picture, drawn as it is.
  await show(page, view('C:\\Docs\\شعار.png'));
  const picture = page.locator('img.peek-picture');
  await expect(picture).toBeVisible();
  await expect.poll(() => picture.evaluate((element) => (element as HTMLImageElement).naturalWidth)).toBe(2);
  await expect(page.locator('.peek-name p')).toContainText('Picture');

  // Text, in both directions, as written.
  await show(page, view('C:\\Docs\\ملاحظات.txt'));
  await expect(page.locator('pre.peek-text')).toHaveText('اجتماع الأحد الساعة ٩\nRoom 4, second floor');
  await expect(page.getByRole('button', { name: 'Make a PDF' })).toHaveCount(0);

  // A zip: its list, nothing in it opened.
  await show(page, view('C:\\Docs\\files.zip'));
  const list = page.getByRole('list', { name: 'Files in this zip: 3' });
  await expect(list.getByRole('listitem')).toHaveCount(3);
  await expect(list).toContainText('عقود/عقد ١.pdf');
  await expect(list).toContainText('readme.txt');

  // A program: only its card, and never a button that would run it.
  await show(page, view('C:\\Docs\\setup.exe'));
  await expect(page.locator('.peek-card')).toContainText('ZOOD cannot show this kind of file yet');
  await expect(page.locator('.peek-head').getByRole('button')).toHaveCount(1);

  // A folder is counted, not read.
  const before = (await callsOf(page, 'read_file_bytes')).length;
  await show(page, view('C:\\Docs\\عقود', { folder: true, items: 12, size: 0 }));
  await expect(page.locator('.peek-card')).toContainText('A folder with 12 items');
  await expect(page.locator('.peek-name p')).toContainText('Items: 12');

  // A file that is gone by the time it is read says so.
  await show(page, view('C:\\Docs\\deleted.pdf', { size: 10 }));
  await expect(page.locator('.peek-card')).toContainText('no longer there');
  expect((await callsOf(page, 'read_file_bytes')).length, 'the folder was not read; the missing file was asked for once').toBe(before + 1);

  // Closed by the host (Space, Esc, another program): the window lets go of the file.
  await page.evaluate(() => (window as unknown as { __emit: (event: string, payload: unknown) => void }).__emit('peek://hide', null));
  await expect(page.locator('.peek[data-empty="true"]')).toBeAttached();
});

test('old Office files show their words and tables, and an iPhone photo shows the picture Windows has of it', async ({ page }) => {
  await openWindow(page, 'en', view('C:\\Docs\\تقرير.doc'));
  for (const path of ['C:\\Docs\\تقرير.doc', 'C:\\Docs\\budget.xls', 'C:\\Docs\\عرض.ppt']) {
    const old = view(path);
    await show(page, old);
    await expect(page.getByRole('heading', { name: old.name })).toBeVisible();
    await expect(page.locator('.peek[data-kind="document"] .peek-page canvas[data-drawn]').first(), old.name).toBeVisible({ timeout: 30_000 });
    expect(await inkOnFirstPage(page), `${old.name} has words on its first page`).toBeGreaterThan(200);
    // It says what is missing, and does not offer a PDF that would lack it.
    await expect(page.locator('.peek-more').first()).toContainText('An older Office file');
    await expect(page.getByRole('button', { name: 'Make a PDF' })).toHaveCount(0);
  }

  await show(page, view('C:\\Docs\\IMG_0042.HEIC'));
  const picture = page.locator('img.peek-picture');
  await expect(picture).toBeVisible();
  await expect.poll(() => picture.evaluate((element) => (element as HTMLImageElement).naturalWidth)).toBe(2);
  await expect(page.locator('.peek-more')).toContainText('Windows’ own picture');
  await expect(page.getByRole('button', { name: 'Make a PDF' })).toHaveCount(0);
});

test('a file kept in the cloud is downloaded only when asked, and the window speaks Arabic', async ({ page }) => {
  await openWindow(page, 'ar', view('C:\\Docs\\cloud.pdf', { onlineOnly: true }));
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.locator('.peek-card')).toContainText('هذا الملف محفوظ في السحابة');
  await expect(page.locator('.peek-foot')).toHaveText('المسافة أو Esc للإغلاق · مفاتيح الأسهم لعرض الملف التالي');
  expect(await callsOf(page, 'read_file_bytes'), 'nothing is read, so nothing is downloaded, before the person asks').toHaveLength(0);

  await page.getByRole('button', { name: 'تنزيل وعرض' }).click();
  await expect(page.locator('.peek-page canvas[data-drawn]').first()).toBeVisible();
  expect((await callsOf(page, 'read_file_bytes')).map((call) => call.args?.path)).toEqual(['C:\\Docs\\cloud.pdf']);
  await expect(page.getByRole('button', { name: 'فتح في محرر زود PDF' })).toBeVisible();
});

test('a damaged view from the host shows nothing rather than break the window', async ({ page }) => {
  await openWindow(page, 'en', null);
  await expect(page.locator('.peek[data-empty="true"]')).toBeAttached();
  await show(page, { name: 7, path: '' } as unknown as View);
  await expect(page.locator('.peek[data-empty="true"]')).toBeAttached();
  await show(page, view('C:\\Docs\\ملاحظات.txt'));
  await expect(page.locator('pre.peek-text')).toContainText('Room 4');
});
