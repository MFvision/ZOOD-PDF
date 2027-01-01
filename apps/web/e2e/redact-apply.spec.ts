import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { chooseTool, corpus, documentStatus, embedTiles, openPdf, pageBox, pendingRedactions, test, useAction } from './helpers';
import { readable, textOf } from './pdfBytes';

/**
 * What Apply redactions does to a file (bug list, L68 and L76, 2027-01-01).
 * PDFium used to do it in the page view. Words drawn anywhere but on the page
 * itself stayed in the file, and a page it did not understand whole was
 * written again without what it had not: the blue ground of an InDesign page
 * turned black with one letter redacted. Warraq's core does it now.
 */
const fixture = (path: string) => fileURLToPath(new URL(`../../../tests/fixtures/${path}`, import.meta.url));
/** A word in each place one can hide, all under one box (make_hidden_words.py). */
const HIDDEN = fixture('redact/hidden-words.pdf');
const HIDING = [
  ...['Maskword', 'Tileword', 'imagemaskword', 'Actualword', 'Shownword', 'Layerword', 'Unseenword', 'Deepword', 'Statefont'],
  ...['Structword', 'Altword', 'Titleword', 'Annotword', 'Fieldword', 'linkword', 'Privateword'],
];
/** Titles with running colours, as Chrome writes them (make_gradient_titles.cjs). */
const TITLES = fixture('redact/gradient-titles.pdf');
/** A heading that is a bookmark and the file's title too (make_bookmarked.py). */
const BOOKMARKED = fixture('redact/bookmarked.pdf');
const CONTRACT = fixture('redact/contract.pdf');
/** From InDesign: white words on a blue page, colours in spot inks. */
const INDESIGN = corpus('realworld/B_wmf_welcome_to_wikipedia_arabic_indesign_cs5_p1-5.pdf');
const LOCKED = corpus('generated/variant-encrypted-aes256.pdf');

const panel = (page: Page) => page.locator('.pane-end');
const apply = (page: Page) => panel(page).getByRole('button', { name: 'Apply redactions', exact: true });
const saveButton = (page: Page) => page.getByRole('toolbar').getByRole('button', { name: 'Save' });

async function mark(page: Page, words: string, times: number): Promise<void> {
  const before = await pendingRedactions(page);
  await panel(page).getByLabel('Words to find').fill(words);
  await panel(page).getByRole('button', { name: 'Find', exact: true }).click();
  await panel(page).getByRole('button', { name: `Mark selected (${times})` }).click();
  await expect.poll(() => pendingRedactions(page)).toBe(before + times);
}

async function applied(page: Page): Promise<void> {
  await apply(page).click();
  await expect.poll(() => pendingRedactions(page)).toBe(0);
}

async function save(page: Page, to: string): Promise<string> {
  const [download] = await Promise.all([page.waitForEvent('download'), saveButton(page).click()]);
  await download.saveAs(to);
  return to;
}

/** An area drawn by hand, in points from the page's top-left, on a page `width` points wide. */
async function drawArea(page: Page, width: number, [x, y, w, h]: [number, number, number, number]): Promise<void> {
  const before = await pendingRedactions(page);
  await useAction(page, 'Mark an area');
  const box = await pageBox(page);
  const scale = box.width / width;
  await page.mouse.move(box.x + x * scale, box.y + y * scale);
  await page.mouse.down();
  await page.mouse.move(box.x + (x + w / 2) * scale, box.y + (y + h / 2) * scale, { steps: 4 });
  await page.mouse.move(box.x + (x + w) * scale, box.y + (y + h) * scale, { steps: 4 });
  await page.mouse.up();
  await expect.poll(() => pendingRedactions(page)).toBe(before + 1);
}

/** The colour the view shows at a point of the page. */
async function shown(page: Page, width: number, x: number, y: number): Promise<number[]> {
  const box = await pageBox(page);
  const scale = box.width / width;
  const png = await page.screenshot({ clip: { x: box.x + x * scale, y: box.y + y * scale, width: 2, height: 2 } });
  return page.evaluate(async (bytes) => {
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }));
    const context = new OffscreenCanvas(2, 2).getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
  }, [...png]);
}

/** How many glyphs a file's streams show, wherever: on the page, or in a mask it is painted through. */
function glyphs(path: string): number {
  let count = 0;
  for (const [, shown] of readable(readFileSync(path)).matchAll(/(\[[^\]]*\]|\((?:\\.|[^\\()])*\)|<[0-9A-Fa-f]+>)\s*T[jJ]/gs)) {
    for (const [string] of shown!.matchAll(/\((?:\\.|[^\\()])*\)|<[0-9A-Fa-f]+>/gs)) {
      if (string.startsWith('<')) count += (string.length - 2) / 2;
      else count += string.slice(1, -1).replace(/\\(?:[0-7]{1,3}|.)/gs, '.').length;
    }
  }
  return count;
}

test.describe('Apply redactions', () => {
  test('no word under a mark stays anywhere in the file, and the page is drawn as it was', async ({ page, stayLocal: _ }, info) => {
    for (const word of HIDING) expect(readable(readFileSync(HIDDEN)), word).toContain(word);
    await page.goto('/');
    await openPdf(page, HIDDEN);
    await chooseTool(page, 'Redact');
    await drawArea(page, 612, [50, 60, 400, 300]);
    await applied(page);
    // Said until it is closed: it cannot be undone.
    const said = page.locator('.banner', { hasText: 'taken off' });
    await expect(said).toContainText('Comments taken off with the words, because they were under a mark: 1.');
    await expect(said).toContainText('Form fields taken off with the words, because they were under a mark: 1.');
    await page.screenshot({ path: info.outputPath('said.png') });
    const unsaved = 'Your original file and its earlier versions still have them until you save.';
    await expect(said).toContainText(unsaved);
    const raw = readable(readFileSync(await save(page, info.outputPath('saved.pdf'))));
    await expect(said).not.toContainText(unsaved);
    await said.getByRole('button').click();
    await expect(said).toHaveCount(0);
    for (const word of HIDING) expect(raw, word).not.toContain(word);
    for (const kept of ['Keepone', 'Keeptwo']) expect(raw).toContain(kept);
  });

  test('a bookmark and a title that still say the words are told of, until they are taken out', async ({ page, stayLocal: _ }, info) => {
    await page.goto('/');
    await openPdf(page, BOOKMARKED);
    await chooseTool(page, 'Redact');
    const said = page.locator('.banner', { hasText: 'still show' });
    await mark(page, 'Keep this line', 1);
    await applied(page);
    await expect(said).toHaveCount(0);
    await mark(page, 'Omar Saleh', 1);
    await applied(page);
    await expect(said).toContainText('Bookmarks that still show words you redacted: 1.');
    await expect(said).toContainText("The document's properties (such as its title or author) still show words you redacted.");
    await expect(said).toContainText('use Remove hidden information in Redact.');
    await page.screenshot({ path: info.outputPath('said.png') });
    expect(readable(readFileSync(await save(page, info.outputPath('told.pdf'))))).toContain('Omar Saleh');
    // As it says: taken out there, nothing is left to tell, nor in the file.
    await panel(page).getByRole('button', { name: 'Check the file' }).click();
    const report = panel(page).getByRole('group', { name: 'The file carries' });
    for (const kind of ['Bookmarks', 'Document properties and metadata']) await report.getByLabel(kind, { exact: false }).check();
    await panel(page).getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(said).toHaveCount(0);
    expect(readable(readFileSync(await save(page, info.outputPath('clean.pdf'))))).not.toContain('Omar');
  });

  for (const words of ['Grow with confidence', 'Annual review', 'تقرير الأداء السنوي']) {
    test(`a title with running colours goes, the others stay: ${words}`, async ({ page, stayLocal: _ }, info) => {
      await page.goto('/');
      await openPdf(page, TITLES);
      await chooseTool(page, 'Redact');
      await mark(page, words, 1);
      await applied(page);
      const saved = await save(page, info.outputPath('saved.pdf'));
      const text = await textOf(saved);
      expect(text).not.toContain(words);
      for (const other of ['Grow with confidence', 'Annual review', 'تقرير الأداء السنوي', 'A title with a soft shadow']) {
        if (other !== words) expect(text).toContain(other);
      }
      // A title is in the file twice: on the page, in no strength, and in the
      // mask its colours are painted through. Of this one, neither is left.
      const letters = words.replace(/ /g, '').length;
      expect(glyphs(TITLES) - glyphs(saved)).toBeGreaterThanOrEqual(2 * letters);
    });
  }

  test('the rest of a page from InDesign looks as it did', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openPdf(page, INDESIGN);
    await chooseTool(page, 'Redact');
    await mark(page, 'مطالعة', 1);
    const at: [number, number] = [40, 400];
    const before = await shown(page, 482, ...at);
    expect(before[2], 'the page is blue').toBeGreaterThan(150);
    await applied(page);
    await expect.poll(() => shown(page, 482, ...at)).toEqual(before);
  });

  test('the view stays where it was on the page, at the same zoom', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openPdf(page, CONTRACT);
    await chooseTool(page, 'Redact');
    await mark(page, '0501234567', 1);
    const box = await pageBox(page);
    await page.mouse.move(box.x + box.width / 2, box.y + 200);
    await page.keyboard.down('Control');
    for (let turn = 0; turn < 3; turn += 1) await page.mouse.wheel(0, -120);
    await page.keyboard.up('Control');
    await expect.poll(async () => (await pageBox(page)).width).toBeGreaterThan(box.width * 1.1);
    await page.mouse.wheel(0, 400);
    // Where it rests once the wheel has glided out.
    let before = await pageBox(page);
    await expect.poll(async () => {
      const last = before;
      before = await pageBox(page);
      return Math.abs(before.y - last.y) + Math.abs(before.width - last.width);
    }, { intervals: [300] }).toBe(0);
    expect(before.y).toBeLessThan(box.y - 100);
    await applied(page);
    // Watched for longer than the file takes to settle: it may not move again.
    for (let look = 0; look < 6; look += 1) {
      await page.waitForTimeout(300);
      if (look === 0) continue;
      const after = await pageBox(page);
      expect(Math.abs(after.y - before.y)).toBeLessThan(6);
      expect(Math.abs(after.x - before.x)).toBeLessThan(6);
      expect(Math.abs(after.width - before.width)).toBeLessThan(6);
    }
  });

  for (const [what, file, word, times, kept] of [
    ['comment', corpus('generated/variant-arabic-metadata-outlines-annots.pdf'), 'المتصلة', 3, /\/Highlight/g],
    ['filled field', fixture('forms/rating-filled-row.pdf'), 'score5', 1, /\/Widget/g],
  ] as const) {
    test(`a ${what} beside the word, which it only touches, stays`, async ({ page, stayLocal: _ }, info) => {
      const count = (path: string) => (readable(readFileSync(path)).match(kept) ?? []).length;
      await page.goto('/');
      await openPdf(page, file);
      await chooseTool(page, 'Redact');
      await mark(page, word, times);
      await applied(page);
      await expect(page.locator('.banner', { hasText: 'taken off' })).toHaveCount(0);
      const saved = await save(page, info.outputPath('saved.pdf'));
      expect(count(file)).toBeGreaterThan(0);
      expect(count(saved)).toBe(count(file));
    });
  }

  test('one mark applied beside it, and the other still waits', async ({ page, stayLocal: _ }, info) => {
    await page.goto('/');
    await openPdf(page, CONTRACT);
    await chooseTool(page, 'Redact');
    await mark(page, 'Labs', 1);
    await mark(page, 'Signed', 1);
    // The mark made last is the one chosen, its buttons beside it.
    await page.getByRole('button', { name: 'Apply Redaction', exact: true }).click();
    await expect.poll(() => pendingRedactions(page)).toBe(1);
    const halfway = await save(page, info.outputPath('halfway.pdf'));
    expect(await textOf(halfway)).not.toContain('Signed');
    expect(await textOf(halfway)).toContain('Labs');
    await applied(page);
    const text = await textOf(await save(page, info.outputPath('saved.pdf')));
    for (const gone of ['Signed', 'Labs']) expect(text).not.toContain(gone);
    expect(text).toContain('Keep this line: the rest stays readable.');
  });

  test('Save pressed in the same breath as Apply writes the file without the words', async ({ page, stayLocal: _ }, info) => {
    await page.goto('/');
    await openPdf(page, CONTRACT);
    await chooseTool(page, 'Redact');
    await mark(page, 'Haddad', 2);
    const download = page.waitForEvent('download');
    await apply(page).click();
    await saveButton(page).click();
    await (await download).saveAs(info.outputPath('saved.pdf'));
    const raw = readable(readFileSync(info.outputPath('saved.pdf')));
    expect(raw).not.toMatch(/Haddad|haddad/);
    await expect(documentStatus(page)).not.toContainText('Edited');
  });

  test('a protected file asks for its password as before', async ({ page, stayLocal: _ }, info) => {
    const open = async (file: string) => {
      await page.goto('/');
      await page.locator('input[type="file"]').first().setInputFiles(file);
      const ask = page.getByRole('dialog');
      await ask.getByLabel('Password').fill('warraq');
      await ask.getByRole('button', { name: 'Open' }).click();
      await expect.poll(() => embedTiles(page)).toBeGreaterThan(0);
    };
    await open(LOCKED);
    await chooseTool(page, 'Redact');
    await drawArea(page, 595, [0, 0, 595, 200]);
    await applied(page);
    const saved = await save(page, info.outputPath('saved.pdf'));
    expect(readFileSync(saved).includes('/Encrypt')).toBe(true);
    await open(saved);
  });
});
