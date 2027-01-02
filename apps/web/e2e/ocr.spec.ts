import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { chooseTool, corpus, enterEditText, openPdf, test } from './helpers';
import { readSaved } from './bigFile';
import { core } from './pdfBytes';

const panel = (page: Page) => page.locator('.pane-end');
const outcome = (page: Page) => panel(page).locator('[role="status"]').last();

/** How many of the truth's Arabic words the text layer holds. */
function share(text: string, name: string): number {
  const truth = readFileSync(`../../tests/corpus/arabic/truth/${name}.txt`, 'utf8');
  const words = [
    ...new Set(truth.split(/[\s|:،.()—؟]+/).filter((w) => /[؀-ۿ]/.test(w) && w.length >= 3)),
  ];
  return words.filter((w) => text.includes(w)).length / words.length;
}

/** The cleanup steps as the panel names them. */
const CLEANUP = ['Remove shadows and stains', 'Strengthen the contrast', 'Black and white', 'Remove specks', 'Remove dark borders'];

async function recognize(page: Page, name: string, cleanup: readonly string[] = [], replace = false): Promise<string> {
  await page.goto('/');
  await openPdf(page, corpus(`generated/${name}.pdf`));
  await chooseTool(page, 'Scan & OCR');
  // The choices are remembered: each run sets every one of them.
  for (const step of CLEANUP) await panel(page).getByRole('checkbox', { name: step }).setChecked(cleanup.includes(step));
  if (cleanup.length > 0) {
    await panel(page).getByRole('checkbox', { name: 'Put the cleaned-up picture in place of the scan' }).setChecked(replace);
  }
  await panel(page).getByRole('button', { name: 'Recognize text', exact: true }).click();
  await expect(outcome(page)).toContainText('Text layer added', { timeout: 180_000 });
  const first = await enterEditText(page);
  return (await first.locator('.text-layer').textContent()) ?? '';
}

async function saveAs(page: Page, path: string): Promise<Buffer> {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('toolbar').getByRole('button', { name: 'Save' }).click(),
  ]);
  await download.saveAs(path);
  return readFileSync(path);
}

test.describe('Scan & OCR gives scanned pages a text layer, on this device', () => {
  test.setTimeout(300_000);

  test('a 300 dpi Arabic scan reads almost word for word, and the layer is saved', async ({
    page,
    stayLocal: _,
  }) => {
    const name = 'scan-notonaskh-300dpi-skewed-jpeg';
    const text = await recognize(page, name);
    // Measured 130 of 138 (94 %); diacritics are what it misses.
    expect(share(text, name)).toBeGreaterThan(0.85);
    // Arabic and English are both ticked (the default): English is only read
    // where the Arabic reading failed, so the page's English words (PDF,
    // Acrobat…) are read and Arabic words no longer come back as English
    // nonsense (read with both models at once, Arabic pages got words like
    // "gull" and "LIA"); a misread "PDE" or so at most.
    const truth = readFileSync(`../../tests/corpus/arabic/truth/${name}.txt`, 'utf8');
    const english = (t: string) => t.match(/[A-Za-z][A-Za-z0-9.-]*/g) ?? [];
    const made = english(text).filter((w) => !english(truth).some((t) => t.includes(w.replace(/[.-]+$/, ''))));
    expect(made.length).toBeLessThanOrEqual(3);

    // Saved, and read back from the file: the layer is in it.
    const saved = await saveAs(page, 'test-results/ocr-saved.pdf');
    expect(saved.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    await page.goto('/');
    await openPdf(page, 'test-results/ocr-saved.pdf');
    const reopened = await enterEditText(page);
    expect(
      share((await reopened.locator('.text-layer').textContent()) ?? '', name),
    ).toBeGreaterThan(0.85);

    // A second run finds nothing left to read.
    await chooseTool(page, 'Scan & OCR');
    await panel(page).getByRole('button', { name: 'Recognize text', exact: true }).click();
    await expect(outcome(page)).toContainText('No page needed recognizing');
  });

  test('a scan 8° crooked is straightened before it is read, and its lines read in order', async ({
    page,
    stayLocal: _,
  }) => {
    const name = 'scan-notonaskh-300dpi-crooked-8deg-jpeg';
    const text = await recognize(page, name);
    // Measured 127 of 137 (93 %) straightened; read as it was, 77 (56 %).
    expect(share(text, name)).toBeGreaterThan(0.85);
    // The layer is turned back with the page: a line comes back whole, in order.
    expect(text.replace(/\s+/g, ' ')).toContain('المصدر يعمل دون حساب');
  });

  test('a 200 dpi black-and-white scan of an invoice', async ({ page, stayLocal: _ }) => {
    const name = 'scan-arial-200dpi-bilevel';
    // Measured 20 of 30 when Tesseract found the lines itself (its layout
    // analysis skipped the table rows); found by the line finder, every row is read.
    const text = await recognize(page, name);
    console.log(`invoice: ${Math.round(share(text, name) * 100)} %`);
    expect(share(text, name)).toBeGreaterThan(0.8);
    // Its English is still read: in place of what the Arabic model could not read.
    expect(text).toContain('INV-2026-0042');
  });

  test('a shadowed, stained scan reads well as it is, and the cleaned picture can take its place', async ({
    page,
    stayLocal: _,
  }) => {
    const name = 'scan-notonaskh-300dpi-shadowed-stained-jpeg';
    const plain = share(await recognize(page, name), name);

    // Cleaned up, every step, the cleaned picture put in the scan's place.
    await page.goto('/');
    await openPdf(page, corpus(`generated/${name}.pdf`));
    await chooseTool(page, 'Scan & OCR');
    for (const step of CLEANUP) await panel(page).getByRole('checkbox', { name: step }).setChecked(true);
    await panel(page).getByRole('checkbox', { name: 'Put the cleaned-up picture in place of the scan' }).setChecked(true);
    // The preview shows the page on screen as it will be read.
    await panel(page).getByRole('button', { name: 'Preview on page 1' }).click();
    const preview = panel(page).getByRole('img', { name: 'Page 1, cleaned up as chosen' });
    await expect.poll(() => preview.evaluate((c) => (c as HTMLCanvasElement).width)).toBeGreaterThan(500);
    // Black and white, and the shadow gone: nearly every pixel is paper or ink, and most are paper.
    const shades = await preview.evaluate((node) => {
      const c = node as HTMLCanvasElement;
      const data = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
      let white = 0;
      let grey = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] === 255) white += 1;
        else if (data[i] !== 0) grey += 1;
      }
      return { white: white / (data.length / 4), grey };
    });
    expect(shades.grey).toBe(0);
    expect(shades.white).toBeGreaterThan(0.85);

    await panel(page).getByRole('button', { name: 'Recognize text', exact: true }).click();
    await expect(outcome(page)).toContainText('Text layer added', { timeout: 180_000 });
    await expect(outcome(page)).toContainText('Pages whose picture was replaced by the cleaned-up one: 2.');
    const first = await enterEditText(page);
    const cleaned = share((await first.locator('.text-layer').textContent()) ?? '', name);
    console.log(`shadowed and stained scan, page 1: ${Math.round(plain * 100)} % plain, ${Math.round(cleaned * 100)} % cleaned up`);
    // Read as it was, it used to give 59 %: Tesseract's one threshold for the
    // page lost the shadowed lines. Each line is evened out on its own now.
    expect(plain).toBeGreaterThan(0.8);
    expect(cleaned).toBeGreaterThan(0.85);

    // Saved: the original bytes first, the cleaned pages at one bit a pixel after them.
    const original = readFileSync(corpus(`generated/${name}.pdf`));
    const saved = await saveAs(page, 'test-results/ocr-cleaned.pdf');
    expect(saved.subarray(0, original.length).equals(original)).toBe(true);
    expect(saved.subarray(original.length).toString('latin1')).toContain('/BitsPerComponent 1');
    await page.goto('/');
    await openPdf(page, 'test-results/ocr-cleaned.pdf');
    const reopened = await enterEditText(page);
    expect(share((await reopened.locator('.text-layer').textContent()) ?? '', name)).toBeGreaterThan(0.85);
  });

  /** A small scan of `tests/fixtures/ocr` (made by its `make.py`) read with what the panel opens with: Arabic and English. */
  async function readFixture(page: Page, name: string, english = true): Promise<{ said: string; bytes: Buffer; text: string[] }> {
    await page.goto('/');
    await openPdf(page, fileURLToPath(new URL(`../../../tests/fixtures/ocr/${name}.pdf`, import.meta.url)));
    await chooseTool(page, 'Scan & OCR');
    await expect(panel(page).getByRole('checkbox', { name: 'Arabic' })).toBeChecked();
    await expect(panel(page).getByRole('checkbox', { name: 'English' })).toBeChecked();
    if (!english) await panel(page).getByRole('checkbox', { name: 'English' }).uncheck();
    await panel(page).getByRole('button', { name: 'Recognize text', exact: true }).click();
    await expect(panel(page).getByRole('button', { name: 'Recognize text', exact: true })).toBeVisible({ timeout: 180_000 });
    const said = (await outcome(page).textContent()) ?? '';
    const bytes = said.includes('Text layer added') ? await saveAs(page, `test-results/ocr-${name}.pdf`) : Buffer.alloc(0);
    return { said, bytes, text: bytes.length > 0 ? (await readSaved(bytes)).text.map((t) => t.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')) : [] };
  }

  /** Letters and figures in order, spaces aside: Warraq's own reader joins words whose boxes touch. */
  const tight = (text: string | undefined) => (text ?? '').replace(/\s+/g, '');
  const ENGLISH = ['Delivery certificate', 'This confirms that the garden tools', 'were received in good order at the store', 'and counted by the evening team', 'Order number 4518 of 12/03/2026', 'Signed by the store manager'];
  const ARABIC = ['شهادة استلام', 'وتم عدها في المستودع مساء اليوم', 'رقم الطلب 4518 بتاريخ 12/03/2026', 'مدير المستودع'];

  test('a page of English is read as English with Arabic ticked too', async ({ page, stayLocal: _ }) => {
    const { text } = await readFixture(page, 'english');
    for (const line of ENGLISH) expect(tight(text[0])).toContain(tight(line));
    // A line of both keeps both, the English in its own order.
    expect(text[0]).toContain('المورد');
    expect(tight(text[0])).toContain('GreenValleyTradingCompany');
  });

  test('every number of a scanned table is read, beside Arabic names and English ones', async ({ page, stayLocal: _ }) => {
    const { text } = await readFixture(page, 'columns');
    const amounts = ['31,939.38', '23,631.13', '49,810.11', '22,144.29', '45,937.18', '41,612.37', '30,088.66', '69,009.68', '40,353.00', '63,074.35'];
    const phones = ['0512345670', '0512345127', '0512341606', '0512395138', '0512624943', '0512515124', '0512203197', '0512697283', '0512918374', '0512199184'];
    const dates = ['24/07/2026', '07/01/2026', '11/11/2026', '09/01/2026', '03/07/2026', '28/12/2026', '12/05/2026', '16/12/2026', '19/12/2026', '27/09/2026'];
    for (const k of [0, 1]) expect([...amounts, ...phones, ...dates].filter((number) => !text[k]?.includes(number))).toEqual([]);
    for (const name of ['خالد', 'نورة', 'محمد']) expect(text[0]).toContain(name);
    for (const name of ['Reem', 'Khalid', 'Noura', 'Mohammed', 'Abdullah', 'Saad']) expect(text[1]).toContain(name);
  });

  test('numbers are read with English not ticked, and English words are left alone', async ({ page, stayLocal: _ }) => {
    const { text } = await readFixture(page, 'columns', false);
    for (const k of [0, 1]) for (const number of ['31,939.38', '22,144.29', '0512345670', '24/07/2026']) expect(text[k]).toContain(number);
    for (const name of ['خالد', 'نورة', 'محمد']) expect(text[0]).toContain(name);
    expect(text[1]).not.toContain('Khalid');
  });

  test('pages upside down and on their sides are read upright, the words over the print, the pages as they lay', async ({ page, stayLocal: _ }) => {
    const { bytes, text } = await readFixture(page, 'turned');
    for (const line of ARABIC) expect(tight(text[0])).toContain(tight(line));
    for (const line of ENGLISH) for (const k of [1, 2]) expect(tight(text[k])).toContain(tight(line));
    const { Document } = await core();
    const doc = Document.open(new Uint8Array(bytes)) as unknown as {
      page_size(index: number): Float32Array;
      text_lines(index: number): { text: string; x: number; y: number; width: number; height: number }[];
      free(): void;
    };
    // Where "شهادة استلام" and "Delivery certificate" are printed: the first line is 88 points
    // from the top of the upright page, and starts 68 points from its edge.
    const middle = (index: number, starts: string) => {
      const line = doc.text_lines(index).find((l) => l.text.replace(/[\u200e\u200f]/g, '').includes(starts))!;
      return [line.x + line.width / 2, line.y + line.height / 2];
    };
    expect([0, 1, 2].map((k) => [...doc.page_size(k)].map(Math.round))).toEqual([[595, 842], [842, 595], [842, 595]]);
    const [x, y] = middle(0, 'استلام');
    expect(x).toBeGreaterThan(60);
    expect(x).toBeLessThan(180);
    expect(Math.abs(y! - (842 - 90))).toBeLessThan(12);
    const [left, up] = middle(1, 'certificate');
    expect(Math.abs(left! - 87)).toBeLessThan(12);
    expect(up).toBeGreaterThan(400);
    const [right, down] = middle(2, 'certificate');
    expect(Math.abs(right! - (842 - 87))).toBeLessThan(12);
    expect(down).toBeLessThan(200);
    doc.free();
  });

  test('a scan a scanning app stamped its name on is still read, and the stamp is not written twice', async ({ page, stayLocal: _ }) => {
    const { text } = await readFixture(page, 'stamped');
    for (const line of ENGLISH) expect(tight(text[0])).toContain(tight(line));
    expect(text[0]!.match(/CamScanner/g)).toHaveLength(1);
    // Read once, it needs no second reading.
    await panel(page).getByRole('button', { name: 'Recognize text', exact: true }).click();
    await expect(outcome(page)).toContainText('No page needed recognizing', { timeout: 60_000 });
  });

  test('Arabic-Indic numbers are read as printed, kept in reading order and found by search; Latin ones stay', async ({ page, stayLocal: _ }) => {
    const { text } = await readFixture(page, 'numbers');
    // Order on the line, words apart: each number stands after its label.
    for (const said of [
      'رقم الطلب ٤٥١٨ بتاريخ ١٥/٠٣/٢٠٢٦',
      'المبلغ المستحق ١٢٬٧٥٠٫٦٥ ريال',
      'رقم الجوال ٠٥٠١٢٣٤٥٦٧',
      'رقم الهوية ١٠٨٩٦٤٣٢٥٧',
      'رقم الفاتورة 4518 بتاريخ 12/03/2026',
    ])
      expect(text[0]).toContain(said);
    await page.keyboard.press('ControlOrMeta+f');
    const field = page.locator('embedpdf-container [data-sidebar-id="search-panel"]').getByPlaceholder('Search');
    for (const number of ['٠٥٠١٢٣٤٥٦٧', '١٥/٠٣/٢٠٢٦', '١٢٬٧٥٠٫٦٥']) {
      await field.fill('');
      await field.fill(number);
      await expect(page.locator('embedpdf-container').getByText('Matches: 1', { exact: true }), number).toBeVisible();
    }
  });

  test('faint print is read, and a page nothing could be read on is named', async ({ page, stayLocal: _ }) => {
    const { said, text } = await readFixture(page, 'faint');
    for (const line of ENGLISH) expect(tight(text[0])).toContain(tight(line));
    expect(said).toContain('Text layer added: 1 pages');
    expect(said).toContain('No text could be read on these pages: 2.');
  });

  test('dirt is not read as words or numbers, on a table or on blank pages', async ({ page, stayLocal: _ }) => {
    const { said, text } = await readFixture(page, 'dirty');
    // The page is of Latin numbers: every Arabic-Indic one was a speck («٠٠١», «٠٥٠ ٠١ ٥٠٠١١١»).
    expect(text[0]).toContain('0512203197');
    expect(text.map((t) => t.match(/[٠-٩]{2,}/g) ?? [])).toEqual([[], [], [], [], []]);
    expect(text.slice(1).map((t) => t.trim())).toEqual(['', '', '', '']);
    expect(said).toContain('Text layer added: 1 pages');
    expect(said).toContain('No text could be read on these pages: 2–5.');
  });

  // The items of the lists in list.pdf and signs.pdf, each with its quantity.
  const ITEMS = ['قلم أزرق', 'دفتر كبير', 'مسطرة خشب', 'ورق أبيض', 'حبر أسود', 'ممحاة', 'مقص حديد', 'غراء', 'مجلد أخضر', 'ظرف بريد', 'لاصق شفاف', 'دبابيس'];
  const rows = (quantities: string[]) => ITEMS.map((item, k) => tight(item + quantities[k]!));
  const lines = (t: string | undefined) => (t ?? '').split('\n').map(tight).filter(Boolean);
  /** The pages the notice says to look at. */
  const pagesNamed = (said: string) =>
    (/may be missing: ([\d, –]+)/.exec(said)?.[1] ?? '').split(', ').flatMap((part) => {
      const [from, to] = part.split('–').map(Number);
      return Array.from({ length: (to ?? from!) - from! + 1 }, (_, k) => from! + k);
    });

  test('a list of short names and small quantities is read line by line, and smudged amounts are told of', async ({ page, stayLocal: _ }) => {
    const { said, text } = await readFixture(page, 'list');
    // Not one of these lines used to be read, on either page, and nothing said so (2026-12-31).
    expect(lines(text[0])).toEqual(rows(['٣', '٢', '١', '٤', '٥', '٧', '٨٧', '٦', '٩٩', '١٥٠', '٩', '٧٥']));
    expect(lines(text[1])).toEqual(rows(['3', '7.5', '1', '1/2', '75', '7', '1,200', '20', '100', '8', '400', '12']));
    // Two smudged amounts are not guessed at, and the page is named.
    expect(said).toContain('Some print on these pages was too unclear to read and may be missing: 3.');
  });

  test('points and strokes, yes and no, sevens, codes and lengths keep what the page says', async ({ page, stayLocal: _ }) => {
    const { said, text } = await readFixture(page, 'signs');
    // 1/2 was saved as 172, 5-7 as 57, most «لا» as nothing, V as ٧ and A4 as «4م», and nothing said so (2026-12-31).
    expect(lines(text[0])).toEqual(rows(['7.5', '1/2', '3.14', '21.5', '5-7', '10.25', '1,500', '0.5', '99.9', '12.75', '1/4', '2.5']));
    expect(lines(text[1])).toEqual(rows(['نعم', 'لا', 'لا', 'نعم', 'لا', 'نعم', 'نعم', 'لا', 'لا', 'نعم', 'لا', 'لا']));
    // The 5 of A5 has the shape of an S, and is read as one: the page is named, and it alone.
    const codes = rows(['V', 'A4', 'IV', 'B12', 'XL', 'V', 'C3', 'VI', 'AB', 'A5', 'IV', 'M6']);
    expect(lines(text[2]).map((line) => line.replace(/AS$/, 'A5'))).toEqual(codes);
    const named = pagesNamed(said);
    if (lines(text[2]).join() !== codes.join()) expect(named).toContain(3);
    // Beside the lengths of page 8 an item's name is not always read whole, and a 1 put back on page 10 was read by nobody: both may be named, as may page 11 for a 7 made a 1.
    expect(named.filter((n) => ![3, 8, 9, 10, 11].includes(n))).toEqual([]);
    // Every seven was a V for a while, and a «نعم» in Cairo a «poi»; 911 came back as 211.
    expect(lines(text[4])).toEqual(rows(['٧', '١٧', '٧٥', '٧', '٨٧', '٧', '١٧', '٧٧', '٥٧', '٧', '٧١', '١٧']));
    expect(lines(text[5])).toEqual(rows(['نعم', 'لا', 'نعم', 'نعم', 'لا', 'نعم', 'نعم', 'لا', 'نعم', 'نعم', 'لا', 'نعم']));
    expect(lines(text[6])).toEqual(rows(['172', '57', '9959', '911', '105', '34', '12', '1100', '7', '250', '99.9', '1.5']));
    // «12م» was p12. Lengths it cannot read («4م» and «40م» in this face) name the page.
    const lengths = text[7]?.match(/[\dp]+م/g) ?? [];
    expect(lengths.length).toBeGreaterThanOrEqual(10);
    if (lengths.join() !== '6م,12م,3م,9م,15م,10م,6م,15م,9م,12م,3م,10م') expect(named).toContain(8);
    expect(lengths.join()).not.toContain('p');
    expect(`${text[7]}${text[8]}`).not.toMatch(/p\d/);
    const weighed = text[8]?.match(/\d+(?:م|كغ)/g) ?? [];
    if (weighed.join() !== '4م,6م,40م,3م,7كغ,9م,15م,6م,12م,9م,4م,10م') expect(named).toContain(9);
    // 11/11/2026 was saved as 1/11/2026 on a Mac, and here with the page moved by a pixel: two 1s read as one.
    const ones = ['11/11/2026', '1/11/2026', '11/1/2026', '1/1/2026', '12/11/2026', '11/12/2026', '10/11/2026', '1/12/2026', '1,100', '11.1', '110', '11,111'];
    for (const row of rows(ones).slice(0, 8)) expect(lines(text[9])).toContain(row);
    // 11,111 was saved as «nm» and nothing said so: what is not read right names the page.
    if (lines(text[9]).join() !== rows(ones).join()) expect(named).toContain(10);
    // In a table with lines 11,100.00 was saved as 11,700.00 and «(1,100)» as «(1100)», and the page was not named.
    const ruled = rows(['110', '(1,100)', '11,100.00', '(11)', '1110', '(45)', '1100', '(110)', '211.10', '(7.50)', '71', '(1,711)']);
    if (lines(text[10]).join() !== ruled.join()) expect(named).toContain(11);
    expect(lines(text[10]).filter((line) => ruled.includes(line)).length).toBeGreaterThanOrEqual(10);
    // In a line of Arabic a range keeps its order, and a number stands apart from the next word.
    for (const said of ['الموعد 10:30 صباحا', 'المدة من 5-7 أيام', 'النسبة 7.5 بالمئة', 'الكمية 1,500 حبة', 'نصف 1/2 كوب', 'الوزن 911 غرام']) expect(text[3]).toContain(said);
  });

  test('lengths, areas and weights keep their number and their unit, in a table and in a sentence', async ({ page, stayLocal: _ }) => {
    const { said, text } = await readFixture(page, 'lengths');
    const named = pagesNamed(said);
    // «120م» was saved as «0م», «310م²» as «0م» and «12كم» as «2م», ten of twelve on a page, and not every page was named (2027-01-01).
    const tables = [
      ['120م', '85م', '200م', '4م', '310م', '95م', '140م', '7م', '1100م', '60م', '45م', '250م'],
      ['120م²', '85م²', '200م²', '4م²', '310م²', '95م²', '140م²', '7م²', '1100م²', '60م²', '45م²', '250م²'],
      ['12كم', '4كم', '350كم', '18كم', '7كم', '90كم', '11كم', '40كم', '5كم', '3كم', '111كم', '6كم'],
      ['2.5م', '3م', '1.75م', '4م', '0.5م', '12م', '3.25م', '6م', '10م', '8.5م', '2م', '1.2م'],
      ['50kg', '25kg', '5kg', '4kg', '10kg', '100kg', '75kg', '1kg', '30kg', '7kg', '11kg', '20kg'],
    ];
    tables.forEach((lengths, k) => {
      const read = (text[k]!.match(/\d[\d.,]*\s?(?:كم|م|kg)²?/g) ?? []).map((one) => one.replace(/\s/g, ''));
      // What is not read right names its page.
      if (read.join() !== lengths.join()) expect(named, `page ${k + 1}: ${read.join(' ')}`).toContain(k + 1);
      expect(lengths.filter((one) => read.includes(one)).length, `page ${k + 1}: ${read.join(' ')}`).toBeGreaterThanOrEqual(10);
    });
    const sentences = ['المساحة 120م شرقا', 'مساحة الأرض 450م وعرضها 15م', 'الطول 25م والعرض 18م', 'المسافة 12كم من المدينة', 'الوزن 50كغ لكل كيس', 'على عمق 2.5م تقريبا'];
    const lengths = (from: string) => from.match(/\d[\d.,]*(?:كم|كغ|م)/g) ?? [];
    if (lengths(text[5]!).join() !== lengths(sentences.join(' ')).join()) expect(named).toContain(6);
    // In a frame of its own «120كم» was saved as «0كم», and «12طن» as «2طن».
    const more = [
      ['15كم', '120كم', '8كم', '3.5كم', '250كغ', '12كغ', '1.5كغ', '75كغ', '40كم', '9كغ', '110كم', '500كغ'],
      ['30سم', '120سم', '5طن', '20لتر', '12طن', '45سم', '200لتر', '3طن', '60سم', '8لتر', '75سم', '40طن'],
    ];
    more.forEach((values, k) => {
      const read = (text[6 + k]!.match(/\d[\d.,]*\s?(?:كم|كغ|سم|طن|لتر|[\u0621-\u064A]+)/g) ?? []).map((one) => one.replace(/\s/g, ''));
      if (read.join() !== values.join()) expect(named, `page ${k + 7}: ${read.join(' ')}`).toContain(k + 7);
      expect(values.filter((one) => read.includes(one)).length, `page ${k + 7}: ${read.join(' ')}`).toBeGreaterThanOrEqual(9);
    });
  });

  test('percents, minus signs, first points and dashes alone are kept, in a table and in a sentence', async ({ page, stayLocal: _ }) => {
    const { said, text } = await readFixture(page, 'percents');
    const named = pagesNamed(said);
    // 15% was saved as 1596, -7 as 7 and .5 as 5 (2027-01-01).
    const tables = [
      ['-7', '-1,250.00', '350', '-45.5', '1,100.00', '-110', '-3', '62', '-999', '-0.5', '15', '-12'],
      ['15%', '7%', '100%', '2.5%', '50%', '20%', '4%', '75%', '12.5%', '5%', '33%', '0.5%'],
      ['.5', '.75', '1.5', '.25', '7', '.1', '.05', '12', '.9', '3.25', '.33', '.6'],
      ['(15%)', '(-7)', '40', '(2.5%)', '12', '(-350)', '(8%)', '95', '(60%)', '(-45)', '7', '(100%)'],
    ];
    tables.forEach((values, k) => {
      // In a line of Arabic the sign on the left of a number comes after it: -7 is read back as «7-», and shown as it was printed.
      const read = (text[k]!.match(/[-(.%]*\d[\d.,]*[%)-]*/g) ?? []).map((one) => one.replace(/^(\(?)(\d[\d.,]*?)([-.])(\)?)$/, '$1$3$2$4'));
      // What is not read right names its page.
      if (read.join() !== values.join()) expect(named, `page ${k + 1}: ${read.join(' ')}`).toContain(k + 1);
      expect(values.filter((one) => read.includes(one)).length, `page ${k + 1}: ${read.join(' ')}`).toBeGreaterThanOrEqual(10);
    });
    // Arabic print sets the sign on the left, and it was read as 90 or 96: «9015 من المبلغ».
    const percents = ['15%', '75%', '2.5%', '100%', '30%', '70%', '49%'];
    for (const k of [4, 5]) {
      const read: string[] = text[k]!.match(/[%\d][\d.,%]*/g) ?? [];
      if (read.join() !== percents.join()) expect(named, `page ${k + 1}: ${read.join(' ')}`).toContain(k + 1);
      expect(percents.filter((one) => read.includes(one)).length, `page ${k + 1}: ${read.join(' ')}`).toBeGreaterThanOrEqual(6);
    }
    // Each dash stands for none: it was left out, and must not become the minus of the number under it.
    const listed = text[6]!.match(/(?<!\S)[-\d.,]+(?!\S)/g) ?? [];
    expect([...listed].sort()).toEqual(['-', '12', '7', '-', '350', '40', '-', '95', '1,200', '15', '-', '62'].sort());
  });

  test('lengths, weights and amounts in Arabic digits are kept, and a count with a word is no length', async ({ page, stayLocal: _ }) => {
    const { said, text } = await readFixture(page, 'arabic-units');
    const named = pagesNamed(said);
    // Of these 54 values 23 were right: «٣٨م» was saved as ٥٣٨, «٨٥كغ» as «0غ», and amounts were thrown away (2027-01-01).
    const pages = [
      ['١٤٥م', '٣٨م', '٦٠كم', '٩٣كم', '٢٧٫٣م', '٥كم', '٨٥كغ', '٤٩م', '٢٤٨م', '٤٧٬٣٨٥كغ', '٧م', '٣٧كغ'],
      ['٨٩م', '٣٣١كم', '٢٩٨كغ', '٧٢٦م', '٦٠كغ', '٣٥١م', '٨كغ', '١٢٠م', '٣كم', '٥٦٫٥م', '٢٦٩كم', '٧٧٫٥كغ'],
      ['١٤٥م', '١٦٤كغ', '٣٨٧كم', '٢٨٢سم', '٣٨٠م', '٤٥كغ'],
      ['٨٦٬٩٥٨', '٧١٥', '٥٠', '٧٣٬٦٤٦', '٩٣٧', '٢٠٥', '٥٤٬٧٨٧', '٨١٦', '٣٧٬٩٠٣', '٩٧٬٧٨٧', '٢٥٥', '٤٨٬٩٠٦'],
    ];
    pages.forEach((values, k) => {
      const read: string[] = text[k]!.match(/[٠-٩][٠-٩٫٬]*[\u0621-\u064A]*/g) ?? [];
      const missing = values.filter((one) => !read.includes(one));
      // What is not read right names its page.
      if (missing.length > 0) expect(named, `page ${k + 1}: ${text[k]}`).toContain(k + 1);
      expect(missing.length, `page ${k + 1} lacks ${missing.join(' ')}: ${text[k]}`).toBeLessThanOrEqual(values.length / 4);
    });
    // «٣ اسم» became ١٣سم and «٨ علم» ٨ملم. An «ا» that is not read at all leaves ٣سم, and the page is named.
    expect(text[4]).not.toMatch(/[٠-٩]{2}سم|ملم|[٠-٩](?:[مغ]|كم|كغ|كجم|طن|لتر)(?![\u0621-\u064A])/);
    if (/[٠-٩]سم/.test(text[4]!)) expect(named).toContain(5);
  });

  test('a scan with small print along its foot is still read', async ({ page, stayLocal: _ }) => {
    const { text } = await readFixture(page, 'footer');
    for (const line of ENGLISH) expect(tight(text[0])).toContain(tight(line));
    expect(tight(text[0]).match(/4400123/g)).toHaveLength(1);
  });

  test('a page deleted while the scan is read is gone, and the other pages keep what was read', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openPdf(page, fileURLToPath(new URL('../../../tests/fixtures/ocr/turned.pdf', import.meta.url)));
    await chooseTool(page, 'Scan & OCR');
    await panel(page).getByRole('button', { name: 'Recognize text', exact: true }).click();
    await expect(panel(page).getByRole('status').first()).toContainText('of 3', { timeout: 30_000 });
    // From the page's own menu in the page panel (`reading-pages.spec.ts`), Scan & OCR still open and reading.
    const at = await page.evaluate(() => {
      const root = document.querySelector('embedpdf-container')?.shadowRoot;
      const label = [...(root?.querySelectorAll('span') ?? [])].find((span) => span.textContent?.trim() === '1' && span.parentElement?.previousElementSibling?.querySelector('img'));
      const rect = label?.parentElement?.previousElementSibling?.getBoundingClientRect();
      return rect ? { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 } : null;
    });
    expect(at).not.toBeNull();
    await page.mouse.click(at!.x, at!.y, { button: 'right' });
    await page.getByRole('menuitem', { name: 'Delete Page' }).click();
    await expect(outcome(page)).toContainText('Text layer added: 2 pages', { timeout: 180_000 });
    const text = (await readSaved(await saveAs(page, 'test-results/ocr-deleted.pdf'))).text;
    expect(text).toHaveLength(2);
    for (const line of ENGLISH) for (const k of [0, 1]) expect(tight(text[k])).toContain(tight(line));
  });

  for (const deleting of [false, true])
    test(`the reading goes on while Organize pages is used${deleting ? ', and a page deleted there stays deleted' : ''}`, async ({ page, stayLocal: _ }) => {
      await page.goto('/');
      await openPdf(page, fileURLToPath(new URL('../../../tests/fixtures/ocr/turned.pdf', import.meta.url)));
      await chooseTool(page, 'Scan & OCR');
      await panel(page).getByRole('button', { name: 'Recognize text', exact: true }).click();
      await expect(panel(page).getByRole('status').first()).toContainText('of 3', { timeout: 30_000 });
      await chooseTool(page, 'Organize pages');
      const pages = page.getByRole('listbox', { name: 'Pages' }).getByRole('option');
      await expect(pages).toHaveCount(3);
      if (deleting) {
        await pages.first().click();
        await page.locator('.pane-end').getByRole('button', { name: 'Delete', exact: true }).click();
        await expect(pages).toHaveCount(2);
      }
      // Back while it still reads, or when it has: the panel says how far it is, then what came of it.
      await chooseTool(page, 'Scan & OCR');
      await expect(outcome(page)).toContainText(`Text layer added: ${deleting ? 2 : 3} pages`, { timeout: 180_000 });
      const text = (await readSaved(await saveAs(page, `test-results/ocr-organized-${deleting}.pdf`))).text;
      expect(text).toHaveLength(deleting ? 2 : 3);
      for (const line of ENGLISH) for (const k of deleting ? [0, 1] : [1, 2]) expect(tight(text[k])).toContain(tight(line));
    });
});
