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
  '15كم 120كم 8كم 3.5كم 250كغ 12كغ 1.5كغ 75كغ 40كم 9كغ 110كم 500كغ'.split(' '),
  '30سم 120سم 5طن 20لتر 12طن 45سم 200لتر 3طن 60سم 8لتر 75سم 40طن'.split(' '),
];
const PERCENTS = [
  '-7 -1,250.00 350 -45.5 1,100.00 -110 -3 62 -999 -0.5 15 -12',
  '15% 7% 100% 2.5% 50% 20% 4% 75% 12.5% 5% 33% 0.5%',
  '.5 .75 1.5 .25 7 .1 .05 12 .9 3.25 .33 .6',
  '(15%) (-7) 40 (2.5%) 12 (-350) (8%) 95 (60%) (-45) 7 (100%)',
  '15% 75% 2.5% 100% 30% 70% 49%',
  '15% 75% 2.5% 100% 30% 70% 49%',
  '- 12 7 - 350 40 - 95 1,200 15 - 62',
].map((line) => line.split(' '));
for (const [what, file, all] of [['lengths', '/tmp/lengths.pdf', TRUTH], ['percents', '/tmp/percents.pdf', PERCENTS]] as const) test(`${what} moved`, async ({ page }) => {
  test.setTimeout(900_000);
  await page.goto('/');
  await openPdf(page, file);
  await chooseTool(page, 'Scan & OCR');
  const pane = page.locator('.pane-end');
  await pane.getByRole('button', { name: 'Recognize text', exact: true }).click();
  const said = pane.locator('[role="status"]').last();
  await expect(said).toContainText('Text layer added', { timeout: 850_000 });
  console.log(`SAID ${what}`, await said.textContent());
  const [d] = await Promise.all([page.waitForEvent('download'), page.getByRole('toolbar').getByRole('button', { name: 'Save' }).click()]);
  await d.saveAs('/tmp/zz-len.pdf');
  const { text } = await readSaved(readFileSync('/tmp/zz-len.pdf'));
  text.forEach((t, k) => {
    const plain = t.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '');
    const read = what === 'lengths' ? (plain.match(/\d[\d.,]*\s?(?:كم|كغ|سم|طن|لتر|م|kg)²?/g) ?? []).map((one) => one.replace(/\s/g, '')) : (plain.match(/(?<!\S)[-(.%]*\d[\d.,]*[%)-]*|(?<!\S)-(?!\S)/g) ?? []).map((one) => one.replace(/^(\(?)(\d[\d.,]*?)([-.])(\)?)$/, '$1$3$2$4'));
    const truth: readonly string[] = all[Math.floor(k / 4)]!;
    console.log(`${what.toUpperCase()} ${k + 1}: ${truth.filter((one) => read.includes(one)).length} of ${truth.length}; not found: ${truth.filter((one) => !read.includes(one)).join(' ')}; else: ${read.filter((one) => !truth.includes(one)).join(' ')}`);
  });
});
