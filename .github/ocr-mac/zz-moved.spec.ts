import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import { readSaved } from './bigFile';
import { chooseTool, openPdf, test } from './helpers';
const TRUTH = ['110', '(1,100)', '11,100.00', '(11)', '1110', '(45)', '1100', '(110)', '211.10', '(7.50)', '71', '(1,711)'];
test('page 11 moved', async ({ page }) => {
  test.setTimeout(900_000);
  page.on('console', (m) => { if (m.text().startsWith('ZZ')) console.log(m.text()); });
  await page.goto('/');
  await openPdf(page, process.env.ZZ!);
  await chooseTool(page, 'Scan & OCR');
  const pane = page.locator('.pane-end');
  const go = pane.getByRole('button', { name: 'Recognize text', exact: true });
  await go.click();
  const said = pane.locator('[role="status"]').last();
  await expect(said).toContainText('Text layer added', { timeout: 850_000 });
  console.log('SAID', await said.textContent());
  const [d] = await Promise.all([page.waitForEvent('download'), page.getByRole('toolbar').getByRole('button', { name: 'Save' }).click()]);
  await d.saveAs('/tmp/zz-out.pdf');
  const { text } = await readSaved(readFileSync('/tmp/zz-out.pdf'));
  text.forEach((t, k) => {
    const lines = t.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').split('\n').map((l) => l.replace(/\s+/g, '')).filter(Boolean);
    const wrong = TRUTH.filter((v) => !lines.some((l) => l.replace(/^[\u0621-\u064A]+|[\u0621-\u064A]+$/g, '') === v));
    console.log(`PAGE ${k + 1}: ${lines.length} lines; not found: ${wrong.join(' ')}`);
    if (wrong.length) console.log('   ', lines.join(' | '));
  });
});
