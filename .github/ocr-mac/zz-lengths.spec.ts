import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import { readSaved } from './bigFile';
import { chooseTool, openPdf, test } from './helpers';
const M = '120م 85م 200م 4م 310م 95م 140م 7م 1100م 60م 45م 250م'.split(' ');
const TRUTH = [
  M,
  M.map((one) => `${one}²`),
  '12كم 4كم 350كم 18كم 7كم 90كم 11كم 40كم 5كم 3كم 111كم 6كم'.split(' '),
  '50kg 25kg 5kg 4kg 10kg 100kg 75kg 1kg 30kg 7kg 11kg 20kg'.split(' '),
  '120م 450م 15م 25م 18م 12كم 50كغ 2.5م'.split(' '),
];
test('lengths moved', async ({ page }) => {
  test.setTimeout(900_000);
  await page.goto('/');
  await openPdf(page, '/tmp/lengths.pdf');
  await chooseTool(page, 'Scan & OCR');
  const pane = page.locator('.pane-end');
  await pane.getByRole('button', { name: 'Recognize text', exact: true }).click();
  const said = pane.locator('[role="status"]').last();
  await expect(said).toContainText('Text layer added', { timeout: 850_000 });
  console.log('SAID', await said.textContent());
  const [d] = await Promise.all([page.waitForEvent('download'), page.getByRole('toolbar').getByRole('button', { name: 'Save' }).click()]);
  await d.saveAs('/tmp/zz-len.pdf');
  const { text } = await readSaved(readFileSync('/tmp/zz-len.pdf'));
  text.forEach((t, k) => {
    const read = (t.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').match(/\d[\d.,]*\s?(?:كم|كغ|م|kg)²?/g) ?? []).map((one) => one.replace(/\s/g, ''));
    const truth = TRUTH[Math.floor(k / 4)]!;
    console.log(`LENGTHS ${k + 1}: ${truth.filter((one) => read.includes(one)).length} of ${truth.length}; not found: ${truth.filter((one) => !read.includes(one)).join(' ')}; else: ${read.filter((one) => !truth.includes(one)).join(' ')}`);
  });
});
