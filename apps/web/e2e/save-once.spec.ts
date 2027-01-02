import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { chooseTool, documentStatus, embedTiles, enterEditText, pageBox, test, useAction } from './helpers';
import { readSaved } from './bigFile';
import { readable } from './pdfBytes';
import { base64, deletePage, desktop, give, inFront, onDesk, saveButton, sheets, shows, tabsOf } from './desk';

/**
 * Save pressed again while a Save is under way (`state/saveTurns.ts`). The
 * installed Windows app asked twice where to save when its button was
 * double-clicked, and wrote the file twice (2027-01-02).
 */
const REPORT = 'C:\\Users\\me\\Documents\\report.pdf';
const COPY = 'C:\\Users\\me\\Documents\\report copy.pdf';

const asked = (page: Page) => onDesk(page, (desk) => desk.calls.filter((call) => call.cmd === 'plugin:dialog|save').length);
const written = (page: Page) => onDesk(page, (desk) => desk.calls.filter((call) => call.cmd === 'save_file').map((call) => call.args.path as string));
const pagesOn = async (page: Page, path: string) => (await readSaved(Buffer.from(await onDesk(page, (desk, at) => desk.files[at]!, path), 'base64'))).pages;
const hold = (page: Page) =>
  onDesk(page, (desk) => {
    desk.holdPanel = true;
  });
const answer = (page: Page, path: string | null) =>
  onDesk(
    page,
    (desk, given) => {
      desk.savePath = given;
      desk.answerPanels();
    },
    path,
  );
/** Long enough for a second window to have come. */
const settle = (page: Page) => page.waitForTimeout(700);

const openReport = async (page: Page) => {
  await desktop(page, { files: { [REPORT]: base64(sheets(5)) }, waiting: [REPORT], savePath: '=' });
  await shows(page, 5);
  // A pen taken up before the page is there is not in the hand afterwards.
  await expect.poll(() => embedTiles(page)).toBeGreaterThan(0);
};

test('a double-click on Save asks once where to save, and writes the file once', async ({ page, stayLocal: _ }) => {
  await openReport(page);
  await deletePage(page, 2, 4);
  await saveButton(page).dblclick();
  await expect(documentStatus(page)).not.toContainText('Edited');
  await settle(page);
  expect(await asked(page)).toBe(1);
  expect(await written(page)).toEqual([REPORT]);
  expect(await pagesOn(page, REPORT)).toBe(4);
  // A press later on is a Save of its own.
  await saveButton(page).click();
  await expect.poll(() => asked(page)).toBe(2);
});

test('Save pressed while the window is open, by button and by keys: cancelled once is cancelled, and it can be pressed again', async ({ page, stayLocal: _ }) => {
  await openReport(page);
  await deletePage(page, 2, 4);
  await hold(page);
  await saveButton(page).click();
  await expect.poll(() => asked(page)).toBe(1);
  await page.keyboard.press('ControlOrMeta+s');
  await saveButton(page).click();
  await settle(page);
  expect(await asked(page)).toBe(1);
  await answer(page, null);
  await settle(page);
  expect(await asked(page), 'not asked again after Cancel').toBe(1);
  expect(await written(page)).toEqual([]);
  await expect(documentStatus(page)).toContainText('Edited');
  await answer(page, '=');
  await saveButton(page).click();
  await expect(documentStatus(page)).not.toContainText('Edited');
  expect(await asked(page)).toBe(2);
  expect(await pagesOn(page, REPORT)).toBe(4);
});

test('a change made while the first Save is still writing is in the file the second press writes', async ({ page, stayLocal: _ }) => {
  await openReport(page);
  await deletePage(page, 2, 4);
  await hold(page);
  await saveButton(page).click();
  await expect.poll(() => asked(page)).toBe(1);
  await deletePage(page, 2, 3);
  await saveButton(page).click();
  await settle(page);
  expect(await asked(page), 'one window at a time').toBe(1);
  await answer(page, '=');
  await expect.poll(() => written(page)).toEqual([REPORT, REPORT]);
  await expect(documentStatus(page)).not.toContainText('Edited');
  expect(await pagesOn(page, REPORT)).toBe(3);
});

test('another tab brought in front meanwhile is not written in the first one’s place, and it is said', async ({ page, stayLocal: _ }) => {
  await openReport(page);
  await give(page, 'other.pdf', sheets(2));
  await shows(page, 2);
  await tabsOf(page).filter({ hasText: 'report' }).click();
  await shows(page, 5);
  await deletePage(page, 2, 4);
  await hold(page);
  await saveButton(page).click();
  await expect.poll(() => asked(page)).toBe(1);
  await deletePage(page, 2, 3);
  await saveButton(page).click();
  await tabsOf(page).filter({ hasText: 'other' }).click();
  await shows(page, 2);
  await answer(page, COPY);
  await expect(page.locator('.banner').filter({ hasText: 'was not saved' })).toContainText('report');
  await settle(page);
  expect(await written(page)).toEqual([COPY]);
  expect(await pagesOn(page, COPY)).toBe(4);
  await expect(inFront(page)).toContainText('other');
  await expect(tabsOf(page).filter({ hasText: 'report' })).toContainText('•');
});

/**
 * Opening Edit hands the file from the page to the engine as it is. That was
 * counted as a change: the second press of a double-click, still waiting for
 * the pen's stroke, asked again, and a Save answered after Edit had opened
 * left "Edited" on a file that was saved (row L226, 2027-01-02).
 */
for (const presses of [1, 2]) {
  test(`Edit opened while Save is under way, pressed ${presses === 1 ? 'once' : 'twice'}: asked once, and the file is saved`, async ({ page, stayLocal: _ }) => {
    await openReport(page);
    await chooseTool(page, 'Comment');
    await useAction(page, 'Draw');
    const sheet = await pageBox(page);
    await page.mouse.move(sheet.x + sheet.width * 0.2, sheet.y + sheet.height * 0.3);
    await page.mouse.down();
    await page.mouse.move(sheet.x + sheet.width * 0.5, sheet.y + sheet.height * 0.31, { steps: 5 });
    await page.mouse.up();
    await hold(page);
    await saveButton(page).click({ clickCount: presses });
    await expect.poll(() => asked(page)).toBe(1);
    const first = await enterEditText(page);
    await expect(documentStatus(page)).toContainText('Edited');
    await answer(page, '=');
    await expect(documentStatus(page)).not.toContainText('Edited');
    await settle(page);
    expect(await asked(page)).toBe(1);
    expect(await written(page)).toEqual([REPORT]);

    // What is changed after it is not saved, and a Save of its own.
    await first.locator('.edit-box').first().click();
    await first.locator('.paragraph-editor-area').fill('Sheet one Beta');
    await first.locator('.paragraph-editor-area').press('ControlOrMeta+Enter');
    await expect(documentStatus(page)).toContainText('Edited');
    await saveButton(page).click();
    await expect(documentStatus(page)).not.toContainText('Edited');
    expect(await asked(page)).toBe(2);
    const file = Buffer.from(await onDesk(page, (desk, at) => desk.files[at]!, REPORT), 'base64');
    expect(readable(file)).toContain('/InkList');
    expect((await readSaved(file)).pages).toBe(5);
  });
}
