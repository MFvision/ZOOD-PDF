import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { chooseTool, openPdf, pageBox, pendingRedactions, test } from './helpers';
import { core, textOf } from './pdfBytes';

/**
 * A title with a CSS shadow is in the file twice, and so is every letter of
 * it (tests/fixtures/shadows/make_shadowed_titles.cjs). On its first seven
 * pages "Annual report 2026" has a shadow of one kind or another; on the last
 * it has none.
 */
const SHADOWS = fileURLToPath(new URL('../../../tests/fixtures/shadows/shadowed-titles.pdf', import.meta.url));
const SHADOWED = 7;

const panel = (page: Page) => page.locator('.pane-end');
const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());

/** A file of one page of the sample. */
async function pageAlone(number: number): Promise<string> {
  const { Document } = await core();
  const doc = Document.open(new Uint8Array(readFileSync(SHADOWS)));
  try {
    const path = `test-results/shadow-page-${number}.pdf`;
    mkdirSync('test-results', { recursive: true });
    writeFileSync(path, doc.call('pages.extract', JSON.stringify({ pages: [number - 1] }), []).blobs[0] ?? new Uint8Array());
    return path;
  } finally {
    doc.free();
  }
}

test('everything copied from a page with shadowed titles has each letter once', async ({ page, context, stayLocal: _ }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/');
  await openPdf(page, SHADOWS);
  await page.locator('embedpdf-container').click({ position: { x: 400, y: 500 } });
  await page.keyboard.press('ControlOrMeta+a');
  await page.evaluate(() => navigator.clipboard.writeText(''));
  await expect
    .poll(async () => {
      await page.keyboard.press('ControlOrMeta+c');
      return clipboard(page);
    })
    .not.toBe('');
  const copied = (await clipboard(page)).replace(/\s+/g, ' ');
  expect(copied.match(/Annual report 2026/g)).toHaveLength(SHADOWED + 1);
  expect(copied).not.toMatch(/AA|nnnn|rree|EEvv/);
});

// The viewer's own reader (PDFium) leaves out the copies of page 1 itself, and has those of the others.
for (const [number, top, end, said] of [
  [1, 34, 247, 'Annual report 2026'],
  [4, 34, 247, 'Annual report 2026'],
  [7, 34, 249, 'Annual report 2026'],
  [8, 19, 222, 'Every line of this small text has a soft shadow'],
] as const) {
  test(`English words with a shadow copied by themselves have each letter once (page ${number})`, async ({ page, context, stayLocal: _ }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const alone = await pageAlone(number);
    await page.goto('/');
    await openPdf(page, alone);
    // Dragged over from before the first letter to after the last.
    await expect.poll(async () => (await pageBox(page)).width).toBeGreaterThan(300);
    const sheet = await pageBox(page);
    const scale = sheet.width / 375.12;
    const y = sheet.y + top * scale;
    await page.mouse.move(sheet.x + 10 * scale, y);
    await page.mouse.down();
    await page.mouse.move(sheet.x + end * scale, y, { steps: 20 });
    await page.mouse.up();
    await page.evaluate(() => navigator.clipboard.writeText(''));
    await expect
      .poll(async () => {
        await page.keyboard.press('ControlOrMeta+c');
        return clipboard(page);
      })
      .not.toBe('');
    expect((await clipboard(page)).trim()).toBe(said);
  });
}

test('a word of a shadowed title is found, redacted and gone, its copies too', async ({ page, stayLocal: _ }) => {
  await page.goto('/');
  await openPdf(page, SHADOWS);
  await chooseTool(page, 'Redact');
  await panel(page).getByLabel('Words to find').fill('report');
  await panel(page).getByRole('button', { name: 'Find', exact: true }).click();
  await expect(panel(page).getByText(`Found: ${SHADOWED + 1}`)).toBeVisible();
  await panel(page).getByRole('button', { name: `Mark selected (${SHADOWED + 1})` }).click();
  await expect.poll(() => pendingRedactions(page)).toBe(SHADOWED + 1);
  await panel(page).getByRole('button', { name: 'Apply redactions', exact: true }).click();
  await expect.poll(() => pendingRedactions(page)).toBe(0);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('toolbar').getByRole('button', { name: 'Save' }).click(),
  ]);
  const path = `test-results/shadowed-${download.suggestedFilename()}`;
  await download.saveAs(path);
  const text = await textOf(path);
  expect(text).not.toMatch(/report|rreeppoorrtt|eport|repor/);
  expect(text.match(/Annual\s+2026/g)).toHaveLength(SHADOWED + 1);
});
