import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unzipSync } from 'fflate';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { embedDocument, embedTiles, ink, pageBox, test } from './helpers';
import { callOn, core, readable } from './pdfBytes';
// The made-up files, written by the app's own engine (scripts/bench/make-files.mjs).
import {
  FORM_FIELDS,
  RARE_WORD,
  arabicReport,
  englishMemo,
  leaveForm,
  pageHeading,
  pageParagraph,
} from '../../../scripts/bench/make-files.mjs';

/**
 * Whole jobs, start to finish, the way a person at the company does them.
 *
 * Every other spec proves one tool on a file of a page or three. What the
 * owner reported on 2026-12-21 lived in the joins between tools and on files
 * of a real size: a page deleted in Organize and still there after Save (95
 * pages, never seen on 3), a signature that did not survive a restart, a
 * drop-down that did not keep its choice. Each test here is one such job on
 * made-up files: a 120-page Arabic report with an Arabic file name, a form
 * with real fields, and a scanned page. Each runs with the interface in
 * English and in Arabic, and each ends by reading the SAVED file with the
 * app's own engine (run here in Node), not by looking at the screen.
 *
 * Run with a UTF-8 locale (`LANG=C.UTF-8`): without one Chrome silently drops
 * a file whose name has Arabic letters (docs/testing/sweep-2026-12-21.md, §5).
 *
 * A test marked `fixme` is a defect these jobs found: its comment gives the
 * steps, what was expected and what happened. Take the mark off with the fix.
 */

type Lang = 'en' | 'ar';
const LANGS: readonly Lang[] = ['en', 'ar'];

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const WORDS: Record<Lang, Record<string, string>> = {
  en: JSON.parse(readFileSync(here('../../../packages/ui/src/i18n/en.json'), 'utf8')) as Record<string, string>,
  ar: JSON.parse(readFileSync(here('../../../packages/ui/src/i18n/ar.json'), 'utf8')) as Record<string, string>,
};
/** The app's own word for `key` in `lang`, as `t()` gives it. */
const say = (lang: Lang, key: string, values: Record<string, string | number> = {}): string => {
  const text = WORDS[lang][key];
  if (text === undefined) throw new Error(`no such text: ${key}`);
  return text.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name] ?? `{${name}}`));
};
/** The page viewer's own words (EmbedPDF's English, and embed/locales/ar.ts). */
const VIEWER = {
  en: {
    search: 'Search',
    highlight: 'Highlight',
    comment: 'Comment',
    addComment: 'Add comment...',
    type: 'Type',
    save: 'Save',
    requirePassword: /Require password to open/,
    enterPassword: 'Enter password',
    confirmPassword: 'Confirm password',
    applyProtection: 'Apply Protection',
  },
  ar: {
    search: 'بحث',
    highlight: 'تظليل',
    comment: 'تعليق',
    addComment: 'أضف تعليقًا…',
    type: 'كتابة',
    save: 'حفظ',
    requirePassword: /طلب كلمة مرور لفتح المستند/,
    enterPassword: 'أدخل كلمة المرور',
    confirmPassword: 'أعد إدخال كلمة المرور',
    applyProtection: 'تطبيق الحماية',
  },
} as const;

const fixture = (path: string) => here(`../../../tests/${path}`);
const SCAN = fixture('corpus/arabic/generated/scan-notonaskh-300dpi-skewed-jpeg.pdf');
const WORD_FILE = fixture('fixtures/create/report-ar.docx');
const SCAN_PICTURE = fixture('fixtures/create/scan-invoice.tiff');

/** The made-up files, written once for the whole run. */
const REPORT_PAGES = 120;
const SMALL_PAGES = 12;
// Only named here: made when the tests start and removed when they end. Made
// as the file loads, every run and every listing of the tests left one behind.
const dir = join(tmpdir(), `zood-lifecycle-${process.pid}`);
const FILES = {
  /** 120 pages, Arabic, with an Arabic name. */
  report: join(dir, 'تقرير المشتريات السنوي.pdf'),
  /** The same kind of report, 12 pages. */
  small: join(dir, 'ملخص الربع الثالث.pdf'),
  memo: join(dir, 'memo.pdf'),
  form: join(dir, 'طلب إجازة.pdf'),
};
const REPORT_NAME = 'تقرير المشتريات السنوي';

test.beforeAll(async () => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(FILES.report, await arabicReport(REPORT_PAGES));
  writeFileSync(FILES.small, await arabicReport(SMALL_PAGES));
  writeFileSync(FILES.memo, await englishMemo(2));
  writeFileSync(FILES.form, await leaveForm());
});

test.afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

/* ------------------------------------------------------------------ the app */

const pane = (page: Page) => page.locator('.pane-end');
const embed = (page: Page) => page.locator('embedpdf-container');
const status = (page: Page, lang: Lang) => page.getByRole('toolbar').getByRole('status', { name: say(lang, 'shell.documentStatus') });
const pageOf = (lang: Lang, current: number, total: number) => say(lang, 'status.page', { current, total });
const tabs = (page: Page, lang: Lang) => page.getByRole('tablist', { name: say(lang, 'tabs.label') }).getByRole('tab');

/** The app as a person finds it, in `lang`. */
async function start(page: Page, lang: Lang): Promise<void> {
  await page.addInitScript((language) => {
    if (localStorage.getItem('warraq.preferences') === null) localStorage.setItem('warraq.preferences', JSON.stringify({ lang: language, theme: 'system' }));
  }, lang);
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
}

/** Opens a file the way a person does and waits until its page is drawn. */
async function open(page: Page, file: string): Promise<void> {
  await page.locator('input[type="file"]').first().setInputFiles(file);
  await expect.poll(() => embedTiles(page)).toBeGreaterThan(0);
}

async function chooseTool(page: Page, lang: Lang, key: string): Promise<void> {
  const back = page.getByRole('button', { name: say(lang, 'tool.back') });
  if (await back.isVisible()) await back.click();
  await pane(page).locator('.tool-card', { hasText: say(lang, key) }).first().click();
}

const action = (page: Page, lang: Lang, key: string, values: Record<string, string | number> = {}) =>
  pane(page).getByRole('button', { name: say(lang, key, values), exact: true });

/** Edit text, with page 1 drawn by the app's own engine. */
async function enterEdit(page: Page, lang: Lang): Promise<void> {
  await chooseTool(page, lang, 'tool.edit');
  const first = page.locator('section[data-page="1"]');
  await expect(first).toBeVisible();
  await expect.poll(() => ink(first.locator('canvas.page-canvas'))).toBeGreaterThan(200);
}

/** Presses Save and keeps what the app wrote. */
async function save(page: Page, lang: Lang, name: string): Promise<{ path: string; bytes: Buffer; suggested: string }> {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('toolbar').getByRole('button', { name: say(lang, 'file.save'), exact: true }).click(),
  ]);
  const path = test.info().outputPath(name);
  await download.saveAs(path);
  return { path, bytes: readFileSync(path), suggested: download.suggestedFilename() };
}

/* ------------------------------------------------ the saved file, by the engine */

interface EngineDocument {
  page_count(): number;
  extract_text(index: number): string;
  page_size(index: number): Float32Array;
  render_page(index: number, scale: number): { width: number; height: number; rgba: Uint8Array; free(): void };
  free(): void;
}
async function engineOpen(bytes: Uint8Array, password?: string): Promise<EngineDocument> {
  const { Document } = (await core()) as unknown as { Document: { open(bytes: Uint8Array, password?: string): EngineDocument } };
  return password === undefined ? Document.open(new Uint8Array(bytes)) : Document.open(new Uint8Array(bytes), password);
}

/** A saved file as the app's own engine reads it: every page's text and size. */
async function read(path: string, password?: string): Promise<{ pages: number; text: string[]; sizes: [number, number][] }> {
  const doc = await engineOpen(readFileSync(path), password);
  try {
    const pages = doc.page_count();
    return {
      pages,
      text: Array.from({ length: pages }, (_, i) => doc.extract_text(i)),
      sizes: Array.from({ length: pages }, (_, i) => {
        const [w, h] = doc.page_size(i);
        return [Math.round(w ?? 0), Math.round(h ?? 0)];
      }),
    };
  } finally {
    doc.free();
  }
}

interface Drawn {
  width: number;
  height: number;
  rgba: Uint8Array;
}
/** Page 1 of a saved file, drawn by the app's own engine (not the viewer that wrote it). */
async function draw(path: string): Promise<Drawn> {
  const doc = await engineOpen(readFileSync(path));
  try {
    const rendered = doc.render_page(0, 1);
    const drawn = { width: rendered.width, height: rendered.height, rgba: rendered.rgba.slice() };
    rendered.free();
    return drawn;
  } finally {
    doc.free();
  }
}
/** Dark pixels inside a part of a drawn page, given as shares of its width and height. */
function darkIn(drawn: Drawn, [x0, y0, x1, y1]: [number, number, number, number]): number {
  let dark = 0;
  for (let y = Math.floor(y0 * drawn.height); y < y1 * drawn.height; y += 1) {
    for (let x = Math.floor(x0 * drawn.width); x < x1 * drawn.width; x += 1) {
      if ((drawn.rgba[(y * drawn.width + x) * 4] ?? 255) < 128) dark += 1;
    }
  }
  return dark;
}
/** The share of pixels that differ plainly between two drawings of a page. */
function difference(a: Drawn, b: Drawn): number {
  expect([b.width, b.height]).toEqual([a.width, a.height]);
  let changed = 0;
  for (let i = 0; i < a.rgba.length; i += 4) {
    if (Math.abs((a.rgba[i] ?? 0) - (b.rgba[i] ?? 0)) > 96) changed += 1;
  }
  return changed / (a.width * a.height);
}

/** Spaces and the marks that only say which way text runs, set aside. */
const plain = (text: string) => text.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim();

/* ------------------------------------------------------- what the viewer holds */

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

/** The marks the viewer holds on a page: kind (highlight 9, note 1, stamp 13, ink 15…), words and angle. */
async function marks(page: Page, pageIndex = 0): Promise<{ type: number; contents: string; rotation: number; subject: string }[]> {
  return page.evaluate(async (index) => {
    const registry = (await (document.querySelector('embedpdf-container') as Any).registry) as Any;
    const id = registry.getPlugin('document-manager').provides().getActiveDocumentId();
    const state = registry.getPlugin('annotation').provides().forDocument(id).getState();
    return ((state.pages?.[index] ?? []) as string[]).map((uid) => {
      const object = state.byUid?.[uid]?.object ?? {};
      return { type: object.type ?? -1, contents: object.contents ?? '', rotation: object.rotation ?? 0, subject: object.subject ?? '' };
    });
  }, pageIndex);
}

/** The form's values as the viewer holds them, by field name; empty and unticked left out. */
async function formValues(page: Page): Promise<Record<string, string>> {
  return page.evaluate(async () => {
    const registry = (await (document.querySelector('embedpdf-container') as Any).registry) as Any;
    const id = registry.getPlugin('document-manager').provides().getActiveDocumentId();
    const all = registry.getPlugin('form').provides().forDocument(id).getFormValues() as Record<string, string>;
    return Object.fromEntries(Object.entries(all).filter(([, value]) => value !== '' && value !== 'Off'));
  });
}

/** The saved file's values, as any reader reads them. */
async function savedFields(path: string): Promise<{ count: number; values: Record<string, string> }> {
  const { result } = await callOn<{ fields: { name: string; value: string }[] }>('forms.inspect', path, {});
  return {
    count: result.fields.length,
    values: Object.fromEntries(result.fields.filter((f) => f.value !== '' && f.value !== 'Off').map((f) => [f.name, f.value])),
  };
}

/** Types into the viewer's search box and waits until it has searched for exactly that. */
async function search(page: Page, lang: Lang, query: string): Promise<{ total: number; pages: number[] }> {
  const box = embed(page).locator('[data-sidebar-id="search-panel"]').getByPlaceholder(VIEWER[lang].search);
  await expect(box).toBeVisible();
  await box.fill(query);
  const state = () =>
    page.evaluate(async (words) => {
      const registry = (await (document.querySelector('embedpdf-container') as Any).registry) as Any;
      const found = registry.getPlugin('search').provides().getState();
      if (found.query !== words || found.loading) return null;
      return { total: found.total as number, pages: (found.results as { pageIndex: number }[]).map((result) => result.pageIndex) };
    }, query);
  await expect.poll(state, { timeout: 60_000 }).not.toBeNull();
  return (await state())!;
}

/**
 * Waits until the hit the search went to is on screen and has stopped moving.
 * The view goes to a hit in two steps (to its page, then to the hit once the
 * page is drawn), seconds apart on a long file: a drag begun between them
 * lands on a page that then moves away under the pointer.
 */
async function hitOnScreen(page: Page): Promise<void> {
  const where = () =>
    page.evaluate(() => {
      const root = document.querySelector('embedpdf-container')?.shadowRoot;
      // The active hit is drawn orange, the others yellow.
      const active = [...(root?.querySelectorAll<HTMLElement>('div') ?? [])].find(
        (div) => div.style.mixBlendMode === 'multiply' && div.style.backgroundColor === 'rgb(255, 191, 0)',
      );
      const rect = active?.getBoundingClientRect();
      return rect && rect.top > 0 && rect.bottom < innerHeight ? `${Math.round(rect.x)},${Math.round(rect.y)}` : '';
    });
  let previous = '';
  let steady = 0;
  await expect
    .poll(
      async () => {
        const now = await where();
        steady = now !== '' && now === previous ? steady + 1 : 0;
        previous = now;
        return steady;
      },
      { intervals: [400], timeout: 60_000 },
    )
    .toBeGreaterThanOrEqual(4);
}

/**
 * The page that fills most of the view, once it holds still. `pageBox` takes
 * the largest page picture that touches the screen, which on a long file is
 * as often the foot of the page above; this takes the one most of which shows.
 */
async function sheetOnScreen(page: Page): Promise<{ x: number; y: number; width: number; height: number }> {
  const measure = () =>
    page.evaluate(() => {
      const root = document.querySelector('embedpdf-container')?.shadowRoot;
      let best: { x: number; y: number; width: number; height: number } | null = null;
      let most = 0;
      for (const image of root?.querySelectorAll('img') ?? []) {
        const rect = image.getBoundingClientRect();
        if (rect.width < 300) continue;
        const shown = Math.max(0, Math.min(rect.bottom, innerHeight) - Math.max(rect.top, 0)) * rect.width;
        if (shown > most) {
          most = shown;
          best = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
        }
      }
      return best;
    });
  let previous = '';
  let steady = 0;
  await expect
    .poll(
      async () => {
        const now = JSON.stringify(await measure());
        steady = now !== 'null' && now === previous ? steady + 1 : 0;
        previous = now;
        return steady;
      },
      { intervals: [200] },
    )
    .toBeGreaterThanOrEqual(3);
  return (await measure())!;
}

/** Where a line of a page starts and ends, in points: the `nth` line that is more than a mark or two. */
async function lineEnds(page: Page, pageIndex: number, nth: number): Promise<{ from: { x: number; y: number }; to: { x: number; y: number }; width: number }> {
  return page.evaluate(async ({ pageIndex, wanted }) => {
    const registry = (await (document.querySelector('embedpdf-container') as Any).registry) as Any;
    const doc = registry.getPlugin('document-manager').provides().getActiveDocument();
    const geometry = await registry.getEngine().getPageGeometry(doc, doc.pages[pageIndex]).toPromise();
    type Glyph = { x: number; y: number; width: number; height: number };
    const glyphs: Glyph[] = geometry.runs.flatMap((run: Any) => run.glyphs.filter((glyph: Any) => glyph.flags === 0 && glyph.width > 0));
    const lines: { middle: number; glyphs: Glyph[] }[] = [];
    for (const glyph of glyphs) {
      const middle = glyph.y + glyph.height / 2;
      let line = lines.find((candidate) => Math.abs(candidate.middle - middle) < 6);
      if (!line) {
        line = { middle, glyphs: [] };
        lines.push(line);
      }
      line.glyphs.push(glyph);
    }
    const line = lines.filter((candidate) => candidate.glyphs.length > 10).sort((a, b) => a.middle - b.middle)[wanted];
    if (!line) throw new Error('the page has no such line');
    const left = Math.min(...line.glyphs.map((glyph) => glyph.x));
    const right = Math.max(...line.glyphs.map((glyph) => glyph.x + glyph.width));
    // Right to left: the line starts at its right end.
    return { from: { x: right - 1, y: line.middle }, to: { x: left + 1, y: line.middle }, width: doc.pages[0].size.width as number };
  }, { pageIndex, wanted: nth });
}

/** Clicks a point of the page given in points from its top-left corner (A4: 595 wide). */
async function clickAt(page: Page, [x, fromTop]: readonly [number, number] | number[]): Promise<void> {
  const box = await pageBox(page);
  const scale = box.width / 595;
  await page.mouse.click(box.x + (x ?? 0) * scale, box.y + (fromTop ?? 0) * scale);
}

/** What Word, Excel or PowerPoint would find in an exported file, read by the usual Python libraries. */
function office(kind: 'docx' | 'xlsx' | 'pptx', path: string): { text: string; parts: number } | null {
  try {
    const out = execFileSync('python3', ['-I', here('./fixtures/read_office.py'), kind, path], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    return JSON.parse(out) as { text: string; parts: number };
  } catch (error) {
    // Exit code 3: the library is not installed on this machine. Anything else is a file that does not open.
    if ((error as { status?: number }).status === 3) return null;
    throw error;
  }
}

for (const lang of LANGS) {
  test.describe(`whole jobs, interface in ${lang === 'ar' ? 'Arabic' : 'English'}`, () => {
    test.setTimeout(300_000);

    test('a) read a 120-page Arabic report, find a word, copy a paragraph, highlight it, add a note, save: the saved file has both and its text is untouched', async ({
      page,
      context,
      stayLocal: _,
    }) => {
      await context.grantPermissions(['clipboard-read', 'clipboard-write']);
      await start(page, lang);
      await open(page, FILES.report);
      await expect(status(page, lang)).toContainText(pageOf(lang, 1, REPORT_PAGES));
      // The Arabic file name is the document's title.
      await expect(page.getByRole('toolbar')).toContainText(REPORT_NAME);

      // Read: to the middle of the file by the page box, and it is really shown.
      const pageInput = page.getByRole('toolbar').getByLabel(say(lang, 'nav.pageInput'));
      await pageInput.fill('60');
      await pageInput.press('Enter');
      await expect(status(page, lang)).toContainText(pageOf(lang, 60, REPORT_PAGES));
      // Page 60 is on screen and still before the next jump, as it is for a person who looks at it.
      // (A second page number typed while the view was still travelling was lost once in ten runs
      // on a busy machine: the view ended on page 58. Reported; not what this job is about.)
      await sheetOnScreen(page);
      await pageInput.fill('1');
      await pageInput.press('Enter');
      await expect(status(page, lang)).toContainText(pageOf(lang, 1, REPORT_PAGES));

      // Search: the word that is on every tenth page, and on no other. The view goes to the first of them.
      await page.keyboard.press('ControlOrMeta+f');
      const found = await search(page, lang, RARE_WORD);
      expect(found.total).toBe(REPORT_PAGES / 10);
      expect(found.pages).toEqual(Array.from({ length: REPORT_PAGES / 10 }, (_, i) => i * 10 + 9));
      await expect(status(page, lang)).toContainText(pageOf(lang, 10, REPORT_PAGES));

      // There, on page 10: select its first paragraph by dragging over it, and copy it.
      await hitOnScreen(page);
      const ends = await lineEnds(page, 9, 1);
      const sheet = await sheetOnScreen(page);
      const scale = sheet.width / ends.width;
      await page.evaluate(() => navigator.clipboard.writeText(''));
      await page.mouse.move(sheet.x + ends.from.x * scale, sheet.y + ends.from.y * scale);
      await page.mouse.down();
      await page.mouse.move(sheet.x + ends.to.x * scale, sheet.y + ends.to.y * scale, { steps: 20 });
      await page.mouse.up();
      await page.keyboard.press('ControlOrMeta+c');
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).not.toBe('');
      expect(plain(await page.evaluate(() => navigator.clipboard.readText()))).toBe(pageParagraph(10));

      // Highlight what is selected, from the menu that comes up beside it.
      await embed(page).getByRole('button', { name: VIEWER[lang].highlight, exact: true }).last().click();
      await expect.poll(async () => (await marks(page, 9)).map((mark) => mark.type)).toEqual([9]);

      // A sticky note beside it, with Arabic words.
      const note = 'ملاحظة: راجع هذا البند قبل الاعتماد';
      await chooseTool(page, lang, 'tool.comment');
      await action(page, lang, 'action.note').click();
      const place = await sheetOnScreen(page);
      await page.mouse.click(place.x + place.width * 0.2, place.y + place.height * 0.35);
      await expect.poll(async () => (await marks(page, 9)).map((mark) => mark.type).sort()).toEqual([1, 9]);
      await embed(page).getByRole('button', { name: VIEWER[lang].comment, exact: true }).last().click();
      // The comments list has a box for each mark, in page order: the note sits below the highlight.
      const words = embed(page).getByPlaceholder(VIEWER[lang].addComment).last();
      await words.fill(note);
      await words.press('Enter');
      await expect.poll(async () => (await marks(page, 9)).find((mark) => mark.type === 1)?.contents).toBe(note);
      await expect(status(page, lang)).toContainText(say(lang, 'shell.edited'));

      // Saved: under its own Arabic name, the original bytes first, both marks in it.
      const original = readFileSync(FILES.report);
      const saved = await save(page, lang, 'a-saved.pdf');
      expect(saved.suggested).toBe(`${REPORT_NAME}.pdf`);
      expect(saved.bytes.subarray(0, original.length).equals(original), 'the file as it was opened comes first').toBe(true);
      const { result } = await callOn<{ notes: { page: number; text: string }[] }>('comments.list', saved.path);
      expect(result.notes).toEqual([expect.objectContaining({ page: 9, text: note })]);
      expect(readable(saved.bytes.subarray(original.length))).toMatch(/\/Subtype\s*\/Highlight/);
      // Every page's text exactly as it was.
      const before = await read(FILES.report);
      const after = await read(saved.path);
      expect(after.pages).toBe(REPORT_PAGES);
      expect(after.text).toEqual(before.text);
      expect(plain(after.text[9] ?? '')).toContain(pageParagraph(10));

      // Opened again from the saved bytes: the highlight and the note are on page 10.
      await page.reload();
      await open(page, saved.path);
      await expect(status(page, lang)).toContainText(pageOf(lang, 1, REPORT_PAGES));
      await expect(status(page, lang)).not.toContainText(say(lang, 'shell.edited'));
      const again = page.getByRole('toolbar').getByLabel(say(lang, 'nav.pageInput'));
      await again.fill('10');
      await again.press('Enter');
      await expect(status(page, lang)).toContainText(pageOf(lang, 10, REPORT_PAGES));
      await expect.poll(async () => (await marks(page, 9)).map((mark) => mark.type).sort()).toEqual([1, 9]);
      expect((await marks(page, 9)).find((mark) => mark.type === 1)?.contents).toBe(note);
    });

    test('b) fill a form (text, tick boxes, a drop-down), sign it with a saved signature turned 30°, save, reopen; then flatten and save again: no fields, same look', async ({
      page,
      stayLocal: _,
    }) => {
      const typed = { name: 'سارة العتيبي', employeeId: 'ZD-1042', department: FORM_FIELDS.department.options[2]! };
      await start(page, lang);
      await open(page, FILES.form);
      await chooseTool(page, lang, 'tool.fillSign');

      // Text fields, typed as a person types, Arabic and Latin.
      await embed(page).locator('input[name="name"]').click();
      await page.keyboard.type(typed.name);
      await embed(page).locator('input[name="employeeId"]').click();
      await page.keyboard.type(typed.employeeId);
      // The drop-down.
      // (The viewer names a drop-down by its tooltip, a text field by its field name: the one drop-down is found as such.)
      await embed(page).locator('select').selectOption(typed.department);
      // Both tick boxes.
      await clickAt(page, FORM_FIELDS.paid.at);
      await clickAt(page, FORM_FIELDS.handover.at);
      await expect.poll(() => formValues(page)).toMatchObject(typed);
      await expect.poll(async () => Object.keys(await formValues(page)).sort()).toEqual(['department', 'employeeId', 'handover', 'name', 'paid']);

      // A signature made once…
      await action(page, lang, 'action.createSignature').click();
      await embed(page).getByRole('button', { name: VIEWER[lang].type, exact: true }).click();
      await embed(page).locator('input[placeholder]:visible').first().fill('Sara Test');
      await embed(page).getByRole('button', { name: VIEWER[lang].save, exact: true }).click();
      // …is the saved one that is placed, at the foot of the form, and turned.
      await action(page, lang, 'action.placeSignature').click();
      const offered = embed(page).locator('img[src^="data:image"]').first();
      await expect(offered).toBeVisible();
      await offered.click();
      const sheet = await pageBox(page);
      await page.mouse.move(sheet.x + sheet.width * 0.4, sheet.y + sheet.height * 0.85, { steps: 4 });
      await page.mouse.click(sheet.x + sheet.width * 0.4, sheet.y + sheet.height * 0.85);
      await expect(embed(page).locator('[data-epdf-rotation-handle]')).toBeVisible();
      const angle = pane(page).getByRole('spinbutton', { name: say(lang, 'turn.angle') });
      await angle.fill('30');
      const signature = async () => (await marks(page)).filter((mark) => mark.type === 13 || mark.type === 15);
      await expect.poll(async () => (await signature()).map((mark) => mark.rotation)).toEqual([30]);

      // Saved: every value is in the file for any reader, and the foot of the page has ink it did not have.
      const saved = await save(page, lang, 'b-filled.pdf');
      const inFile = await savedFields(saved.path);
      expect(inFile.count).toBe(5);
      expect(inFile.values).toMatchObject(typed);
      expect(Object.keys(inFile.values).sort()).toEqual(['department', 'employeeId', 'handover', 'name', 'paid']);
      const FOOT: [number, number, number, number] = [0.1, 0.78, 0.75, 0.95];
      const empty = await draw(FILES.form);
      const filled = await draw(saved.path);
      expect(darkIn(empty, FOOT)).toBe(0);
      expect(darkIn(filled, FOOT), 'the signature is drawn in the saved file').toBeGreaterThan(40);

      // Opened again: every value and the signature, at its angle.
      await page.reload();
      await open(page, saved.path);
      await chooseTool(page, lang, 'tool.fillSign');
      await expect.poll(() => formValues(page)).toMatchObject(typed);
      await expect.poll(async () => (await signature()).map((mark) => mark.rotation)).toEqual([30]);
      await expect(embed(page).locator('select')).toHaveValue(typed.department);

      // Flatten, and save again (in a browser every save is a new file).
      await action(page, lang, 'forms.flatten').click();
      await expect(embed(page).locator('select')).toHaveCount(0);
      const flat = await save(page, lang, 'b-flattened.pdf');
      const flatFields = await savedFields(flat.path);
      expect(flatFields.count, 'no field is left').toBe(0);
      // What was typed is now page text, and the page looks as it did.
      const flatText = plain((await read(flat.path)).text[0] ?? '');
      expect(flatText).toContain(typed.employeeId);
      expect(flatText).toContain(typed.name);
      expect(flatText).toContain(typed.department);
      const flattened = await draw(flat.path);
      expect(darkIn(flattened, FOOT), 'the signature is still drawn').toBeGreaterThan(40);
      expect(difference(filled, flattened), 'the flattened page looks like the filled one').toBeLessThan(0.01);

      await page.reload();
      await open(page, flat.path);
      await chooseTool(page, lang, 'tool.fillSign');
      await expect(embed(page).locator('input[name="name"], select')).toHaveCount(0);
      expect(await formValues(page)).toEqual({});
    });

    test('c) organize a 120-page file (delete, reorder, rotate, insert pages from another file), edit a line, save: count, order, turn and text are right, and Undo and Redo do what they say', async ({
      page,
      stayLocal: _,
    }) => {
      const grid = page.getByRole('listbox', { name: say(lang, 'organize.grid') });
      const tile = (n: number) => grid.getByRole('option', { name: say(lang, 'viewer.page', { page: n }), exact: true });
      await start(page, lang);
      await open(page, FILES.report);
      await expect(status(page, lang)).toContainText(pageOf(lang, 1, REPORT_PAGES));
      const before = await embedDocument(page);

      await chooseTool(page, lang, 'tool.organize');
      await expect(grid.getByRole('option')).toHaveCount(REPORT_PAGES);
      // The memo's two pages after the first: 1, M1, M2, 2, 3, 4, 5…
      // (First of the four steps: after a delete this fails today, see c3 below.)
      await tile(1).click();
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), action(page, lang, 'organize.insertFile').click()]);
      await chooser.setFiles(FILES.memo);
      await expect(grid.getByRole('option')).toHaveCount(REPORT_PAGES + 2);
      // Undo takes the insert back, Redo makes it again: one step each, no more.
      await action(page, lang, 'edit.undo').click();
      await expect(grid.getByRole('option')).toHaveCount(REPORT_PAGES);
      await action(page, lang, 'edit.redo').click();
      await expect(grid.getByRole('option')).toHaveCount(REPORT_PAGES + 2);
      // The report's page 2, now fourth, goes: 1, M1, M2, 3, 4, 5…
      await tile(4).click();
      await action(page, lang, 'organize.delete').click();
      await expect(grid.getByRole('option')).toHaveCount(REPORT_PAGES + 1);
      // What is now fifth (the report's page 4) one place earlier: 1, M1, M2, 4, 3, 5…
      await tile(5).click();
      await action(page, lang, 'organize.moveEarlier').click();
      await expect(tile(4)).toHaveAttribute('aria-selected', 'true');
      // The first page a quarter turn.
      await tile(1).click();
      await action(page, lang, 'organize.rotateRight').click();
      await expect
        .poll(async () => {
          const box = await tile(1).locator('canvas').boundingBox();
          return box ? box.width > box.height : false;
        })
        .toBe(true);

      await action(page, lang, 'organize.done').click();
      await expect(status(page, lang)).toContainText(pageOf(lang, 1, REPORT_PAGES + 1));
      await expect(status(page, lang)).toContainText(say(lang, 'shell.edited'));
      // The page view has taken the new file: a person sees the new pages before going on.
      await expect.poll(async () => (await embedDocument(page)).pages, { timeout: 60_000 }).toBe(REPORT_PAGES + 1);
      expect((await embedDocument(page)).id).not.toBe(before.id);

      // Edit text: the heading of what is now page 4 (the report's page 4).
      const replacement = 'عنوان معدّل للاختبار';
      await enterEdit(page, lang);
      const fourth = page.locator('section[data-page="4"]');
      await fourth.scrollIntoViewIfNeeded();
      await expect(fourth.locator('.text-layer')).toContainText(pageParagraph(4), { timeout: 60_000 });
      await fourth.locator('.edit-box').first().click();
      const area = fourth.locator('.paragraph-editor-area');
      await expect(area).toBeVisible();
      await area.fill(replacement);
      await area.press('ControlOrMeta+Enter');
      await expect(fourth.locator('.text-layer')).toContainText(replacement);
      // Undo takes back the edit and only the edit; Redo makes it again.
      await page.keyboard.press('ControlOrMeta+z');
      await expect(fourth.locator('.text-layer')).not.toContainText(replacement);
      await expect(fourth.locator('.text-layer')).toContainText(pageHeading(4));
      await expect(status(page, lang)).toContainText(pageOf(lang, 4, REPORT_PAGES + 1).replace(/^\S+ \d+/, '').trim());
      await page.keyboard.press('ControlOrMeta+Shift+z');
      await expect(fourth.locator('.text-layer')).toContainText(replacement);

      // Saved, and read by the engine: 121 pages in the new order, the first one turned, the line edited.
      const saved = await save(page, lang, 'c-organized.pdf');
      const file = await read(saved.path);
      const text = file.text.map(plain);
      expect(file.pages).toBe(REPORT_PAGES + 1);
      expect(text[0]).toContain(pageParagraph(1));
      expect(text[1]).toContain('Memo page 1');
      expect(text[2]).toContain('Memo page 2');
      expect(text[3]).toContain(replacement);
      expect(text[3]).toContain(pageParagraph(4));
      expect(text[3]).not.toContain(pageHeading(4));
      expect(text[4]).toContain(pageParagraph(3));
      expect(text[5]).toContain(pageParagraph(5));
      expect(text[REPORT_PAGES]).toContain(pageParagraph(REPORT_PAGES));
      // The deleted page is nowhere.
      expect(text.some((pageText) => pageText.includes(pageParagraph(2)))).toBe(false);
      expect(file.sizes[0]).toEqual([842, 595]);
      expect(file.sizes[1]).toEqual([595, 842]);
      expect(file.sizes[3]).toEqual([595, 842]);

      // Opened again: the same, on screen.
      await page.reload();
      await open(page, saved.path);
      await expect(status(page, lang)).toContainText(pageOf(lang, 1, REPORT_PAGES + 1));
      await expect(status(page, lang)).not.toContainText(say(lang, 'shell.edited'));
      await expect.poll(async () => (await embedDocument(page)).pages).toBe(REPORT_PAGES + 1);
    });

    /*
     * DEFECT (the sweep's D1, docs/testing/sweep-2026-12-21.md): Save pressed
     * soon after Organize > Done writes the file as it was before Organize.
     * Steps: open the 120-page report. Organize pages. Select page 2, Delete,
     *   Done. As soon as the toolbar says "Page 1 of 119 — Edited", press Save.
     * Expected: the saved file has 119 pages and page 2's text is gone.
     * Actual: the saved file still has 120 pages, and "Edited" goes away as
     *   if the work were saved.
     * Take `fixme` off with the fix: this is the test that fails before it.
     */
    test.fixme('c2) a page deleted in Organize is gone from a file saved straight after Done', async ({ page, stayLocal: _ }) => {
      const grid = page.getByRole('listbox', { name: say(lang, 'organize.grid') });
      await start(page, lang);
      await open(page, FILES.report);
      await chooseTool(page, lang, 'tool.organize');
      await expect(grid.getByRole('option')).toHaveCount(REPORT_PAGES);
      await grid.getByRole('option', { name: say(lang, 'viewer.page', { page: 2 }), exact: true }).click();
      await action(page, lang, 'organize.delete').click();
      await expect(grid.getByRole('option')).toHaveCount(REPORT_PAGES - 1);
      await action(page, lang, 'organize.done').click();
      // What a person waits for: the toolbar saying the page is gone. Nothing else.
      await expect(status(page, lang)).toContainText(pageOf(lang, 1, REPORT_PAGES - 1));
      const saved = await save(page, lang, 'c2-deleted.pdf');
      const file = await read(saved.path);
      expect(file.pages).toBe(REPORT_PAGES - 1);
      expect(file.text.map(plain).some((pageText) => pageText.includes(pageParagraph(2)))).toBe(false);
    });

    /*
     * DEFECT, found by job c on 2026-12-21: in Organize, once the number of
     * pages has changed, "Insert pages from a file" refuses a good file.
     * Steps: open any PDF (3 pages or 120). Organize pages. Select page 2,
     *   Delete. Select page 1, Insert pages from a file, choose a good PDF.
     * Expected: its pages go in after page 1.
     * Actual: "That file could not be read as a PDF." and nothing is inserted
     *   (2 of 2 runs; the engine alone inserts it without complaint).
     * Cause, from reading code: `insertPagesFromFile` checks the result
     *   against `documentRef.current.pageCount`
     *   (packages/ui/src/state/AppContext.tsx:1982), which is the count the
     *   file was OPENED with (core/client.ts:151, readonly), not the count
     *   now. After a delete, a blank page or an earlier insert the sum is
     *   wrong, the insert is taken for a failure and undone.
     * Take `fixme` off with the fix: this is the test that fails before it.
     */
    test.fixme('c3) pages from another file go in after a page was deleted', async ({ page, stayLocal: _ }) => {
      const grid = page.getByRole('listbox', { name: say(lang, 'organize.grid') });
      const tile = (n: number) => grid.getByRole('option', { name: say(lang, 'viewer.page', { page: n }), exact: true });
      await start(page, lang);
      await open(page, FILES.small);
      await chooseTool(page, lang, 'tool.organize');
      await expect(grid.getByRole('option')).toHaveCount(SMALL_PAGES);
      await tile(2).click();
      await action(page, lang, 'organize.delete').click();
      await expect(grid.getByRole('option')).toHaveCount(SMALL_PAGES - 1);
      await tile(1).click();
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), action(page, lang, 'organize.insertFile').click()]);
      await chooser.setFiles(FILES.memo);
      await expect(grid.getByRole('option')).toHaveCount(SMALL_PAGES + 1);
      await expect(pane(page).getByRole('alert')).toHaveCount(0);
      await action(page, lang, 'organize.done').click();
      await expect(status(page, lang)).toContainText(pageOf(lang, 1, SMALL_PAGES + 1));
      await expect.poll(async () => (await embedDocument(page)).pages).toBe(SMALL_PAGES + 1);
      const saved = await save(page, lang, 'c3-inserted.pdf');
      const text = (await read(saved.path)).text.map(plain);
      expect(text).toHaveLength(SMALL_PAGES + 1);
      expect(text[1]).toContain('Memo page 1');
      expect(text[3]).toContain(pageParagraph(3));
    });

    test('d) combine three files, compress, protect with a password, save, reopen with the password, and export to Word, Excel, PowerPoint, pictures and text', async ({
      page,
      stayLocal: _,
    }) => {
      const password = 'كلمة-سر-2026';
      const total = SMALL_PAGES + 2 + 2;
      await start(page, lang);
      // From the home screen: three files, one of them a scan, one with an Arabic name.
      await page.locator('.tool-cards-grid .tool-card', { hasText: say(lang, 'tool.combine') }).first().click();
      await pane(page).locator('input[type="file"]').setInputFiles([FILES.small, FILES.memo, SCAN]);
      await expect(pane(page).getByRole('list', { name: say(lang, 'combine.list') }).getByRole('listitem')).toHaveCount(3);
      await action(page, lang, 'combine.go', { count: total }).click();
      await expect(status(page, lang)).toContainText(pageOf(lang, 1, total));
      await expect.poll(async () => (await embedDocument(page)).pages).toBe(total);

      // Compress, and carry on with the smaller copy.
      await chooseTool(page, lang, 'tool.compress');
      await action(page, lang, 'compress.go').click();
      await expect(pane(page).locator('.compress-result')).toContainText(say(lang, 'compress.smaller'), { timeout: 120_000 });
      await action(page, lang, 'compress.open').click();
      await expect(status(page, lang)).toContainText(pageOf(lang, 1, total));
      await expect.poll(async () => (await embedDocument(page)).pages).toBe(total);

      // Protect with a password to open, in Arabic letters.
      await chooseTool(page, lang, 'tool.protect');
      await action(page, lang, 'action.setPassword').click();
      await page.getByRole('checkbox', { name: VIEWER[lang].requirePassword }).check();
      await page.getByRole('textbox', { name: VIEWER[lang].enterPassword, exact: true }).fill(password);
      await page.getByRole('textbox', { name: VIEWER[lang].confirmPassword, exact: true }).fill(password);
      await page.getByRole('button', { name: VIEWER[lang].applyProtection, exact: true }).click();
      await expect(page.getByRole('button', { name: VIEWER[lang].applyProtection, exact: true })).toHaveCount(0);

      // Saved: locked, smaller than its three parts together, and with the password every page reads.
      const saved = await save(page, lang, 'd-combined.pdf');
      expect(readable(saved.bytes)).toMatch(/\/Encrypt/);
      const parts = [FILES.small, FILES.memo, SCAN].reduce((sum, path) => sum + readFileSync(path).length, 0);
      expect(saved.bytes.length).toBeLessThan(parts);
      await expect(read(saved.path)).rejects.toThrow();
      const file = await read(saved.path, password);
      const text = file.text.map(plain);
      expect(file.pages).toBe(total);
      expect(text[0]).toContain(pageParagraph(1));
      expect(text[SMALL_PAGES - 1]).toContain(pageParagraph(SMALL_PAGES));
      expect(text[SMALL_PAGES]).toContain('Memo page 1');
      expect(text[SMALL_PAGES + 1]).toContain('Memo page 2');
      // The scan's two pages are pictures: no text, and still drawn.
      expect(text[SMALL_PAGES + 2]).toBe('');

      // Reopened: the wrong password is refused, the right one opens it.
      await page.reload();
      await page.locator('input[type="file"]').first().setInputFiles(saved.path);
      const prompt = page.getByRole('dialog', { name: say(lang, 'password.title') });
      await expect(prompt).toBeVisible();
      await prompt.getByLabel(say(lang, 'password.label')).fill('not-the-password');
      await prompt.getByRole('button', { name: say(lang, 'password.open'), exact: true }).click();
      await expect(prompt.getByRole('alert')).toBeVisible();
      await prompt.getByLabel(say(lang, 'password.label')).fill(password);
      await prompt.getByRole('button', { name: say(lang, 'password.open'), exact: true }).click();
      await expect(prompt).toBeHidden();
      await expect.poll(() => embedTiles(page)).toBeGreaterThan(0);
      await expect(status(page, lang)).toContainText(pageOf(lang, 1, total));

      // Export, every kind. Each file is kept, is not empty, and opens.
      await chooseTool(page, lang, 'tool.export');
      const exportAs = async (key: string, option?: [string, string]): Promise<{ name: string; bytes: Buffer; path: string }> => {
        await pane(page).getByRole('radio', { name: say(lang, key) }).check();
        if (option) await pane(page).getByRole('combobox', { name: option[0], exact: true }).selectOption({ label: option[1] });
        const [download] = await Promise.all([
          page.waitForEvent('download', { timeout: 240_000 }),
          action(page, lang, 'export.go').click(),
        ]);
        const name = download.suggestedFilename();
        const path = test.info().outputPath(`d-export-${name}`);
        await download.saveAs(path);
        await expect(pane(page).getByRole('status')).toHaveText(say(lang, 'export.done', { name }));
        const bytes = readFileSync(path);
        expect(bytes.length, `${name} is not empty`).toBeGreaterThan(200);
        return { name, bytes, path };
      };
      let python = true;
      const opened = (kind: 'docx' | 'xlsx' | 'pptx', path: string) => {
        const result = office(kind, path);
        if (!result) python = false;
        return result;
      };

      const word = await exportAs('export.word');
      expect(word.name).toMatch(/\.docx$/);
      const wordXml = Buffer.from(unzipSync(new Uint8Array(word.bytes))['word/document.xml']!).toString('utf8');
      expect(wordXml).toContain('Memo page 1');
      const docx = opened('docx', word.path);
      if (docx) {
        expect(plain(docx.text)).toContain(pageParagraph(1));
        expect(docx.text).toContain('Memo page 2');
      }

      const excel = await exportAs('export.excel');
      expect(excel.name).toMatch(/\.xlsx$/);
      expect(Object.keys(unzipSync(new Uint8Array(excel.bytes)))).toContain('xl/workbook.xml');
      const xlsx = opened('xlsx', excel.path);
      if (xlsx) {
        expect(xlsx.parts).toBeGreaterThan(0);
        expect(plain(xlsx.text)).toContain(pageParagraph(1));
        expect(xlsx.text).toContain('Memo page 1');
      }

      const powerpoint = await exportAs('export.powerpoint');
      expect(powerpoint.name).toMatch(/\.pptx$/);
      const slides = Object.keys(unzipSync(new Uint8Array(powerpoint.bytes))).filter((part) => /^ppt\/slides\/slide\d+\.xml$/.test(part));
      expect(slides).toHaveLength(total);
      const pptx = opened('pptx', powerpoint.path);
      if (pptx) {
        expect(pptx.parts).toBe(total);
        expect(plain(pptx.text)).toContain(pageParagraph(1));
        expect(pptx.text).toContain('Memo page 1');
      }

      const pictures = await exportAs('export.images', [say(lang, 'export.resolution'), say(lang, 'export.dpi', { dpi: 72 })]);
      const pngs = Object.entries(unzipSync(new Uint8Array(pictures.bytes)));
      expect(pngs).toHaveLength(total);
      for (const [, png] of pngs) expect([...png.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);

      const plainText = await exportAs('export.text');
      expect(plainText.name).toMatch(/\.txt$/);
      const exported = plain(plainText.bytes.toString('utf8'));
      expect(exported).toContain(pageParagraph(1));
      expect(exported).toContain(pageParagraph(SMALL_PAGES));
      expect(exported).toContain('Memo page 2');

      if (!python) {
        test.info().annotations.push({
          type: 'not checked',
          description: 'python-docx, openpyxl or python-pptx is not installed: the exported files were checked as zip parts only (pip install python-docx openpyxl python-pptx)',
        });
      }
    });

    test('e) a Word file and a scanned picture are each made into a PDF, the scan is read with OCR, and search finds its words in the saved file too', async ({
      page,
      stayLocal: _,
    }) => {
      test.setTimeout(420_000);
      const made = (name: string) => expect(pane(page).getByRole('status').first()).toHaveText(say(lang, 'create.done', { name }), { timeout: 120_000 });
      await start(page, lang);

      // From Word.
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: say(lang, 'home.create'), exact: true }).click()]);
      await chooser.setFiles(WORD_FILE);
      await made('report-ar.pdf');
      await expect(status(page, lang)).toContainText(/\d/);
      await expect.poll(() => embedTiles(page)).toBeGreaterThan(0);
      await page.keyboard.press('ControlOrMeta+f');
      expect((await search(page, lang, 'التقرير السنوي')).total).toBeGreaterThan(0);
      const fromWord = await save(page, lang, 'e-from-word.pdf');
      const wordText = (await read(fromWord.path)).text.map(plain);
      expect(wordText.length).toBeGreaterThanOrEqual(2);
      expect(wordText[0]).toContain('التقرير السنوي لمكتبة ورّاق');
      expect(wordText[0]).toContain('The annual report also has an English paragraph.');

      // From a scanned picture, read with OCR as it is made.
      await page.reload();
      await page.locator('.tool-card', { hasText: say(lang, 'tool.create') }).first().click();
      const [pictures] = await Promise.all([page.waitForEvent('filechooser'), action(page, lang, 'create.add').click()]);
      await pictures.setFiles(SCAN_PICTURE);
      await pane(page).getByLabel(say(lang, 'create.ocr')).check();
      await action(page, lang, 'create.go').click();
      // "Text layer added: 1 pages, …": the sentence up to its first number.
      const layerAdded = say(lang, 'ocr.done').split('{')[0]!.trim();
      await expect(pane(page).getByRole('status').last()).toContainText(layerAdded, { timeout: 300_000 });
      await made('scan-invoice.pdf');

      // The scan had no text at all; now a word printed on it is found…
      const printed = 'INV-2026-0042';
      // (Once the page is drawn again with its new layer: Find pressed before that does nothing.)
      await sheetOnScreen(page);
      await page.keyboard.press('ControlOrMeta+f');
      await expect.poll(async () => (await search(page, lang, printed)).total, { timeout: 60_000 }).toBeGreaterThan(0);
      // …and Arabic words of it too.
      const truth = readFileSync(fixture('corpus/arabic/truth/scan-arial-200dpi-bilevel.txt'), 'utf8');
      const arabic = [...new Set(truth.split(/[\s|:،.()—؟]+/).filter((word) => /[؀-ۿ]/.test(word) && word.length >= 3))];

      // Saved: the text layer is in the file, for the engine and for any reader.
      const fromScan = await save(page, lang, 'e-from-scan.pdf');
      const scanText = (await read(fromScan.path)).text.join('\n');
      expect(scanText).toContain(printed);
      expect(arabic.filter((word) => scanText.includes(word)).length / arabic.length).toBeGreaterThan(0.55);

      // Reopened from the saved bytes, search still finds it.
      await page.reload();
      await open(page, fromScan.path);
      await page.keyboard.press('ControlOrMeta+f');
      expect((await search(page, lang, printed)).total).toBeGreaterThan(0);
    });

    test('f) print: the by-pages path is reached once, with a sheet for every page of the file', async ({ page, stayLocal: _ }) => {
      await page.addInitScript(() => {
        localStorage.setItem('warraq.print', JSON.stringify('pages'));
        // The print dialog, counted rather than shown: headless Chrome has none.
        (window as unknown as { printed: number }).printed = 0;
        window.print = () => {
          (window as unknown as { printed: number }).printed += 1;
        };
      });
      await start(page, lang);
      await open(page, FILES.small);
      await page.getByRole('menubar').getByRole('menuitem', { name: say(lang, 'menu.file'), exact: true }).click();
      await page.getByRole('menuitem', { name: say(lang, 'file.print') }).click();
      await expect.poll(() => page.evaluate(() => (window as unknown as { printed: number }).printed), { timeout: 180_000 }).toBe(1);
      await expect(page.locator('.print-sheet img.print-page')).toHaveCount(SMALL_PAGES);

      // What the print dialog is handed, printed to a PDF and read by the engine.
      const printed = await page.pdf({ preferCSSPageSize: true, printBackground: true });
      const path = test.info().outputPath('f-printed.pdf');
      writeFileSync(path, printed);
      const file = await read(path);
      expect(file.pages).toBe(SMALL_PAGES);
      for (const size of file.sizes) {
        expect(Math.abs(size[0] - 595)).toBeLessThanOrEqual(2);
        expect(Math.abs(size[1] - 842)).toBeLessThanOrEqual(2);
      }
      // Each sheet is its page's picture at print resolution, and nothing of the app.
      for (const index of [0, SMALL_PAGES - 1]) {
        const { result } = await callOn<{ images: { pixels: [number, number] }[] }>('images.list', path, { page: index });
        expect(result.images).toHaveLength(1);
        expect(result.images[0]!.pixels[0]).toBeGreaterThan(2400);
      }
      await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
      await expect(page.locator('.print-sheet')).toHaveCount(0);
    });

    test('g) two tabs: edit both, go back and forth, save each; closing one with unsaved work asks, Cancel keeps it, and after a reload recovery offers it', async ({
      page,
      stayLocal: _,
    }) => {
      // Autosave runs every minute: the clock is moved on rather than waited for.
      await page.clock.install();
      await start(page, lang);
      await open(page, FILES.small);
      await page.locator('input[type="file"]').first().setInputFiles(FILES.memo);
      await expect(tabs(page, lang)).toHaveCount(2);
      await expect(tabs(page, lang).nth(1)).toHaveAttribute('aria-selected', 'true');
      await expect(status(page, lang)).toContainText(pageOf(lang, 1, 2));
      await expect.poll(async () => (await embedDocument(page)).pages).toBe(2);

      const rotateAll = async () => {
        await chooseTool(page, lang, 'tool.organize');
        await action(page, lang, 'organize.selectAll').click();
        await action(page, lang, 'organize.rotateRight').click();
        await action(page, lang, 'organize.done').click();
        await expect(status(page, lang)).toContainText(say(lang, 'shell.edited'));
      };
      const deleteFirst = async (left: number) => {
        const grid = page.getByRole('listbox', { name: say(lang, 'organize.grid') });
        await chooseTool(page, lang, 'tool.organize');
        await grid.getByRole('option', { name: say(lang, 'viewer.page', { page: 1 }), exact: true }).click();
        await action(page, lang, 'organize.delete').click();
        await expect(grid.getByRole('option')).toHaveCount(left);
        await action(page, lang, 'organize.done').click();
        await expect(status(page, lang)).toContainText(pageOf(lang, 1, left));
        await expect.poll(async () => (await embedDocument(page)).pages).toBe(left);
      };

      // The memo (second tab): every page turned.
      await rotateAll();
      await expect.poll(async () => (await embedDocument(page)).pages).toBe(2);
      // The report (first tab): its first page deleted.
      await tabs(page, lang).first().click();
      await expect(status(page, lang)).toContainText(pageOf(lang, 1, SMALL_PAGES));
      await expect(status(page, lang)).not.toContainText(say(lang, 'shell.edited'));
      await deleteFirst(SMALL_PAGES - 1);
      // Back and forth: each tab still shows its own file and its own unsaved state.
      await tabs(page, lang).nth(1).click();
      await expect(status(page, lang)).toContainText(pageOf(lang, 1, 2));
      await expect(status(page, lang)).toContainText(say(lang, 'shell.edited'));
      await expect.poll(async () => (await embedDocument(page)).pages).toBe(2);
      await tabs(page, lang).first().click();
      await expect(status(page, lang)).toContainText(pageOf(lang, 1, SMALL_PAGES - 1));
      await expect.poll(async () => (await embedDocument(page)).pages).toBe(SMALL_PAGES - 1);
      await expect(tabs(page, lang).first()).toContainText('•');
      await expect(tabs(page, lang).nth(1)).toContainText('•');

      // Save each from its own tab: each file holds its own work, not the other's.
      const report = await save(page, lang, 'g-report.pdf');
      await expect(tabs(page, lang).first()).not.toContainText('•');
      await tabs(page, lang).nth(1).click();
      await expect(status(page, lang)).toContainText(pageOf(lang, 1, 2));
      await expect.poll(async () => (await embedDocument(page)).pages).toBe(2);
      const memo = await save(page, lang, 'g-memo.pdf');
      await expect(tabs(page, lang).nth(1)).not.toContainText('•');
      const reportFile = await read(report.path);
      expect(reportFile.pages).toBe(SMALL_PAGES - 1);
      expect(plain(reportFile.text[0] ?? '')).toContain(pageParagraph(2));
      expect(reportFile.sizes[0]).toEqual([595, 842]);
      const memoFile = await read(memo.path);
      expect(memoFile.pages).toBe(2);
      expect(memoFile.sizes).toEqual([[842, 595], [842, 595]]);
      expect(plain(memoFile.text[0] ?? '')).toContain('Memo page 1');

      // New work in the memo, not saved; closing its tab asks, and Cancel keeps tab and work.
      await rotateAll();
      await expect(tabs(page, lang).nth(1)).toContainText('•');
      await page.getByRole('button', { name: say(lang, 'tabs.close', { name: 'memo.pdf' }), exact: true }).click();
      const ask = page.getByRole('dialog', { name: say(lang, 'close.unsavedTitle') });
      await expect(ask).toBeVisible();
      await ask.getByRole('button', { name: say(lang, 'confirm.cancel'), exact: true }).click();
      await expect(ask).toBeHidden();
      await expect(tabs(page, lang)).toHaveCount(2);
      await expect(tabs(page, lang).nth(1)).toContainText('•');
      await expect(status(page, lang)).toContainText(say(lang, 'shell.edited'));

      // A minute on, autosave has kept a copy of the unsaved one, and only of it.
      await page.clock.fastForward(65_000);
      const kept = () =>
        page.evaluate(async () =>
          !(await indexedDB.databases()).some((db) => db.name === 'zood-recovery')
            ? []
            : new Promise<string[]>((resolve) => {
                const opening = indexedDB.open('zood-recovery');
                opening.onerror = () => resolve([]);
                opening.onsuccess = () => {
                  const db = opening.result;
                  if (!db.objectStoreNames.contains('entries')) return resolve([]);
                  const all = db.transaction('entries').objectStore('entries').getAll();
                  all.onsuccess = () => resolve((all.result as { value: { name?: string } }[]).map((entry) => entry.value.name ?? ''));
                  all.onerror = () => resolve([]);
                };
              }),
        );
      await expect.poll(kept).toEqual(['memo.pdf']);

      // The app goes away and comes back: recovery offers the memo, and brings it back unsaved.
      await page.reload();
      const banner = page.locator('.banner-recovery');
      await expect(banner).toBeVisible();
      await expect(banner).toContainText('memo');
      await banner.getByRole('button', { name: say(lang, 'recovery.restore'), exact: true }).click();
      const restored = tabs(page, lang).filter({ hasText: 'memo' });
      await expect(restored).toHaveCount(1);
      await expect(restored).toContainText('•');
      await restored.click();
      await expect(status(page, lang)).toContainText(pageOf(lang, 1, 2));
      await expect.poll(async () => (await embedDocument(page)).pages).toBe(2);
      // What comes back is the work that was not saved: both pages turned twice, so upside down and upright in size.
      const recovered = await save(page, lang, 'g-recovered.pdf');
      const recoveredFile = await read(recovered.path);
      expect(recoveredFile.pages).toBe(2);
      expect(recoveredFile.sizes).toEqual([[595, 842], [595, 842]]);
      expect(recovered.bytes.equals(readFileSync(FILES.memo)), 'not the file as first opened').toBe(false);
    });
  });
}
