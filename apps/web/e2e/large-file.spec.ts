import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { chooseTool, embedPage, embedTiles, test, useAction } from './helpers';
import { changed, draw, inFind, marksOn, save } from './markProof';
import { textOf } from './pdfBytes';

/**
 * A file as big as a scanned contract or a yearly report: 420 pages, 20 MB,
 * a picture on every page. Nothing opened more than a few hundred kilobytes
 * before (bug list, H20): it must say that it is opening, go to its last
 * page, be searched, take a mark there and be saved, and lose nothing.
 */

const PAGES = 420;
const RED_BOX = 5;

/** Bytes that do not compress, the same every run: a photograph's worth. */
function noise(seed: number, size: number): Buffer {
  const parts: Buffer[] = [];
  for (let have = 0, n = 0; have < size; n += 1) {
    const part = createHash('sha512').update(`${seed}:${n}`).digest();
    parts.push(part);
    have += part.length;
  }
  return Buffer.concat(parts).subarray(0, size);
}

function largePdf(path: string): void {
  const chunks: Buffer[] = [];
  const offsets: number[] = [];
  let at = 0;
  const push = (data: Buffer | string) => {
    const bytes = typeof data === 'string' ? Buffer.from(data, 'latin1') : data;
    chunks.push(bytes);
    at += bytes.length;
  };
  const object = (n: number, ...body: (Buffer | string)[]) => {
    offsets[n] = at;
    push(`${n} 0 obj\n`);
    body.forEach(push);
    push('\nendobj\n');
  };
  push('%PDF-1.7\n');
  const page = (n: number) => 4 + (n - 1) * 3;
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(2, `<< /Type /Pages /Count ${PAGES} /Kids [${Array.from({ length: PAGES }, (_, i) => `${page(i + 1)} 0 R`).join(' ')}] >>`);
  object(3, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  for (let n = 1; n <= PAGES; n += 1) {
    const text = `BT /F1 20 Tf 72 780 Td (Sheet ${n} of the yearly report) Tj ET\nq 300 0 0 300 72 420 cm /P Do Q`;
    object(page(n), `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> /XObject << /P ${page(n) + 2} 0 R >> >> /Contents ${page(n) + 1} 0 R >>`);
    object(page(n) + 1, `<< /Length ${text.length} >>\nstream\n${text}\nendstream`);
    object(page(n) + 2, '<< /Type /XObject /Subtype /Image /Width 128 /Height 128 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length 49152 >>\nstream\n', noise(n, 49152), '\nendstream');
  }
  const xref = at;
  const count = 4 + PAGES * 3;
  push(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let n = 1; n < count; n += 1) push(`${String(offsets[n]).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  mkdirSync('test-results/fixtures', { recursive: true });
  writeFileSync(path, Buffer.concat(chunks));
}

/** How far the page view is from its end, in heights of itself: the toolbar's number is a promise, this is where it is. */
const fromEnd = (page: Page) =>
  page.evaluate(() => {
    const root = document.querySelector('embedpdf-container')!.shadowRoot!;
    const view = [...root.querySelectorAll('*')].filter((one) => one.scrollHeight > one.clientHeight * 50 && one.clientWidth > 400)[0]!;
    return (view.scrollHeight - view.clientHeight - view.scrollTop) / view.clientHeight;
  });

/** The page that fills most of the view, once it is at rest. */
async function pageOnScreen(page: Page): Promise<{ x: number; y: number; width: number; height: number }> {
  await page.waitForTimeout(1000);
  return page.evaluate(() => {
    const root = document.querySelector('embedpdf-container')!.shadowRoot!;
    const seen = (rect: DOMRect) => Math.max(0, Math.min(rect.bottom, innerHeight) - Math.max(rect.top, 0)) * rect.width;
    const boxes = [...root.querySelectorAll('img')].map((image) => image.getBoundingClientRect()).sort((a, b) => seen(b) - seen(a));
    return { x: boxes[0]!.x, y: boxes[0]!.y, width: boxes[0]!.width, height: boxes[0]!.height };
  });
}

async function open(page: Page, file: string): Promise<void> {
  await page.locator('input[type="file"]').setInputFiles(file);
  await expect.poll(() => embedTiles(page), { timeout: 60_000 }).toBeGreaterThan(0);
  await expect(page.getByRole('toolbar')).toContainText(`of ${PAGES}`);
}

async function goTo(page: Page, n: number): Promise<void> {
  const number = page.getByRole('textbox', { name: 'Current page' });
  await number.fill(String(n));
  await number.press('Enter');
}

test('a 420-page, 20 MB file opens and says so meanwhile, goes to its last page, is searched, marked and saved whole', async ({ page, stayLocal: _ }) => {
  test.setTimeout(180_000);
  const file = 'test-results/fixtures/large-420.pdf';
  largePdf(file);
  await page.goto('/');
  // Every notice the window shows, as it comes: this one is gone in a moment.
  await page.evaluate(() => {
    const seen: string[] = ((window as unknown as { seen: string[] }).seen = []);
    new MutationObserver(() => {
      for (const note of document.querySelectorAll('.banner[role="status"]')) if (note.textContent) seen.push(note.textContent);
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  await open(page, file);
  expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen.join(' | ')), 'it says it is opening').toContain('Opening large-420');

  // The last page, by its number.
  await goTo(page, PAGES);
  await expect.poll(() => fromEnd(page)).toBeLessThan(0.5);

  // A word that is on one page only.
  await page.keyboard.press('ControlOrMeta+f');
  await expect.poll(() => inFind(page)).toBe(true);
  await page.keyboard.type('Sheet 417 of');
  await page.keyboard.press('Enter');
  await expect.poll(() => embedPage(page), { timeout: 60_000 }).toBe(417);
  await page.keyboard.press('Escape');

  await goTo(page, PAGES);
  await expect.poll(() => fromEnd(page)).toBeLessThan(0.5);
  await chooseTool(page, 'Comment');
  await useAction(page, 'Rectangle');
  const box = await pageOnScreen(page);
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.6);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.7, { steps: 15 });
  await page.mouse.up();
  await expect.poll(async () => (await marksOn(page, PAGES - 1)).map((mark) => mark.type)).toEqual([RED_BOX]);

  const saved = await save(page, 'large-420-marked');
  const [before, after] = [readFileSync(file), readFileSync(saved)];
  expect(after.subarray(0, before.length).equals(before), 'the opened file is untouched inside the saved one').toBe(true);
  expect(after.length - before.length, 'and only the change was added').toBeLessThan(200_000);
  const text = await textOf(saved);
  for (const n of [1, 210, PAGES]) expect(text).toContain(`Sheet ${n} of the yearly report`);
  expect(changed(await draw(file, PAGES - 1), await draw(saved, PAGES - 1)), 'the mark is on the last page').not.toBeNull();
  expect(changed(await draw(file, 0), await draw(saved, 0)), 'and not on the first').toBeNull();
});

test('a tool opened while the page view is still on its way to a page lets it arrive there', async ({ page, stayLocal: _ }) => {
  const file = 'test-results/fixtures/large-420-jump.pdf';
  largePdf(file);
  await page.goto('/');
  await open(page, file);
  await goTo(page, PAGES);
  // As soon as a quick hand gets from the keyboard to the toolbar.
  await page.waitForTimeout(500);
  await chooseTool(page, 'Comment');
  // The toolbar says page 420 of 420 all along, so a mark made now would land on another page than it says.
  expect(await embedPage(page)).toBe(PAGES);
  await expect.poll(() => fromEnd(page), { timeout: 10_000, message: 'the page the toolbar names is the page on screen' }).toBeLessThan(1);
});

test('a page number being typed is kept when the page on screen changes meanwhile', async ({ page, stayLocal: _ }) => {
  const file = 'test-results/fixtures/large-420-typed.pdf';
  largePdf(file);
  await page.goto('/');
  await open(page, file);
  const number = page.getByRole('textbox', { name: 'Current page' });
  await number.click({ clickCount: 3 });
  await page.keyboard.type('42');
  // The view is still settling, or a hand is on the wheel: another page comes on screen.
  const box = await pageOnScreen(page);
  await page.mouse.move(box.x + box.width / 2, Math.max(box.y, 0) + 200);
  await page.mouse.wheel(0, box.height * 2.5);
  await expect.poll(() => embedPage(page)).toBeGreaterThan(1);
  await expect(number).toHaveValue('42');
  await page.keyboard.type('0');
  await page.keyboard.press('Enter');
  await expect.poll(() => fromEnd(page)).toBeLessThan(0.5);
});
