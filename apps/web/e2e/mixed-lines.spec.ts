import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { enterEditText, openPdf, test } from './helpers';
import { lettersOf, textOf } from './pdfBytes';
import type { Letter } from './pdfBytes';

/**
 * Lines that hold Arabic words and Latin ones.
 *
 * Such a line looks the same in a text that runs from the right and in one that runs from the left, and was read from
 * whichever end had the Latin word: "ZOOD PDF محرر ملفات" came back with its name at the end, when it was copied and in
 * Edit, and was written to the page so when a word of it was corrected.
 */
const fixture = (name: string): string => fileURLToPath(new URL(`../../../tests/fixtures/mixed-lines/${name}`, import.meta.url));
const PAPERS = fixture('office-papers.pdf');
const TWO_LANGUAGES = fixture('two-languages.pdf');
const KEPT_NUMBERS = fixture('kept-numbers.pdf');
const DIRECTION_MARKS = fixture('direction-marks.pdf');

/** What was typed on the first page of a paper: its lines, or the halves of its rows. */
const typedOn = (paper: string, kind: string): string[] =>
  readFileSync(paper.replace('.pdf', '.txt'), 'utf8')
    .split('\n')
    .map((line) => line.split('\t'))
    .filter(([page, what]) => page === '0' && what === kind)
    .map((line) => line[3]!);
const TYPED = typedOn(PAPERS, 'line');

const APPLY = process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter';

/** The lines of a text, without the marks that only say which way it runs. */
const linesOf = (text: string): string[] =>
  text.split('\n').map((line) => line.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim());

/** The numbers of a page with the signs in them as they are seen, from the left, where Chrome's own reader has them. */
async function numbersSeen(path: string, number = /[0-9][0-9:/.,-]*/g): Promise<string[]> {
  const rows: Letter[][] = [];
  for (const letter of (await lettersOf(path)).sort((a, b) => a.bottom - b.bottom)) {
    const row = rows.at(-1);
    if (row && letter.bottom - row[0]!.bottom < 5) row.push(letter);
    else rows.push([letter]);
  }
  const lines = rows.map((row) => row.sort((a, b) => a.left - b.left).map(({ char }) => char).join(''));
  return lines.flatMap((line) => line.match(number) ?? []).sort();
}

/** The same of the text that is open, as the box shows them. */
const numbersInBox = (first: Locator): Promise<string[]> =>
  first.locator('.typing-words').evaluate((words) => {
    const node = words.firstChild!;
    const range = document.createRange();
    const letters = [...node.textContent!].map((char, at) => {
      range.setStart(node, at);
      range.setEnd(node, at + 1);
      const { top, left } = range.getBoundingClientRect();
      return { char, top: Math.round(top), left };
    });
    letters.sort((a, b) => a.top - b.top || a.left - b.left);
    return letters.map(({ char }) => char).join('').match(/[0-9][0-9:/.,-]*/g) ?? [];
  });

async function save(page: Page): Promise<string> {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('toolbar').getByRole('button', { name: 'Save' }).click(),
  ]);
  return download.path();
}

test.describe('lines that mix Arabic and English', () => {
  test('are copied as they were typed', async ({ page, context, stayLocal: _stayLocal }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('/');
    await openPdf(page, PAPERS);
    await page.evaluate(() => navigator.clipboard.writeText(''));
    await page.keyboard.press('ControlOrMeta+a');
    // The selection is set once the page's letters are known: copy until it is there.
    await expect(async () => {
      await page.keyboard.press('ControlOrMeta+c');
      expect(await page.evaluate(() => navigator.clipboard.readText())).not.toBe('');
    }).toPass({ timeout: 5000 });
    const copied = linesOf(await page.evaluate(() => navigator.clipboard.readText()));
    expect(TYPED.length).toBeGreaterThan(20);
    expect(TYPED.filter((line) => !copied.includes(line))).toEqual([]);
  });

  test('are corrected as they were typed, and stay so in the saved file', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, PAPERS);
    const first = await enterEditText(page);
    const corrections = [
      { line: 'ZOOD PDF محرر ملفات عربي أولاً', old: 'ملفات', now: 'مستندات' },
      { line: 'نسبة إنجاز المشروع 72.5% في نهاية Q3.', old: 'نهاية', now: 'بداية' },
      { line: 'اسم المستخدم (User name)', old: 'المستخدم', now: 'الموظف' },
    ];
    for (const { line, old, now } of corrections) {
      await first.locator(`.edit-box[aria-label$="${line}"]`).click();
      const area = first.locator('.paragraph-editor-area');
      await expect(area).toHaveValue(line);
      await area.fill(line.replace(old, now));
      await area.press(APPLY);
      await expect(first.locator('.text-layer')).toContainText(line.replace(old, now));
    }
    const saved = linesOf(await textOf(await save(page)));
    const fixed = TYPED.map((line) => {
      const one = corrections.find((correction) => correction.line === line);
      return one ? line.replace(one.old, one.now) : line;
    });
    expect(fixed.filter((line) => !saved.includes(line))).toEqual([]);
  });

  test('beside each other in a contract are each corrected as a text that runs its own way', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, TWO_LANGUAGES);
    const first = await enterEditText(page);
    const box = (text: string) => first.locator(`.edit-box[aria-label$=": ${text}"]`);
    const corrections = [
      { way: 'ltr', old: 'IT Support Engineer', now: 'IT Support Officer' },
      { way: 'rtl', old: 'مهندس دعم فني', now: 'مشرف دعم فني' },
    ];
    for (const { way, old, now } of corrections) {
      const text = typedOn(TWO_LANGUAGES, 'half').find((half) => half.includes(old))!;
      await box(text).click();
      const area = first.locator('.paragraph-editor-area');
      await expect(area).toHaveValue(text);
      await expect(area).toHaveAttribute('dir', way);
      await area.fill(text.replace(old, now));
      await area.press(APPLY);
      await expect(box(text.replace(old, now))).toBeVisible();
    }
    // The same words stand on the pages after it as well, and are left alone.
    const [before, saved] = [await textOf(TWO_LANGUAGES), await textOf(await save(page))];
    const times = (text: string, words: string) => text.split(words).length - 1;
    for (const { old, now } of corrections) {
      expect(times(before, old)).toBeGreaterThan(0);
      expect([times(saved, now), times(saved, old)]).toEqual([1, times(before, old) - 1]);
    }
  });

  // "14-05-2026" came out as "2026-05-14", and a telephone number with its last figures first, when another word of an
  // Arabic sentence was corrected: nobody had touched the number, and nothing was said (L129, 2027-01-01).
  test('keep a date or a telephone number with hyphens as it is seen, when another word is corrected', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, KEPT_NUMBERS);
    const first = await enterEditText(page);
    const corrections = [
      // What is typed in an Arabic text, and is seen with its parts from the right; and what stands there so.
      { line: 'تأجل الاجتماع إلى 2026-05-14 في القاعة الكبرى', old: 'الكبرى', now: 'الصغرى', seen: '14-05-2026' },
      { line: 'يعمل به من 14-05-2026 في كل الفروع', old: 'كل', now: 'بعض', seen: '2026-05-14' },
      { line: 'للاستفسار اتصل على 011-456-7890 خلال الدوام', old: 'الدوام', now: 'النهار', seen: '7890-456-011' },
      { line: 'ينتهي العقد رقم 2026-118 بعد سنة', old: 'سنة', now: 'شهر', seen: '118-2026' },
      // These have the same order from either side.
      { line: 'تاريخ الفاتورة 14/05/2026 والوقت 10:30 والمبلغ 1,250.50 ريال', old: 'الفاتورة', now: 'الإيصال', seen: '14/05/2026' },
    ];
    for (const { line, old, now } of corrections) {
      const begins = line.split(' ').slice(0, 3).join(' ');
      await first.locator(`.edit-box[aria-label*="${begins}"]`).click();
      const area = first.locator('.paragraph-editor-area');
      const text = await area.inputValue();
      expect.soft(text).toBe(line);
      await area.fill(text.replace(old, now));
      await area.press(APPLY);
      await expect(first.locator(`.edit-box[aria-label*="${now}"]`)).toBeVisible();
    }
    const [before, saved] = [await numbersSeen(KEPT_NUMBERS), await numbersSeen(await save(page))];
    expect(before).toHaveLength(35);
    expect(before).toEqual(expect.arrayContaining(corrections.map(({ seen }) => seen)));
    expect(saved).toEqual(before);
  });

  // Arabic web pages put an invisible mark after a price or a name so that it stands where it should, and a browser keeps
  // it in the PDF it prints. It was read inside the number, and the page said "500.00,4" when another word was corrected
  // (L244, 2027-01-02).
  test('keep a price, a code and a name that have an invisible direction mark beside them', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, DIRECTION_MARKS);
    const first = await enterEditText(page);
    const corrections = [
      { line: 'السعر 4,500.00 ريال شامل الضريبة', old: 'الضريبة', now: 'التوصيل' },
      { line: 'رقم الفاتورة INV-2041 بتاريخ اليوم', old: 'اليوم', now: 'الأمس' },
      { line: 'شركة ZOOD في الرياض', old: 'الرياض', now: 'جدة' },
      { line: 'المبلغ 1,250.50 ريال فقط', old: 'فقط', now: 'تقريبا' },
    ];
    for (const { line, old, now } of corrections) {
      await first.locator(`.edit-box[aria-label$=": ${line}"]`).click();
      const area = first.locator('.paragraph-editor-area');
      await expect(area).toHaveValue(line);
      await area.fill(line.replace(old, now));
      await area.press(APPLY);
      await expect(first.locator(`.edit-box[aria-label$=": ${line.replace(old, now)}"]`)).toBeVisible();
    }
    const words = /[0-9A-Za-z][0-9A-Za-z:/.,-]*/g;
    const [before, saved] = [await numbersSeen(DIRECTION_MARKS, words), await numbersSeen(await save(page), words)];
    expect(before).toEqual(expect.arrayContaining(['4,500.00', 'INV-2041', 'ZOOD', '1,250.50']));
    expect(saved).toEqual(before);
  });

  // From which end the parts of a number run hangs on the word before it. So it turned round, in the box and on the page,
  // when that word was deleted or translated.
  test('keep it when the words before it are deleted, brought back and translated', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, KEPT_NUMBERS);
    const first = await enterEditText(page);
    const area = first.locator('.paragraph-editor-area');
    const choose = (words: string) =>
      area.evaluate((box: HTMLTextAreaElement, chosen) => box.setSelectionRange(box.value.indexOf(chosen), box.value.indexOf(chosen) + chosen.length), words);

    const [line, without] = ['تأجل الاجتماع إلى 2026-05-14 في القاعة الكبرى', '14-05-2026 في القاعة الكبرى'];
    await first.locator('.edit-box[aria-label*="تأجل الاجتماع إلى"]').click();
    await expect(area).toHaveValue(line);
    expect(await numbersInBox(first)).toEqual(['14-05-2026']);
    await choose('تأجل الاجتماع إلى ');
    await area.press('Delete');
    await expect(area).toHaveValue(without);
    expect(await numbersInBox(first)).toEqual(['14-05-2026']);
    // The number goes back together with the words, and comes again with them gone.
    await area.press('ControlOrMeta+z');
    await expect(area).toHaveValue(line);
    await area.press('ControlOrMeta+Shift+z');
    await expect(area).toHaveValue(without);
    await area.press(APPLY);
    await expect(first.locator('.edit-box[aria-label*="تأجل الاجتماع إلى"]')).toHaveCount(0);

    await first.locator('.edit-box[aria-label*="يعمل به من"]').click();
    await expect(area).toHaveValue('يعمل به من 14-05-2026 في كل الفروع');
    await choose('يعمل به من');
    await page.keyboard.type('Valid from');
    await expect(area).toHaveValue('Valid from 2026-05-14 في كل الفروع');
    expect(await numbersInBox(first)).toEqual(['2026-05-14']);
    await area.press(APPLY);
    await expect(first.locator('.edit-box[aria-label*="Valid from"]')).toBeVisible();

    expect(await numbersSeen(await save(page))).toEqual(await numbersSeen(KEPT_NUMBERS));
  });

  test('keep it when they are deleted before the engine has said which numbers turn round', async ({ page, stayLocal: _stayLocal }) => {
    await page.addInitScript(() => {
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (this: Worker, ...message: unknown[]) {
        const late = JSON.stringify(message[0]).includes('"op":"text.numbers"');
        setTimeout(() => post.apply(this, message as Parameters<typeof post>), late ? 1500 : 0);
      };
    });
    await page.goto('/');
    await openPdf(page, KEPT_NUMBERS);
    const first = await enterEditText(page);
    const area = first.locator('.paragraph-editor-area');
    await first.locator('.edit-box[aria-label*="تأجل الاجتماع إلى"]').click();
    await expect(area).toHaveValue('تأجل الاجتماع إلى 2026-05-14 في القاعة الكبرى');
    await area.evaluate((box: HTMLTextAreaElement) => box.setSelectionRange(0, 'تأجل الاجتماع إلى '.length));
    await area.press('Delete');
    await expect(area).toHaveValue('14-05-2026 في القاعة الكبرى');
    await area.press('ControlOrMeta+z');
    await expect(area).toHaveValue('تأجل الاجتماع إلى 2026-05-14 في القاعة الكبرى');
  });

  // The page was right, and the box a person typed in showed ".It ends here" (L185).
  test('give way to English, and its full stop is seen after it while it is typed', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, PAPERS);
    const first = await enterEditText(page);
    const box = (text: string) => first.locator(`.edit-box[aria-label$=": ${text}"]`);
    const old = 'نسبة إنجاز المشروع 72.5% في نهاية Q3.';
    await box(old).click();
    const area = first.locator('.paragraph-editor-area');
    await expect(area).toHaveValue(old);
    /** Where the first letter and the last of what is typed are seen, and the words' right edge, in px. */
    const seen = () =>
      first.locator('.typing-words').evaluate((words) => {
        const letter = (at: number) => {
          const range = document.createRange();
          range.setStart(words.firstChild!, at);
          range.setEnd(words.firstChild!, at + 1);
          return range.getBoundingClientRect();
        };
        // After the last letter stands a space without width.
        const last = words.textContent!.length - 2;
        const all = Array.from({ length: last + 1 }, (_, at) => letter(at));
        return { first: all[0]!.left, last: all[last]!.left, right: Math.max(...all.map((one) => one.right)), left: Math.min(...all.map((one) => one.left)) };
      });
    const arabic = await seen();
    for (const now of ['It ends here.', 'Is it ready?', 'Ready (all of it)']) {
      await area.fill(now);
      const typed = await seen();
      expect(typed.last, now).toBeGreaterThan(typed.first);
      // It starts where the Arabic did, at the right edge.
      expect(Math.abs(typed.right - arabic.right), now).toBeLessThan(1.5);
      const typing = await area.evaluate((words) => getComputedStyle(words).direction);
      expect(typing, now).toBe('ltr');
    }
    // A word in Arabic among them, and the line runs from the right again.
    await area.fill('نسبة Q3.');
    expect((await seen()).last).toBeLessThan((await seen()).first);

    await area.fill('It ends here.');
    const typed = await seen();
    await area.press(APPLY);
    const put = (await box('It ends here.').boundingBox())!;
    expect(Math.abs(put.x + put.width - typed.right)).toBeLessThan(3);
    expect(Math.abs(put.x - typed.left)).toBeLessThan(6);
  });
});
