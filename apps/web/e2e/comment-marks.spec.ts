import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { INVOICE, showWholePage, test } from './helpers';
import { textOf } from './pdfBytes';
import { ENGLISH, changed, click, drag, dragAcross, draw, expectPart, lineOf, marksOn, press, save, start, tool, viewer, words } from './markProof';
import type { Lang } from './markProof';

/**
 * The Comment tool's marks, each made as a person makes it, saved, opened
 * again and looked at: highlight, underline, strike out, sticky note,
 * rectangle and arrow. None had a test of any kind before (bug list, H20).
 */

/** PDF's annotation kinds, by PDFium's numbers. */
const NOTE = 1;
const LINE = 4;
const SQUARE = 5;

const FILES: Record<Lang, { file: string; line: string; other: string }> = {
  en: { file: ENGLISH, line: 'Purchase order', other: 'Supplier' },
  ar: { file: INVOICE, line: 'العميل', other: 'فاتورة' },
};

const MARKUPS = [
  { key: 'action.highlight', type: 9, name: 'highlight' },
  { key: 'action.underline', type: 10, name: 'underline' },
  { key: 'action.strikeout', type: 12, name: 'strike out' },
] as const;

const kinds = async (page: Page) => (await marksOn(page)).map((mark) => mark.type);
/** A markup's own button in the small menu that a selected mark shows. */
const bin = (page: Page, lang: Lang) => viewer(page).getByRole('button', { name: lang === 'ar' ? /حذف/ : 'Delete selected annotation' }).last();

for (const lang of ['en', 'ar'] as const) {
  const { file, line: needle } = FILES[lang];
  const said = lang === 'ar' ? 'Arabic' : 'English';

  for (const { key, type, name } of MARKUPS) {
    test(`${name}, ${said}: the line dragged over is marked in the saved file, and comes off again`, async ({ page, stayLocal: _ }) => {
      const line = await lineOf(file, needle);
      await start(page, lang, file);
      await tool(page, lang, 'tool.comment');
      await press(page, lang, key);
      await dragAcross(page, lang, line);
      await expect.poll(() => kinds(page)).toEqual([type]);
      expectPart((await marksOn(page))[0]!.part, line, 0.02, 'the mark on screen');

      const saved = await save(page, `mark-${type}-${lang}`);
      // Another engine draws it: colour on that line, and nowhere else on the page.
      const seen = changed(await draw(file), await draw(saved));
      expect(seen, 'the mark is drawn in the saved file').not.toBeNull();
      expect(seen!.pixels).toBeGreaterThan(150);
      expect(seen!.part.width, 'as long as the line').toBeGreaterThan(line.width * 0.8);
      expect(seen!.part.y).toBeGreaterThan(line.y - 0.02);
      expect(seen!.part.y + seen!.part.height).toBeLessThan(line.y + line.height + 0.02);
      // The words under it are still words, as they were.
      expect(await textOf(saved)).toBe(await textOf(file));

      // Opened again, it is a mark that can be chosen and taken off.
      await start(page, lang, saved);
      await expect.poll(() => kinds(page)).toEqual([type]);
      expectPart((await marksOn(page))[0]!.part, line, 0.02, 'the mark read from the file');
      await tool(page, lang, 'tool.comment');
      await click(page, [line.x + line.width / 2, line.y + line.height / 2]);
      await bin(page, lang).click();
      await expect.poll(() => kinds(page)).toEqual([]);
      const cleaned = await save(page, `mark-${type}-${lang}-off`);
      expect(changed(await draw(file), await draw(cleaned)), 'the page is as it was before the mark').toBeNull();
    });
  }

  test(`sticky note, ${said}: what is written in it is in the saved file, and is read and changed after opening it again`, async ({ page, stayLocal: _ }) => {
    const text = lang === 'ar' ? 'راجع السعر قبل الاعتماد' : 'Check the price before approval';
    const reply = lang === 'ar' ? 'تمت المراجعة' : 'Checked today';
    await start(page, lang, file);
    await showWholePage(page);
    await tool(page, lang, 'tool.comment');
    await press(page, lang, 'action.note');
    await click(page, [0.5, 0.75]);
    await expect.poll(() => kinds(page)).toEqual([NOTE]);
    await viewer(page).getByRole('button', { name: lang === 'ar' ? 'تعليق' : 'Comment', exact: true }).last().click();
    const box = viewer(page).getByPlaceholder(lang === 'ar' ? /تعليق/ : 'Add comment...');
    await box.click();
    await page.keyboard.type(text);
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await marksOn(page))[0]?.contents).toBe(text);

    const saved = await save(page, `note-${lang}`);
    const seen = changed(await draw(file), await draw(saved));
    expect(seen, 'the note\'s picture is on the saved page').not.toBeNull();
    expectPart(seen!.part, (await marksOn(page))[0]!.part, 0.02, 'the note');

    await start(page, lang, saved);
    await showWholePage(page);
    await expect.poll(async () => (await marksOn(page)).map((mark) => mark.contents)).toEqual([text]);
    await tool(page, lang, 'tool.comment');
    const note = (await marksOn(page))[0]!.part;
    await click(page, [note.x + note.width / 2, note.y + note.height / 2]);
    await viewer(page).getByRole('button', { name: lang === 'ar' ? 'تعليق' : 'Comment', exact: true }).last().click();
    await expect(viewer(page).getByText(text)).toBeVisible();
    // An answer under it, as two people reviewing a file do.
    await viewer(page).getByPlaceholder(lang === 'ar' ? /رد/ : /reply/i).click();
    await page.keyboard.type(reply);
    await page.keyboard.press('Enter');
    await expect(viewer(page).getByText(reply)).toBeVisible();
    const answered = await save(page, `note-${lang}-answered`);
    await start(page, lang, answered);
    await expect.poll(async () => (await marksOn(page)).map((mark) => mark.contents).sort()).toEqual([text, reply].sort());
  });
}

test('words chosen first and then Highlight pressed: those words are marked', async ({ page, stayLocal: _ }) => {
  const line = await lineOf(ENGLISH, 'Purchase order');
  await start(page, 'en', ENGLISH);
  await tool(page, 'en', 'tool.comment');
  await dragAcross(page, 'en', line);
  await page.locator('.pane-end').getByRole('button', { name: words('en', 'action.highlight'), exact: true }).click();
  await expect.poll(() => kinds(page)).toEqual([9]);
  expectPart((await marksOn(page))[0]!.part, line, 0.02, 'the mark');
});

test('rectangle: drawn where it was dragged, saved there, and still there when opened again', async ({ page, stayLocal: _ }) => {
  await start(page, 'en', ENGLISH);
  await tool(page, 'en', 'tool.comment');
  await press(page, 'en', 'action.rectangle');
  await drag(page, [0.3, 0.6], [0.7, 0.75]);
  await expect.poll(() => kinds(page)).toEqual([SQUARE]);
  const wanted = { x: 0.3, y: 0.6, width: 0.4, height: 0.15 };
  expectPart((await marksOn(page))[0]!.part, wanted, 0.012, 'on screen');
  const saved = await save(page, 'rectangle');
  const seen = changed(await draw(ENGLISH), await draw(saved));
  expect(seen).not.toBeNull();
  expectPart(seen!.part, wanted, 0.012, 'in the saved file');
  await start(page, 'en', saved);
  await expect.poll(() => kinds(page)).toEqual([SQUARE]);
  expectPart((await marksOn(page))[0]!.part, wanted, 0.012, 'opened again');
});

test('arrow: points the way it was drawn, in the saved file too', async ({ page, stayLocal: _ }) => {
  await start(page, 'en', ENGLISH);
  await tool(page, 'en', 'tool.comment');
  await press(page, 'en', 'action.arrow');
  await drag(page, [0.3, 0.6], [0.7, 0.75]);
  await expect.poll(() => kinds(page)).toEqual([LINE]);
  const saved = await save(page, 'arrow');
  const seen = changed(await draw(ENGLISH), await draw(saved));
  expect(seen).not.toBeNull();
  await start(page, 'en', saved);
  await expect.poll(() => kinds(page)).toEqual([LINE]);
  const [arrow] = await marksOn(page);
  const [from, to] = arrow!.ends!;
  expect(Math.hypot(from[0] - 0.3, from[1] - 0.6), `starts at ${from.join(', ')}`).toBeLessThan(0.012);
  expect(Math.hypot(to[0] - 0.7, to[1] - 0.75), `ends at ${to.join(', ')}`).toBeLessThan(0.012);
  expect(arrow!.tips![0], 'nothing at the end it was drawn from').toBe(0);
  expect(arrow!.tips![1], 'a head where it points').not.toBe(0);
  // The head is drawn, not only written down: more ink near its point than near its start.
  const [plain, marked] = [await draw(ENGLISH), await draw(saved)];
  const near = (x: number, y: number) => {
    let n = 0;
    for (let dy = -24; dy <= 24; dy += 1) {
      for (let dx = -24; dx <= 24; dx += 1) {
        const at = ((Math.round(y * marked.height) + dy) * marked.width + Math.round(x * marked.width) + dx) * 4;
        if (Math.abs((marked.rgba[at + 1] ?? 0) - (plain.rgba[at + 1] ?? 0)) > 60) n += 1;
      }
    }
    return n;
  };
  expect(near(0.7, 0.75)).toBeGreaterThan(near(0.3, 0.6) * 1.3);
});
