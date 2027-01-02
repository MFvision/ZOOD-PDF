import { expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { openPdf, test } from './helpers';
import { INSTALLED, answerWith, picture, pressAt, pressKeys } from './installed';
import { callOn, core } from './pdfBytes';

/**
 * Print, to the paper's edge: the installed app, its print window, the
 * printer, and the sheets that come out of it. "Microsoft Print to PDF" is
 * the printer, so the sheets are a PDF that can be read. `print.spec.ts`
 * stops where the browser's print window opens.
 */
test.skip(!INSTALLED, 'needs the installed Windows app and its printer');

const THREE_PAGES = fileURLToPath(new URL('../../../tests/corpus/arabic/generated/chrome-notonaskh-justified-3pages.pdf', import.meta.url));

async function sizes(path: string): Promise<[number, number][]> {
  const { Document } = await core();
  const file = Document.open(new Uint8Array(readFileSync(path))) as unknown as { page_count(): number; page_size(i: number): Float32Array; free(): void };
  try {
    return Array.from({ length: file.page_count() }, (_, i) => [...file.page_size(i)] as [number, number]);
  } finally {
    file.free();
  }
}

test('every page comes out of the printer', async ({ page, stayLocal: _ }, info) => {
  test.setTimeout(240_000);
  await page.goto('/');
  await openPdf(page, THREE_PAGES);
  await page.getByRole('menubar').getByRole('menuitem', { name: 'File' }).click();
  await page.getByRole('menuitem', { name: /^Print/ }).click();
  await page.waitForTimeout(8000);
  await picture(info.outputPath('print-window.png'));
  await pressKeys('{ENTER}');
  // Print is the button the window opens on; its edge is all a small screen shows of it.
  const printed = await answerWith('printed.pdf', 15_000).catch(async () => {
    await pressAt(118, 716);
    return answerWith('printed.pdf', 30_000);
  });
  await picture(info.outputPath('printed.png'));
  const original = await sizes(THREE_PAGES);
  const out = await sizes(printed);
  console.log(`printed ${JSON.stringify(out)} from ${JSON.stringify(original)}`);
  expect(out).toHaveLength(original.length);
  for (let i = 0; i < out.length; i += 1) {
    // Something is on every sheet.
    const { result } = await callOn<{ images: { pixels: [number, number]; matrix: number[] }[] }>('images.list', printed, { page: i });
    console.log(`sheet ${i + 1}: ${JSON.stringify(result.images)}`);
    expect(result.images.length).toBeGreaterThan(0);
    // And all of it: A4 on the Letter paper of these machines is made smaller to fit, never cut, and keeps its shape.
    const [a, , , d, x, y] = result.images[0]!.matrix as [number, number, number, number, number, number];
    const [width, height] = out[i]!;
    expect(x).toBeGreaterThan(-2);
    expect(x + a).toBeLessThan(width + 2);
    expect(Math.min(y, y + d)).toBeGreaterThan(-2);
    expect(Math.max(y, y + d)).toBeLessThan(height + 2);
    expect(a / Math.abs(d)).toBeCloseTo(original[i]![0] / original[i]![1], 2);
  }
});
