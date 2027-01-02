import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';
import { PRESENTATION, WORDPROCESSING, validate } from '../../../packages/ui/src/export/ooxml.testing';
import { chooseTool, documentStatus, openPdf, test } from './helpers';

/**
 * Fonts and tables through a conversion, both ways, in the real app: the
 * made-up files of `tests/fixtures/convert-quality` (its `make_fixtures.py`
 * says what each holds). The owner's complaint was that tables came out
 * wrong and that PowerPoint to PDF and back "is not configuring the font":
 * a deck's fonts were not read at all, and a PDF's text always became Arial
 * regular in loose boxes. `docs/testing/conversion-scores.md` has the scores.
 */
const fixture = (name: string) => fileURLToPath(new URL(`../../../tests/fixtures/convert-quality/${name}`, import.meta.url));

const panel = (page: Page) => page.locator('.pane-end');
const status = (page: Page) => panel(page).getByRole('status').first();

/** Create PDF on the home screen, as a person does; the new PDF opens. */
async function createFromHome(page: Page, name: string): Promise<void> {
  await page.goto('/');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Create PDF…' }).click()]);
  await chooser.setFiles([fixture(name)]);
  await expect(status(page)).toHaveText(/^Made “.+\.pdf”\.$/, { timeout: 90_000 });
  await expect(documentStatus(page)).toContainText(/Page 1 of \d+/, { timeout: 30_000 });
}

async function exportAs(page: Page, format: string, how?: string): Promise<Record<string, Uint8Array>> {
  await chooseTool(page, 'Export');
  await panel(page).getByRole('radio', { name: format, exact: true }).check();
  if (how) await panel(page).getByRole('combobox', { name: format.startsWith('Word') ? 'Word' : 'Slides' }).selectOption({ label: how });
  const [download] = await Promise.all([page.waitForEvent('download'), panel(page).getByRole('button', { name: 'Export', exact: true }).click()]);
  const name = download.suggestedFilename();
  const path = `test-results/quality-${name}`;
  await download.saveAs(path);
  await expect(panel(page).getByRole('status')).toHaveText(`Exported “${name}”.`, { timeout: 90_000 });
  return unzipSync(new Uint8Array(readFileSync(path)));
}

/** The properties of the run that holds `words`, in a slide or a Word document. */
const slideRun = (xml: string, words: string) => new RegExp(`<a:rPr ([^>]*)>((?:(?!</a:rPr>).)*)</a:rPr><a:t>[^<]*${words}`).exec(xml);

test.describe('Fonts and tables survive a conversion', () => {
  test.setTimeout(240_000);

  test('PowerPoint to PDF and back: each text in a face of its kind, bold and italic kept, tables as tables', async ({ page, stayLocal: _ }) => {
    await createFromHome(page, 'deck-fonts.pptx');
    await expect(documentStatus(page)).toContainText('of 4');
    // The PDF that was made, read back as a presentation: its runs name the
    // faces the PDF was set in. Before, all of it was the book face (Amiri).
    const files = await exportAs(page, 'PowerPoint (.pptx)');
    for (const [path, bytes] of Object.entries(files)) {
      if (/\.(xml|rels)$/.test(path)) expect(validate(strFromU8(bytes), PRESENTATION), path).toEqual([]);
    }
    const slide = (n: number) => strFromU8(files[`ppt/slides/slide${n}.xml`]!);
    // The theme's heading face (Georgia) is a book face; its body face (Verdana) a sans.
    expect(slideRun(slide(1), 'Quarterly Review')![2]).toContain('<a:latin typeface="Amiri"/>');
    expect(slideRun(slide(1), 'Revenue grew in every region')![2]).toContain('<a:latin typeface="Inter"/>');
    expect(slideRun(slide(1), 'Revenue grew in every region')![1]).toContain('sz="3200"');
    // Named faces: Times New Roman is a book face, at 32 points, bold, in its red.
    const heading = slideRun(slide(2), 'Times heading at thirty-two')!;
    expect(heading[1]).toContain('sz="3200"');
    expect(heading[2]).toContain('<a:latin typeface="Amiri"/>');
    expect(heading[2]).toMatch(/<a:srgbClr val="C[0-9A-F]3[0-9A-F]2[0-9A-F]"\/>/);
    // Arabic: Sakkal Majalla is a book face, Tahoma a sans; both right to left.
    expect(slideRun(slide(2), 'عنوان بخط')![2]).toContain('<a:cs typeface="Amiri"/>');
    expect(slideRun(slide(2), 'فقرة عربية بخط')![2]).toContain('<a:cs typeface="Cairo"/>');
    expect(slideRun(slide(2), 'فقرة عربية بخط')![1]).toContain('lang="ar-SA"');
    expect(slideRun(slide(3), 'ارتفعت الإيرادات')![2]).toContain('<a:cs typeface="Cairo"/>');
    // The slide's two tables are tables again, four rows and three, three columns each, the Arabic one right to left.
    const tables = slide(4).match(/<a:tbl>.*?<\/a:tbl>/g)!;
    expect(tables).toHaveLength(2);
    expect(tables[0]!.match(/<a:tr /g)).toHaveLength(4);
    expect(tables[0]!.match(/<a:gridCol /g)).toHaveLength(3);
    expect(tables[0]).toContain('<a:t>1,250,000.50</a:t>');
    expect(tables[1]!.match(/<a:tr /g)).toHaveLength(3);
    expect(tables[1]).toContain('<a:tblPr rtl="1"/>');
    expect(slideRun(tables[0]!, 'Riyadh')![2]).toContain('<a:latin typeface="Inter"/>');
  });

  test('a PDF from another program to PowerPoint: its own font names, weights and sizes', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openPdf(page, fixture('deck-fonts.pdf'));
    const files = await exportAs(page, 'PowerPoint (.pptx)');
    const slide = (n: number) => strFromU8(files[`ppt/slides/slide${n}.xml`]!);
    // LibreOffice set the deck in Liberation Serif, Sans and Mono, Amiri and Noto Sans Arabic.
    expect(slideRun(slide(1), 'Quarterly Review')![2]).toContain('<a:latin typeface="Liberation Serif"/>');
    const bullet = slideRun(slide(1), 'Revenue grew in every region')!;
    expect(bullet[2]).toContain('<a:latin typeface="Liberation Sans"/>');
    // 32 points, not the title's 44 it used to take from the editor's block.
    expect(bullet[1]).toContain('sz="3200"');
    expect(slideRun(slide(1), 'Second level, bold and italic')![1]).toMatch(/sz="2800" b="1" i="1"/);
    const heading = slideRun(slide(2), 'Times heading at thirty-two')!;
    expect(heading[1]).toMatch(/sz="3200" b="1"/);
    expect(heading[2]).toContain('<a:latin typeface="Liberation Serif"/>');
    expect(slideRun(slide(2), 'Courier body at eighteen')![2]).toContain('<a:latin typeface="Liberation Mono"/>');
    const arabic = slideRun(slide(2), 'عنوان بخط')!;
    expect(arabic[1]).toMatch(/lang="ar-SA" sz="3000" b="1"/);
    expect(arabic[2]).toContain('<a:cs typeface="Amiri"/>');
    expect(slideRun(slide(2), 'فقرة عربية بخط')![2]).toContain('<a:cs typeface="Noto Sans Arabic"/>');
    expect(slide(4).match(/<a:tbl>/g)).toHaveLength(2);
  });

  test('a Word document’s tables to PDF and back: merged cells, header, right to left, the table inside a cell', async ({ page, stayLocal: _ }) => {
    await createFromHome(page, 'doc-tables.docx');
    const files = await exportAs(page, 'Word (.docx)');
    for (const [path, bytes] of Object.entries(files)) {
      if (/\.(xml|rels)$/.test(path)) expect(validate(strFromU8(bytes), WORDPROCESSING), path).toEqual([]);
    }
    const xml = strFromU8(files['word/document.xml']!);
    const tables = xml.match(/<w:tbl>.*?<\/w:tbl>/g)!;
    const rows = (table: string) => table.match(/<w:tr>|<w:tr /g)!.length;
    const withText = (words: string) => tables.find((table) => table.includes(words))!;
    // Header, three branches and the total; "Central" down two rows, "Total" across three columns.
    const merged = withText('Qassim');
    expect(rows(merged)).toBe(5);
    expect(merged).toContain('<w:vMerge w:val="restart"/>');
    expect(merged).toMatch(/<w:gridSpan w:val="3"\/>/);
    // The header's white text on navy is still white (it was drawn black on navy).
    expect(merged).toMatch(/<w:color w:val="F[0-9A-F]F[0-9A-F]F[0-9A-F]"\/>(?:(?!<\/w:r>).)*Region/);
    // The right-to-left table is one, its first column on the right.
    const rtl = withText('الدمام');
    expect(rtl).toContain('<w:bidiVisual/>');
    expect(rows(rtl)).toBe(4);
    // The table inside a cell: two rows of two cells beside the outer cell, not four lines in one cell.
    const nested = withText('Inner A1');
    expect(rows(nested)).toBe(2);
    expect(nested).toMatch(/Inner A1(?:(?!<\/w:tr>).)*Inner B1/);
    expect(nested).not.toMatch(/Inner A1(?:(?!<\/w:tr>).)*Inner A2/);
    // The long table: every row, on the pages it runs over.
    expect(xml).toContain('Item number 60');
  });

  test('a PDF’s tables to Excel: one sheet row for each row, merged cells merged, numbers as numbers', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openPdf(page, fixture('doc-tables.pdf'));
    const files = await exportAs(page, 'Excel (.xlsx)');
    const first = strFromU8(files['xl/worksheets/sheet1.xml']!);
    expect(first).toMatch(/<mergeCell ref="A\d+:A\d+"\/>/);
    expect(first).toMatch(/<mergeCell ref="A\d+:C\d+"\/>/);
    expect(first).toMatch(/<v>1250000\.5<\/v>/);
    expect(first).toMatch(/<v>2541300\.5<\/v>/);
    // The table that runs over two pages is one table on one sheet, its repeated header once.
    const second = strFromU8(files['xl/worksheets/sheet2.xml']!);
    expect(second.match(/>Amount</g)).toHaveLength(1);
    expect(second).toContain('Item number 60');
    expect(second).toMatch(/<v>8235<\/v>/);
    expect(files['xl/worksheets/sheet3.xml']).toBeUndefined();
  });

  for (const choice of ['Keep the layout', 'Text only, flowing']) {
    test(`a PDF saved from a website to Word, “${choice}”: a heading the browser made bold itself stays bold`, async ({ page, stayLocal: _ }) => {
      await page.goto('/');
      await openPdf(page, fileURLToPath(new URL('../../../tests/fixtures/edit/web-table.pdf', import.meta.url)));
      const xml = strFromU8((await exportAs(page, 'Word (.docx)', choice))['word/document.xml']!);
      const bold = (words: string) => new RegExp(`<w:r><w:rPr>((?:(?!</w:rPr>).)*)</w:rPr><w:t[^>]*>${words}</w:t>`).exec(xml)?.[1]?.includes('<w:b/>');
      expect(['Price', 'السعر', 'الصنف', 'طاولات', '12'].map((words) => [words, bold(words)])).toEqual([
        ['Price', true], ['السعر', true], ['الصنف', true], ['طاولات', false], ['12', false],
      ]);
    });
  }

  for (const [format, choice, part, schema] of [
    ['Word (.docx)', 'Keep the layout', 'word/document.xml', WORDPROCESSING],
    ['Word (.docx)', 'Text only, flowing', 'word/document.xml', WORDPROCESSING],
    ['PowerPoint (.pptx)', 'Text only', 'ppt/slides/slide1.xml', PRESENTATION],
  ] as const) {
    test(`a PDF to ${format}, “${choice}”: a bold, a red and a raised word inside a paragraph stay so, and a table its shades`, async ({ page, stayLocal: _ }) => {
      await page.goto('/');
      await openPdf(page, fixture('mixed-looks.pdf'));
      const files = await exportAs(page, format, choice);
      for (const [path, bytes] of Object.entries(files)) {
        if (/\.(xml|rels)$/.test(path)) expect(validate(strFromU8(bytes), schema), path).toEqual([]);
      }
      const xml = strFromU8(files[part]!);
      const word = schema === WORDPROCESSING;
      /** What the run of exactly these words is set in. */
      const run = (words: string) => new RegExp(word ? `<w:r><w:rPr>((?:(?!</w:rPr>).)*)</w:rPr>(?:<w:br/>)?<w:t[^>]*>\\s?${words}\\s?</w:t>` : `(<a:rPr (?:(?!</a:rPr>).)*)</a:rPr><a:t>\\s?${words}\\s?</a:t>`).exec(xml)?.[1];
      const [bold, red] = word ? ['<w:b/>', '<w:color w:val="C00000"/>'] : [' b="1"', '<a:srgbClr val="C00000"/>'];
      expect(run('heavy words')).toContain(bold);
      expect(run('leaning words')).not.toContain(bold);
      expect(run('كلام عريض')).toContain(bold);
      expect(run('كلام أحمر')).toContain(red);
      expect(run('2')).toContain(word ? '<w:vertAlign w:val="superscript"/>' : ' baseline="30000"');
      const table = (word ? /<w:tbl>.*<\/w:tbl>/ : /<a:tbl>.*<\/a:tbl>/).exec(xml)![0];
      expect(table).toContain(red);
      // With the page's picture behind the table, the picture has the shades.
      if (choice !== 'Keep the layout') expect(table).toMatch(word ? /<w:shd w:val="clear" w:color="auto" w:fill="1F4E7[89]"\/>/ : /<a:solidFill><a:srgbClr val="1F4E7[89]"\/><\/a:solidFill><\/a:tcPr>/);
    });

    test(`a PDF to ${format}, “${choice}”: underlined and crossed-out words keep their line, and a line to write on is none`, async ({ page, stayLocal: _ }) => {
      await page.goto('/');
      await openPdf(page, fixture('lined-words.pdf'));
      const files = await exportAs(page, format, choice);
      expect(validate(strFromU8(files[part]!), schema)).toEqual([]);
      const xml = strFromU8(files[part]!);
      const word = schema === WORDPROCESSING;
      const run = (words: string) => new RegExp(word ? `<w:r><w:rPr>((?:(?!</w:rPr>).)*)</w:rPr>(?:<w:br/>)?<w:t[^>]*>\\s?${words}` : `(<a:rPr (?:(?!</a:rPr>).)*)</a:rPr><a:t>\\s?${words}`).exec(xml)?.[1] ?? '';
      const [under, through] = word ? ['<w:u w:val="single"/>', '<w:strike/>'] : [' u="sng"', ' strike="sngStrike"'];
      for (const words of ['Terms of the visit', 'Thursday noon', 'الخميس ظهرا', '750']) expect(run(words), words).toContain(under);
      for (const words of ['Friday', 'الجمعة', '900']) expect(run(words), words).toContain(through);
      for (const words of ['Name: Ahmed', 'Old fee']) expect(run(words), words).not.toContain(under);
    });
  }
});
