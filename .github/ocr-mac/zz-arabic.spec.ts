import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import { readSaved } from './bigFile';
import { chooseTool, openPdf, test } from './helpers';
const TRUTH = [
  '١٤٥م ٣٨م ٦٠كم ٩٣كم ٢٧٫٣م ٥كم ٨٥كغ ٤٩م ٢٤٨م ٤٧٬٣٨٥كغ ٧م ٣٧كغ',
  '٨٩م ٣٣١كم ٢٩٨كغ ٧٢٦م ٦٠كغ ٣٥١م ٨كغ ١٢٠م ٣كم ٥٦٫٥م ٢٦٩كم ٧٧٫٥كغ',
  '١٤٥م ١٦٤كغ ٣٨٧كم ٢٨٢سم ٣٨٠م ٤٥كغ',
  '٨٦٬٩٥٨ ٧١٥ ٥٠ ٧٣٬٦٤٦ ٩٣٧ ٢٠٥ ٥٤٬٧٨٧ ٨١٦ ٣٧٬٩٠٣ ٩٧٬٧٨٧ ٢٥٥ ٤٨٬٩٠٦',
  '٧١٨ ٣ ٥ ٦٤ ٢٩ ٨ ٤٥ ٣٦ ٧٢ ٩٤ ٥٣ ٢٨',
].map((line) => line.split(' '));
// Each page at four places, a pixel or two apart (move.py).
test('lengths and amounts in Arabic digits, moved', async ({ page }) => {
  test.setTimeout(900_000);
  await page.goto('/');
  await openPdf(page, '/tmp/arabic.pdf');
  await chooseTool(page, 'Scan & OCR');
  const pane = page.locator('.pane-end');
  await pane.getByRole('button', { name: 'Recognize text', exact: true }).click();
  const said = pane.locator('[role="status"]').last();
  await expect(said).toContainText('Text layer added', { timeout: 850_000 });
  console.log('SAID', await said.textContent());
  const [d] = await Promise.all([page.waitForEvent('download'), page.getByRole('toolbar').getByRole('button', { name: 'Save' }).click()]);
  await d.saveAs('/tmp/zz-arabic.pdf');
  const { text } = await readSaved(readFileSync('/tmp/zz-arabic.pdf'));
  let right = 0;
  text.forEach((t, k) => {
    const plain = t.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '');
    const read = plain.match(/[٠-٩][٠-٩٬٫]*\s?(?:(?:كم|كغ|سم|م)(?![\u0621-\u064a]))?/g)?.map((one) => one.replace(/\s/g, '')) ?? [];
    const truth = TRUTH[Math.floor(k / 4)]!;
    const missed = truth.filter((one) => !read.includes(one));
    right += truth.length - missed.length;
    console.log(`ARABIC ${k + 1}: ${truth.length - missed.length} of ${truth.length}; not found: ${missed.join(' ')}${missed.length > 0 ? `; the whole page: ${plain.replace(/\s*\n\s*/g, ' | ')}` : ''}`);
  });
  console.log(`ARABIC in all ${right} of 216`);
});
