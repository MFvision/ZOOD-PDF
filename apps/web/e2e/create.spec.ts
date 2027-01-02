import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { strToU8, zipSync } from 'fflate';
import { chooseTool, documentStatus, test } from './helpers';
import { lettersOf, pagesOf } from './pdfBytes';
import type { Letter } from './pdfBytes';
import { damagedScan } from './quickHost';
import { openQuick } from './quickWindow';

/** A file of `tests/fixtures/create`, Arabic files written by `make_fixtures.py`. */
const fixture = (name: string) => fileURLToPath(new URL(`../../../tests/fixtures/create/${name}`, import.meta.url));

const panel = (page: Page) => page.locator('.pane-end');
const status = (page: Page) => panel(page).getByRole('status').first();
/** The Create PDF card of the home screen's tool gallery. */
const openCreate = (page: Page, name = 'Create PDF') => page.locator('.tool-card', { hasText: name }).first().click();

/** Chooses files with Create PDF on the home screen, as a person does, and waits for the PDF to open. */
async function createFromHome(page: Page, names: string[]): Promise<string> {
  await page.goto('/');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Create PDF…' }).click()]);
  expect(chooser.isMultiple()).toBe(true);
  await chooser.setFiles(names.map(fixture));
  await expect(status(page)).toHaveText(/^Made “.+\.pdf”\.$/, { timeout: 60_000 });
  const made = (await status(page).textContent())!.replace(/^Made “|”\.$/g, '');
  await expect(page.getByRole('toolbar')).toContainText(made.replace(/\.pdf$/, ''));
  await expect(documentStatus(page)).toContainText(/Page 1 of \d+/, { timeout: 30_000 });
  return made;
}

/** How many pages the open document has, as the toolbar says. */
async function pageCount(page: Page): Promise<number> {
  await expect(documentStatus(page)).toContainText(/of \d+/);
  return Number(/of (\d+)/.exec((await documentStatus(page).textContent()) ?? '')?.[1]);
}

/** A page's text as Warraq's own reader has it: the text layer of Edit text. */
async function readBack(page: Page, n = 1): Promise<string> {
  if (n === 1) await chooseTool(page, 'Edit');
  const layer = page.locator(`section[data-page="${n}"] .text-layer`);
  await expect(layer).toBeAttached({ timeout: 30_000 });
  await layer.scrollIntoViewIfNeeded();
  await expect(layer).not.toBeEmpty({ timeout: 30_000 });
  return ((await layer.textContent()) ?? '').replace(/\s+/g, ' ').trim();
}

test.describe('Create PDF makes a PDF of other files, here on this device', () => {
  test.setTimeout(180_000);

  test('the Arabic of a made PDF is read right by Chrome’s own reader, not only by ours', async ({ page, stayLocal: _ }) => {
    // "السلام" was found in Chrome only as "السالم" and "الشركة" in Cairo as
    // "الرشكة": PDFium turns each character round, and one glyph held two.
    const text = 'الشركة السلام ثلاثة لإدارة للأسف شريك مُحَمَّد';
    await page.goto('/');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Create PDF…' }).click()]);
    await chooser.setFiles([{ name: 'words.txt', mimeType: 'text/plain', buffer: Buffer.from(text) }]);
    await expect(status(page)).toHaveText('Made “words.pdf”.', { timeout: 60_000 });
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 60_000 }),
      page.getByRole('toolbar').getByRole('button', { name: 'Save' }).click(),
    ]);
    const path = test.info().outputPath('words.pdf');
    await download.saveAs(path);
    const read = (await pagesOf(path)).map((one) => one.text).join(' ');
    // Two harakat on one letter are the same word in either order.
    for (const word of text.normalize('NFC').split(' ')) expect(read.normalize('NFC').split(/\s+/), read).toContain(word);
  });

  test('a Word document: its Arabic reads back as typed, its landscape section is a page of its own', async ({ page, stayLocal: _ }) => {
    const made = await createFromHome(page, ['report-ar.docx']);
    expect(made).toBe('report-ar.pdf');
    await expect(panel(page)).toContainText('Word');
    expect(await pageCount(page)).toBeGreaterThanOrEqual(2);
    const first = await readBack(page);
    expect(first).toContain('التقرير السنوي لمكتبة ورّاق');
    expect(first).toContain('هذا تقرير عريض ومائل وتحته خط وملوّن مع رابط إلى الموقع.');
    expect(first).toContain('The annual report also has an English paragraph.');
    expect(first).toContain('الصنف');
    expect(first).toContain('مكتبة ورّاق — تقرير داخلي');
    expect(first).toMatch(/صفحة 1 من [2-9]/);
    const last = await readBack(page, await pageCount(page));
    expect(last).toContain('هذه الصفحة عرضية لأن قسمها كذلك.');
  });

  test('an Excel workbook, a PowerPoint deck, a web page, Markdown, text and CSV all come out readable', async ({ page, stayLocal: _ }) => {
    const cases: [string, string[]][] = [
      ['budget-ar.xlsx', ['الميزانية السنوية', 'الرواتب', '125,000.50', '62.5%']],
      ['slides-ar.pptx', ['عرض مكتبة ورّاق', 'تقرير الربع الثالث']],
      ['page-ar.html', ['دليل ورّاق', 'عربي أولًا', 'تحرير النص العربي']],
      ['notes-ar.md', ['ملاحظات ورّاق', 'كلمة عريضة', 'الرياض']],
      ['notes-ar.txt', ['رسالة من ورّاق', 'هذا نص عادي بالعربية.']],
      ['cities-ar.csv', ['المدينة', 'جدة، الساحل', '٥٦٠']],
    ];
    for (const [name, expected] of cases) {
      await createFromHome(page, [name]);
      const text = await readBack(page);
      for (const words of expected) expect(text, `${name}: ${words}`).toContain(words);
    }
    // The page never ran its script, and fetched nothing (stayLocal would fail).
    await createFromHome(page, ['page-ar.html']);
    expect(await readBack(page)).not.toContain('this never runs');
  });

  // Row A32: dates stood at the left, and on an Arabic sheet so did the amounts,
  // and a side the file says was turned round.
  for (const arabic of [false, true]) {
    test(`on ${arabic ? 'an Arabic' : 'an English'} Excel sheet every cell stands on the side Excel gives it`, async ({ page, stayLocal: _ }) => {
      const cells: [string, string, string][] = [
        ['t="inlineStr"><is><t>Invoice</t></is>', 'Invoice', 'left'],
        ['t="inlineStr"><is><t>فاتورة</t></is>', 'فاتورة', 'right'],
        ['t="inlineStr"><is><t>INV 7 فاتورة</t></is>', 'INV 7 فاتورة', 'left'],
        ['><v>1500</v>', '1500', 'right'],
        ['s="1"><v>-2500</v>', '-SAR 2,500', 'right'],
        ['s="2"><v>46085</v>', '04/03/2026', 'right'],
        ['t="b"><v>1</v>', 'TRUE', 'middle'],
        ['s="3"><v>3500</v>', 'SAR 3,500', 'left'],
        ['s="4" t="inlineStr"><is><t>Total</t></is>', 'Total', 'right'],
      ];
      const S = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
      const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
      const part = (id: string, type: string, target: string) => `<Relationship Id="${id}" Type="${R}/${type}" Target="${target}"/>`;
      const rels = (inside: string) => strToU8(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${inside}</Relationships>`);
      const said = (format: number, side: string) => `<xf numFmtId="${format}"><alignment horizontal="${side}"/></xf>`;
      const file = zipSync({
        '_rels/.rels': rels(part('r1', 'officeDocument', 'xl/workbook.xml')),
        'xl/workbook.xml': strToU8(`<workbook xmlns="${S}" xmlns:r="${R}"><sheets><sheet name="1" sheetId="1" r:id="r1"/></sheets></workbook>`),
        'xl/_rels/workbook.xml.rels': rels(part('r1', 'worksheet', 'worksheets/sheet1.xml') + part('r2', 'styles', 'styles.xml')),
        'xl/styles.xml': strToU8(
          `<styleSheet xmlns="${S}"><numFmts><numFmt numFmtId="164" formatCode="&quot;SAR&quot; #,##0"/><numFmt numFmtId="165" formatCode="dd/mm/yyyy"/></numFmts>` +
            `<cellXfs><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="165"/>${said(164, 'left')}${said(0, 'right')}</cellXfs></styleSheet>`,
        ),
        'xl/worksheets/sheet1.xml': strToU8(
          `<worksheet xmlns="${S}">${arabic ? '<sheetViews><sheetView rightToLeft="1" workbookViewId="0"/></sheetViews>' : ''}<cols><col min="1" max="1" width="45"/></cols>` +
            `<sheetData>${cells.map(([cell], k) => `<row r="${k + 1}"><c r="A${k + 1}" ${cell}</c></row>`).join('')}</sheetData></worksheet>`,
        ),
      });
      await page.goto('/');
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Create PDF…' }).click()]);
      await chooser.setFiles([{ name: 'sides.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(file) }]);
      await expect(status(page)).toHaveText('Made “sides.pdf”.', { timeout: 60_000 });
      const [download] = await Promise.all([
        page.waitForEvent('download', { timeout: 60_000 }),
        page.getByRole('toolbar').getByRole('button', { name: 'Save' }).click(),
      ]);
      const path = test.info().outputPath('sides.pdf');
      await download.saveAs(path);
      // The lines of the page from its top, the sheet's name first.
      const lines: { at: number; left: number; right: number }[] = [];
      for (const { left, right, top, bottom } of await lettersOf(path)) {
        const at = (top + bottom) / 2;
        const line = lines.find((one) => Math.abs(one.at - at) < 6);
        if (line) Object.assign(line, { left: Math.min(line.left, left), right: Math.max(line.right, right) });
        else lines.push({ at, left, right });
      }
      const rows = lines.sort((a, b) => b.at - a.at).slice(1);
      expect(rows).toHaveLength(cells.length);
      const from = Math.min(...rows.map((row) => row.left));
      const to = Math.max(...rows.map((row) => row.right));
      const sides = rows.map((row, k) => {
        const [before, after] = [row.left - from, to - row.right];
        return [cells[k]![1], Math.abs(before - after) < 4 ? 'middle' : before < 4 ? 'left' : after < 4 ? 'right' : `${before} from the left`];
      });
      expect(sides).toEqual(cells.map(([, words, side]) => [words, side]));
    });
  }

  // L236, L237: a tab was one blank, so the two signatures of a contract ran
  // together and a list of contents lost its dots and its numbers' edge; and
  // 10² was set level, read as 102, or in an Arabic line as 210.
  for (const arabic of [false, true]) {
    test(`a Word contract keeps its signatures, contents and powers in place in ${arabic ? 'Arabic' : 'English'}`, async ({ page, stayLocal: _ }) => {
      const words = arabic ? ['الطرف', 'ثاني', 'عمر', 'هدى', 'المقدمة', 'القيمة 10'] : ['First', 'Second', 'Omar', 'Huda', 'Opening', 'Worth 10'];
      const run = (text: string, props = '') =>
        `<w:r><w:rPr>${props}${arabic && !props ? '<w:rtl/>' : ''}</w:rPr>${text.split('\t').map((t) => `<w:t xml:space="preserve">${t}</w:t>`).join('<w:tab/>')}</w:r>`;
      const line = (runs: string, stops = '') => `<w:p><w:pPr>${stops ? `<w:tabs>${stops}</w:tabs>` : ''}${arabic ? '<w:bidi/>' : ''}</w:pPr>${runs}</w:p>`;
      const side = '<w:tab w:val="left" w:pos="5000"/>';
      const edge = '<w:tab w:val="right" w:leader="dot" w:pos="8000"/>';
      const file = zipSync({
        'word/document.xml': strToU8(
          `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>` +
            line(run(`${words[4]}\t7`), edge) +
            line(run(`${words[5]}`) + run('2', '<w:vertAlign w:val="superscript"/>')) +
            line(run(`${words[0]}\t${words[1]}`), side) +
            line(run(`${words[2]}\t${words[3]}`), side) +
            '<w:sectPr><w:pgSz w:w="12000" w:h="16000"/><w:pgMar w:top="1000" w:right="1000" w:bottom="1000" w:left="1000"/></w:sectPr></w:body></w:document>',
        ),
      });
      await page.goto('/');
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Create PDF…' }).click()]);
      await chooser.setFiles([{ name: 'contract.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: Buffer.from(file) }]);
      await expect(status(page)).toHaveText('Made “contract.pdf”.', { timeout: 60_000 });
      const [download] = await Promise.all([
        page.waitForEvent('download', { timeout: 60_000 }),
        page.getByRole('toolbar').getByRole('button', { name: 'Save' }).click(),
      ]);
      const path = test.info().outputPath('contract.pdf');
      await download.saveAs(path);
      // Each line's letters, from the top of the page, as they stand on it.
      const lines: Letter[][] = [];
      for (const letter of (await lettersOf(path)).sort((a, b) => b.bottom - a.bottom)) {
        const last = lines.at(-1);
        // A power stands a little above its line, a dot of a letter under it.
        if (last && last[0]!.bottom - letter.bottom < 12) last.push(letter);
        else lines.push([letter]);
      }
      expect(lines).toHaveLength(4);
      // How far from the side the text starts on: 50 points in, on paper 600 wide.
      const from = (letter: Letter) => (arabic ? 550 - letter.right : letter.left - 50);
      const [contents, worth, ...sides] = lines.map((one) => one.sort((a, b) => from(a) - from(b)));
      const number = contents!.at(-1)!;
      expect(number.char).toBe('7');
      expect(Math.abs(from(number) + (number.right - number.left) - 400)).toBeLessThan(3);
      expect(contents!.filter((one) => one.char === '.').length).toBeGreaterThan(50);
      for (const one of sides) {
        // The first letter after the widest gap.
        const gaps = one.slice(1).map((letter, k) => from(letter) - from(one[k]!));
        const second = one[gaps.indexOf(Math.max(...gaps)) + 1]!;
        expect(Math.abs(from(second) - 250)).toBeLessThan(4);
      }
      const digits = worth!.filter((one) => /[0-9]/.test(one.char)).sort((a, b) => a.left - b.left);
      expect(digits.map((one) => one.char).join('')).toBe('102');
      expect(digits[2]!.bottom).toBeGreaterThan(digits[1]!.bottom + 2);
      expect(digits[2]!.top - digits[2]!.bottom).toBeLessThan((digits[1]!.top - digits[1]!.bottom) * 0.8);
    });
  }

  test('charts on slides are drawn with their words and numbers, and none is reported left out', async ({ page, stayLocal: _ }) => {
    await createFromHome(page, ['charts.pptx']);
    await expect(panel(page)).toContainText('PowerPoint');
    await expect(panel(page)).not.toContainText('left out');
    expect(await pageCount(page)).toBe(8);
    const first = await readBack(page);
    for (const words of ['Sales by quarter', 'Thousand riyals', 'Riyadh', 'Q4', '2,400']) expect(first, words).toContain(words);
    await page.locator('section[data-page="7"]').scrollIntoViewIfNeeded();
    const arabic = await readBack(page, 7);
    for (const words of ['المبيعات الشهرية', 'بآلاف الريالات', 'الرياض']) expect(arabic, words).toContain(words);
  });

  test('pictures in the order listed, a multi-page TIFF each page, on A4', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openCreate(page);
    const add = async (names: string[]) => {
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), panel(page).getByRole('button', { name: 'Add files…' }).click()]);
      await chooser.setFiles(names.map(fixture));
    };
    await add(['photo-rotated.jpg', 'scan-2pages.tiff']);
    await add(['picture.webp', 'picture.gif', 'picture.bmp']);
    const list = panel(page).getByRole('list', { name: 'Files to make into a PDF' }).getByRole('listitem');
    await expect(list).toHaveCount(5);
    // The TIFF first.
    await panel(page).getByRole('button', { name: 'Move scan-2pages.tiff earlier' }).click();
    await expect(list.first()).toContainText('scan-2pages.tiff');
    await panel(page).getByRole('combobox', { name: 'Page size' }).selectOption({ label: 'A4' });
    await panel(page).getByRole('combobox', { name: 'Margin around pictures' }).selectOption({ label: 'Normal' });
    await panel(page).getByRole('button', { name: 'Create PDF', exact: true }).click();
    await expect(status(page)).toHaveText('Made “scan-2pages + 4.pdf”.', { timeout: 60_000 });
    expect(await pageCount(page)).toBe(6);
  });

  test('a scan with a damaged page is made into a PDF of the rest, and named', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openCreate(page);
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), panel(page).getByRole('button', { name: 'Add files…' }).click()]);
    await chooser.setFiles([
      { name: 'whole.gif', mimeType: 'image/gif', buffer: readFileSync(fixture('picture.gif')) },
      { name: 'scan.tiff', mimeType: 'image/tiff', buffer: damagedScan() },
    ]);
    await panel(page).getByRole('button', { name: 'Create PDF', exact: true }).click();
    await expect(status(page)).toHaveText('Made “whole + 1.pdf”.', { timeout: 60_000 });
    expect(await pageCount(page)).toBe(2);
    await expect(panel(page).getByRole('alert')).toContainText('Some pages could not be read');
    await expect(panel(page).getByRole('alert')).toContainText('scan.tiff');
  });

  test('an A3 scan at 600 dpi is taken, and a picture past the limit is said to be too large', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    /** A JPEG of this many pixels, as a scanner or a phone hands it over. */
    const jpeg = async (width: number, height: number) =>
      Buffer.from(
        await page.evaluate(
          async ([w, h]) => {
            const canvas = new OffscreenCanvas(w!, h!);
            const context = canvas.getContext('2d')!;
            context.fillStyle = '#c8d0e0';
            context.fillRect(0, 0, w!, h!);
            const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.5 })).arrayBuffer());
            let text = '';
            for (let at = 0; at < bytes.length; at += 32_768) text += String.fromCharCode(...bytes.subarray(at, at + 32_768));
            return btoa(text);
          },
          [width, height],
        ),
        'base64',
      );
    const scan = { name: 'a3.jpg', mimeType: 'image/jpeg', buffer: await jpeg(7016, 9921) };
    const poster = { name: 'poster.jpg', mimeType: 'image/jpeg', buffer: await jpeg(9000, 9000) };
    await openCreate(page);
    const choose = async (files: (typeof scan)[]) => {
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), panel(page).getByRole('button', { name: 'Add files…' }).click()]);
      await chooser.setFiles(files);
      await panel(page).getByRole('button', { name: 'Create PDF', exact: true }).click();
    };
    // Alone: it was only said that no PDF could be made.
    await choose([poster]);
    await expect(panel(page)).toContainText('Too large to read here, so left out: poster.jpg. Make a smaller copy', { timeout: 60_000 });
    await choose([scan]);
    await expect(status(page)).toHaveText(/^Made “.+\.pdf”\.$/, { timeout: 60_000 });
    expect(await pageCount(page)).toBe(1);
    await expect(panel(page)).not.toContainText('Could not be read');
  });

  test('a scan made into a PDF is then read with Scan & OCR', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openCreate(page);
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), panel(page).getByRole('button', { name: 'Add files…' }).click()]);
    await chooser.setFiles(fixture('scan-invoice.tiff'));
    await panel(page).getByLabel('Then read the text in the pictures (Scan & OCR)').check();
    await panel(page).getByRole('button', { name: 'Create PDF', exact: true }).click();
    await expect(panel(page).getByRole('status').last()).toContainText('Text layer added', { timeout: 180_000 });
    await expect(status(page)).toHaveText('Made “scan-invoice.pdf”.');
    const truth = readFileSync(fileURLToPath(new URL('../../../tests/corpus/arabic/truth/scan-arial-200dpi-bilevel.txt', import.meta.url)), 'utf8');
    const words = [...new Set(truth.split(/[\s|:،.()—؟]+/).filter((w) => /[؀-ۿ]/.test(w) && w.length >= 3))];
    const text = await readBack(page);
    // As Scan & OCR reads this scan on its own (e2e/ocr.spec.ts).
    expect(words.filter((w) => text.includes(w)).length / words.length).toBeGreaterThan(0.55);
  });

  test('a workbook whose totals were never worked out is said to have blank ones, in the panel and in the quick window', async ({ page, context, stayLocal: _ }) => {
    await createFromHome(page, ['unsaved-totals.xlsx']);
    await expect(panel(page).getByText('Formulas saved without a result, left blank: 1.')).toBeVisible();
    const text = await readBack(page);
    for (const said of ['1,500.00', '2,250.50', 'Total']) expect(text).toContain(said);

    // The quick window closes by itself when all went well: here it stays, and says what is missing.
    const quick = await context.newPage();
    const window = await openQuick(quick, { tool: 'topdf', files: [{ name: 'rent.xlsx', bytes: readFileSync(fixture('unsaved-totals.xlsx')) }] });
    await expect(quick.locator('.quick-summary')).toContainText('Formulas saved without a result, left blank: 1.', { timeout: 60_000 });
    await expect(quick.locator('.quick-summary')).not.toContainText('All done');
    await quick.waitForTimeout(2_000);
    expect(await window.closed()).toBe(false);
    expect((await window.written()).map((file) => file.name)).toHaveLength(1);
  });

  test('of several PDFs made at once, the one with blank totals is named', async ({ page, stayLocal: _ }) => {
    const files = ['budget-ar.xlsx', 'unsaved-totals.xlsx'].map((name) => ({ name, bytes: readFileSync(fixture(name)) }));
    await openQuick(page, { tool: 'topdf', files });
    await page.getByRole('button', { name: /^(Convert to PDF|Run on 2 files)$/ }).click();
    await expect(page.locator('.quick-left-out')).toContainText('unsaved-totals.xlsx: Formulas saved without a result, left blank: 1.', { timeout: 60_000 });
  });

  test('a file that could not be put into the one PDF is named in the quick window', async ({ page, stayLocal: _ }) => {
    await openQuick(page, {
      tool: 'topdf',
      files: [
        { name: 'rent.xlsx', bytes: readFileSync(fixture('budget-ar.xlsx')) },
        { name: 'broken.docx', bytes: new TextEncoder().encode('not a document') },
      ],
    });
    await page.getByLabel('Put them all in one PDF').check();
    await page.getByRole('button', { name: /^(Convert to PDF|Run on 2 files)$/ }).click();
    // On the file's own line, which is not ticked: the one PDF was made without it.
    await expect(page.locator('.quick-files li', { hasText: 'broken.docx' })).toContainText('Could not be read: broken.docx.', { timeout: 60_000 });
    await expect(page.locator('.quick-summary')).not.toContainText('All done');
    await expect(page.locator('.quick-file-failed')).toHaveCount(1);
    await expect(page.locator('.quick-summary')).toContainText('Failed: 1.');
  });

  test('a Word file dropped on the window is made into a PDF, and a file it cannot read is named', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    const drop = async (files: { name: string; bytes: number[] }[]) =>
      page.evaluate((list) => {
        const transfer = new DataTransfer();
        for (const f of list) transfer.items.add(new File([new Uint8Array(f.bytes)], f.name));
        for (const type of ['dragenter', 'dragover', 'drop']) {
          window.dispatchEvent(new DragEvent(type, { dataTransfer: transfer, bubbles: true, cancelable: true }));
        }
      }, files);
    await drop([
      { name: 'report-ar.docx', bytes: [...readFileSync(fixture('report-ar.docx'))] },
      { name: 'unknown.docx', bytes: [...new TextEncoder().encode('not a document')] },
    ]);
    await expect(status(page)).toHaveText('Made “report-ar.pdf”.', { timeout: 60_000 });
    await expect(panel(page).getByRole('alert')).toHaveText('Could not be read: unknown.docx.');
    expect(await readBack(page)).toContain('التقرير السنوي لمكتبة ورّاق');
  });

  test('in Arabic, the panel and its choices read right to left', async ({ page, stayLocal: _ }) => {
    await page.addInitScript(() => localStorage.setItem('warraq.preferences', JSON.stringify({ lang: 'ar', theme: 'system' })));
    await page.goto('/');
    const create = page.getByRole('button', { name: 'إنشاء PDF…' });
    await expect(create).toBeVisible();
    await openCreate(page, 'إنشاء PDF');
    await expect(panel(page)).toContainText('أنشئ ملف PDF من ملفات Word');
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  });
});
