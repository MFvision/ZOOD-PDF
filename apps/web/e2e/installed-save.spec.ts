import { expect } from '@playwright/test';
import { INSTALLED } from './installed';
import { documentStatus, test } from './helpers';
import { deletePage, give, saveButton, sheets, shows } from './desk';

/**
 * Save double-clicked in the installed app: Windows asks once where to save,
 * and one file is written (row L194). `save-once.spec.ts` asks the same of a
 * stand-in of the desktop, with its cancels and its changes in between.
 */
test.skip(!INSTALLED, 'Windows’ own Save window');

test('a double-click on Save, and its keys pressed twice: one window and one file each time', async ({ page, stayLocal: _ }) => {
  await page.goto('/');
  await give(page, 'report.pdf', sheets(5));
  await shows(page, 5);
  await deletePage(page, 2, 4);
  const files: string[] = [];
  page.on('download', (download) => files.push(download.suggestedFilename()));
  await saveButton(page).dblclick();
  await expect.poll(() => files.length, { timeout: 90_000 }).toBe(1);
  await expect(documentStatus(page)).not.toContainText('Edited');
  // A second window would be up by now, be filled in, and write its file.
  await page.waitForTimeout(12_000);
  console.log(`SAVE double-clicked: ${files.length} file written`);
  expect(files.length).toBe(1);
  await page.keyboard.press('Control+s');
  await page.keyboard.press('Control+s');
  await expect.poll(() => files.length, { timeout: 90_000 }).toBe(2);
  await page.waitForTimeout(12_000);
  console.log(`SAVE by its keys, twice: ${files.length - 1} file written`);
  expect(files.length).toBe(2);
});
