import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { chooseTool, corpus, documentStatus, test } from './helpers';
import { readSaved } from './bigFile';
import { base64, deletePage, desktop, give, inFront, kept, onDesk, saveButton, sheets, shows, tabsOf } from './desk';

/**
 * Opening and saving, where work was lost or the wrong file came back
 * (`docs/bugs/BUGS.md`, A11 to A17 and B1 to B4; found by the break-test of
 * 2026-12-31). Each test failed on the app as it was before its fix.
 */

/** The file Save writes, in a browser. */
async function saved(page: Page): Promise<Buffer> {
  const [download] = await Promise.all([page.waitForEvent('download'), saveButton(page).click()]);
  return readFileSync(await download.path());
}

/** The protected sample, opened with its password. */
async function openLocked(page: Page, name = 'locked.pdf'): Promise<void> {
  await give(page, name, readFileSync(corpus('generated/variant-encrypted-aes256.pdf')));
  await page.getByRole('dialog').getByLabel('Password').fill('warraq');
  await page.keyboard.press('Enter');
  await shows(page, 3);
}

/** A minute and more on: autosave has kept its copies. */
const later = (page: Page) => page.clock.fastForward(65_000);
const names = async (page: Page) => (await kept(page, 'zood-recovery')).map((one) => one.name).sort();
const restoreBanner = (page: Page) => page.locator('.banner-recovery');

test('A11: pages dragged onto a protected document leave it protected, with the pages in it', async ({ page, stayLocal: _ }) => {
  await page.goto('/');
  await openLocked(page);
  await give(page, 'open.pdf', sheets(5));
  await shows(page, 5);
  await expect(tabsOf(page)).toHaveCount(2);
  await chooseTool(page, 'Organize');
  const tiles = page.locator('.organize-tile');
  await expect(tiles).toHaveCount(5);
  const from = (await tiles.nth(0).boundingBox())!;
  const to = (await tabsOf(page).filter({ hasText: 'locked' }).boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 40, from.y + 40, { steps: 5 });
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 10 });
  await page.mouse.up();
  await expect(tabsOf(page).filter({ hasText: 'locked' })).toContainText('•');
  await tabsOf(page).filter({ hasText: 'locked' }).click();
  await shows(page, 4);
  const bytes = await saved(page);
  expect(bytes.includes('/Encrypt'), 'the saved file is still encrypted').toBe(true);
  await expect(readSaved(bytes), 'and does not open without its password').rejects.toThrow();
  // With it, all four pages are there.
  await give(page, 'back.pdf', bytes);
  await page.getByRole('dialog').getByLabel('Password').fill('warraq');
  await page.keyboard.press('Enter');
  await expect(inFront(page)).toContainText('back');
  await shows(page, 4);
});

test('A12: Discard drops last time\'s work, not the safety copy of a document open now', async ({ page, stayLocal: _ }) => {
  await page.clock.install();
  await page.goto('/');
  await give(page, 'old.pdf', sheets(5));
  await shows(page, 5);
  await deletePage(page, 2, 4);
  await later(page);
  await expect.poll(() => names(page)).toEqual(['old.pdf']);
  await page.reload();
  await expect(restoreBanner(page)).toBeVisible();
  // Today's work, left unsaved in a tab behind.
  await give(page, 'today.pdf', sheets(6));
  await shows(page, 6);
  await deletePage(page, 2, 5);
  await give(page, 'other.pdf', sheets(2));
  await shows(page, 2);
  await later(page);
  await expect.poll(() => names(page)).toEqual(['old.pdf', 'today.pdf']);
  await restoreBanner(page).getByRole('button', { name: 'Discard' }).click();
  await expect(restoreBanner(page)).toHaveCount(0);
  await expect.poll(() => names(page)).toEqual(['today.pdf']);
  // It is what a crash now would leave to bring back.
  await page.reload();
  await expect(restoreBanner(page)).toContainText('today.pdf');
});

test('A13: work brought back after a crash is still there after a second crash straight after', async ({ page, stayLocal: _ }) => {
  await page.clock.install();
  await page.goto('/');
  await give(page, 'report.pdf', sheets(5));
  await shows(page, 5);
  await deletePage(page, 2, 4);
  await later(page);
  await expect.poll(() => names(page)).toEqual(['report.pdf']);
  // Three crashes, each before autosave has come round again.
  for (let crash = 0; crash < 3; crash += 1) {
    await page.reload();
    await restoreBanner(page).getByRole('button', { name: 'Restore' }).click();
    await expect(tabsOf(page).first()).toContainText('•');
    await shows(page, 4);
    await expect.poll(() => names(page), 'one copy, not one more each time').toEqual(['report.pdf']);
  }
  // Saved, it needs no copy any more.
  expect((await readSaved(await saved(page))).pages).toBe(4);
  await expect.poll(() => names(page)).toEqual([]);
});

test('A13: protected work brought back is kept the same way once its password is given', async ({ page, stayLocal: _ }) => {
  await page.clock.install();
  await page.goto('/');
  await openLocked(page);
  await deletePage(page, 2, 2);
  await later(page);
  await expect.poll(() => names(page)).toEqual(['locked.pdf']);
  for (let crash = 0; crash < 2; crash += 1) {
    await page.reload();
    await restoreBanner(page).getByRole('button', { name: 'Restore' }).click();
    await page.getByRole('dialog').getByLabel('Password').fill('warraq');
    await page.keyboard.press('Enter');
    await shows(page, 2);
    await expect(tabsOf(page).first()).toContainText('•');
    await expect.poll(() => names(page)).toEqual(['locked.pdf']);
  }
  await saved(page);
  await expect.poll(() => names(page)).toEqual([]);
});

const CONTRACT = 'C:\\Users\\me\\Documents\\contract.pdf';

test('A14: desktop: Restore keeps newer unsaved work in the same file, and brings the older back beside it', async ({ page, stayLocal: _ }) => {
  await page.clock.install();
  await desktop(page, { files: { [CONTRACT]: base64(sheets(8)) }, waiting: [CONTRACT] });
  await shows(page, 8);
  await deletePage(page, 2, 7);
  await later(page);
  await expect.poll(() => names(page)).toEqual(['contract.pdf']);
  await page.reload();
  await expect(restoreBanner(page)).toBeVisible();
  await shows(page, 8);
  // Newer work in the same file, before the offer is answered.
  await deletePage(page, 4, 7);
  await deletePage(page, 4, 6);
  await deletePage(page, 4, 5);
  await restoreBanner(page).getByRole('button', { name: 'Restore' }).click();
  await expect(tabsOf(page)).toHaveCount(2);
  await shows(page, 7);
  await expect(inFront(page)).toContainText('contract (recovered)');
  await expect(inFront(page)).toContainText('•');
  const newer = tabsOf(page).filter({ hasNotText: 'recovered' });
  await expect(newer).toContainText('•');
  await newer.click();
  await shows(page, 5);
});

test('A14: with nothing newer in it, the file\'s own tab still takes the work brought back', async ({ page, stayLocal: _ }) => {
  await page.clock.install();
  await desktop(page, { files: { [CONTRACT]: base64(sheets(6)) }, waiting: [CONTRACT] });
  await shows(page, 6);
  await deletePage(page, 2, 5);
  await later(page);
  await expect.poll(() => names(page)).toEqual(['contract.pdf']);
  await page.reload();
  await shows(page, 6);
  await restoreBanner(page).getByRole('button', { name: 'Restore' }).click();
  await shows(page, 5);
  await expect(tabsOf(page)).toHaveCount(1);
});

test('A15: Earlier versions, Restore: asks before it takes the place of unsaved work', async ({ page, stayLocal: _ }) => {
  await page.goto('/');
  await give(page, 'report.pdf', sheets(6));
  await shows(page, 6);
  await deletePage(page, 2, 5);
  await saved(page);
  await expect(documentStatus(page)).not.toContainText('Edited');
  const versions = page.locator('dialog.versions-dialog');
  const restore = async () => {
    await page.locator('.menubar .menu-button', { hasText: 'File' }).click();
    await page.getByRole('menuitem', { name: /Versions/ }).click();
    await versions.getByRole('button', { name: 'Restore', exact: true }).first().click();
  };
  await deletePage(page, 2, 4);
  await restore();
  await expect(versions).toContainText('not saved');
  await versions.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(versions).toBeHidden();
  await shows(page, 4);
  await expect(documentStatus(page)).toContainText('Edited');
  // Said yes to, it is put back.
  await restore();
  await versions.getByRole('button', { name: 'Restore this version' }).click();
  await expect(versions).toBeHidden();
  await shows(page, 6);
  // With nothing unsaved there is nothing to ask.
  await saved(page);
  await expect(documentStatus(page)).not.toContainText('Edited');
  await restore();
  await expect(versions).toBeHidden();
  await expect(documentStatus(page)).toContainText('Edited');
});

const pagesOfVersions = async (page: Page) =>
  (await Promise.all((await kept(page, 'zood-versions')).map(async (one) => (await readSaved(one.bytes)).pages))).sort((a, b) => a - b);

test('A16: the earlier version kept at a save is the file as it was, though another tab was looked at', async ({ page, stayLocal: _ }) => {
  await page.goto('/');
  await give(page, 'report.pdf', sheets(5));
  await shows(page, 5);
  await deletePage(page, 2, 4);
  // Twice there and back: what is kept for the tab is not lost on the second visit.
  await give(page, 'other.pdf', sheets(2));
  await shows(page, 2);
  for (let visit = 0; visit < 2; visit += 1) {
    await tabsOf(page).filter({ hasText: 'report' }).click();
    await shows(page, 4);
    if (visit > 0) break;
    await tabsOf(page).filter({ hasText: 'other' }).click();
    await shows(page, 2);
  }
  await saved(page);
  await expect.poll(() => pagesOfVersions(page)).toEqual([5]);
  // And the save after that keeps the file of the save before it.
  await deletePage(page, 2, 3);
  await tabsOf(page).filter({ hasText: 'other' }).click();
  await shows(page, 2);
  await tabsOf(page).filter({ hasText: 'report' }).click();
  await shows(page, 3);
  await saved(page);
  await expect.poll(() => pagesOfVersions(page)).toEqual([4, 5]);
});

const SIGNED = 'C:\\Users\\me\\Documents\\signed\\contract signed.pdf';
const pagesOn = async (page: Page, path: string) => (await readSaved(Buffer.from(await onDesk(page, (desk, at) => desk.files[at]!, path), 'base64'))).pages;

test('A17: desktop: saved under a new name, the document is that file from then on', async ({ page, stayLocal: _ }) => {
  await desktop(page, { files: { [CONTRACT]: base64(sheets(5)) }, waiting: [CONTRACT], savePath: SIGNED });
  await shows(page, 5);
  await deletePage(page, 2, 4);
  await saveButton(page).click();
  await expect(inFront(page)).toContainText('contract signed');
  await expect(inFront(page)).not.toContainText('•');
  // The next Save offers the new file, and accepting it leaves the original alone.
  await deletePage(page, 2, 3);
  await onDesk(page, (desk) => {
    desk.savePath = '=';
  });
  await saveButton(page).click();
  await expect(documentStatus(page)).not.toContainText('Edited');
  const offered = await onDesk(page, (desk) => desk.calls.filter((call) => call.cmd === 'plugin:dialog|save').map((call) => (call.args.options as { defaultPath: string }).defaultPath));
  expect(offered).toEqual([CONTRACT, SIGNED]);
  expect(await pagesOn(page, CONTRACT), 'the original still has its five pages').toBe(5);
  expect(await pagesOn(page, SIGNED)).toBe(3);
  // The next start opens the new file, not the original.
  const session = () => onDesk(page, (desk) => (desk.calls.filter((call) => call.cmd === 'session_save').pop()?.args.session as { tabs: { path: string }[] }).tabs.map((tab) => tab.path));
  await expect.poll(session).toEqual([SIGNED]);
  // The original, opened again, is a document of its own.
  await onDesk(page, (desk, at) => desk.arrive([at]), CONTRACT);
  await expect(tabsOf(page)).toHaveCount(2);
  await shows(page, 5);
});

const changeOnDisk = (page: Page, path: string, bytes: Buffer) =>
  onDesk(
    page,
    (desk, [at, held]) => {
      desk.files[at!] = held!;
      desk.arrive([at!]);
    },
    [path, base64(bytes)],
  );

test('B1: desktop: a file changed by someone else and opened again shows as it is now', async ({ page, stayLocal: _ }) => {
  await desktop(page, { files: { [CONTRACT]: base64(sheets(3)) }, waiting: [CONTRACT] });
  await shows(page, 3);
  await changeOnDisk(page, CONTRACT, sheets(7));
  await shows(page, 7);
  await expect(tabsOf(page)).toHaveCount(1);
  await expect(inFront(page)).not.toContainText('•');
  // The same with its tab behind another.
  await give(page, 'other.pdf', sheets(2));
  await shows(page, 2);
  await changeOnDisk(page, CONTRACT, sheets(9));
  await shows(page, 9);
  await expect(tabsOf(page)).toHaveCount(2);
});

test('B1: with unsaved work in the tab, that work stays, and it is said that the file changed', async ({ page, stayLocal: _ }) => {
  await desktop(page, { files: { [CONTRACT]: base64(sheets(5)) }, waiting: [CONTRACT] });
  await shows(page, 5);
  await deletePage(page, 2, 4);
  await changeOnDisk(page, CONTRACT, sheets(7));
  const said = page.locator('.banner').filter({ hasText: 'has changed on disk' });
  await expect(said).toContainText('contract');
  await shows(page, 4);
  await expect(inFront(page)).toContainText('•');
  // From behind another tab as well.
  await said.getByRole('button', { name: 'Dismiss' }).click();
  await give(page, 'other.pdf', sheets(2));
  await shows(page, 2);
  await onDesk(page, (desk, at) => desk.arrive([at]), CONTRACT);
  await shows(page, 4);
  await expect(said).toBeVisible();
});

test('B1: opened again unchanged, or as this app saved it, nothing is said and nothing moves', async ({ page, stayLocal: _ }) => {
  await desktop(page, { files: { [CONTRACT]: base64(sheets(5)) }, waiting: [CONTRACT], savePath: '=' });
  await shows(page, 5);
  await deletePage(page, 2, 4);
  await onDesk(page, (desk, at) => desk.arrive([at]), CONTRACT);
  await page.waitForTimeout(1500);
  await shows(page, 4);
  await expect(page.locator('.banner').filter({ hasText: 'changed on disk' })).toHaveCount(0);
  await saveButton(page).click();
  await expect(documentStatus(page)).not.toContainText('Edited');
  await deletePage(page, 2, 3);
  await onDesk(page, (desk, at) => desk.arrive([at]), CONTRACT);
  await page.waitForTimeout(1500);
  await shows(page, 3);
  await expect(inFront(page)).toContainText('•');
  await expect(page.locator('.banner').filter({ hasText: 'changed on disk' })).toHaveCount(0);
});

test('B4: a second file with the same name and size as an open one opens, and the same file again does not', async ({ page, stayLocal: _ }) => {
  await page.goto('/');
  await give(page, 'form.pdf', sheets(3));
  await shows(page, 3);
  await expect(tabsOf(page)).toHaveCount(1);
  await give(page, 'form.pdf', sheets(3, 'Paper'));
  await expect(tabsOf(page)).toHaveCount(2);
  await shows(page, 3);
  expect((await readSaved(await saved(page))).text[0]).toContain('Paper 1');
  // Each of the two again: its own tab, no third one.
  await give(page, 'form.pdf', sheets(3));
  await expect(tabsOf(page).first()).toHaveAttribute('aria-selected', 'true');
  await expect(tabsOf(page)).toHaveCount(2);
  await shows(page, 3);
  // Changed and not saved yet, it is still the file it was opened from.
  await deletePage(page, 2, 2);
  await give(page, 'form.pdf', sheets(3));
  await page.waitForTimeout(1500);
  await expect(tabsOf(page)).toHaveCount(2);
  await shows(page, 2);
});

const onServer = (n: number) => `\\\\server\\finance\\file ${n}.pdf`;

test('B2: desktop: tabs of a network drive that is not connected stay, and open once it is', async ({ page, stayLocal: _ }) => {
  const away = 'E_IO: The network path was not found. (os error 53)';
  await desktop(page, {
    files: { [onServer(1)]: away, [onServer(2)]: away, [onServer(3)]: away },
    settings: { startWith: 'reopen' },
    session: { tabs: [1, 2, 3].map((n) => ({ path: onServer(n), page: 1, group: null })), groups: [], active: 0 },
  });
  await expect(page.locator('.banner-error')).toContainText('file 1');
  await expect(page.locator('.banner-error')).toContainText('not connected');
  await expect(tabsOf(page)).toHaveCount(3);
  // One dead server is asked once, not once for each of its files.
  const asked = await onDesk(page, (desk) => desk.calls.filter((call) => call.cmd === 'read_file_bytes').length);
  expect(asked).toBe(1);
  // What is kept for the next start still has them all.
  await page.waitForTimeout(500);
  const forgotten = await onDesk(page, (desk) =>
    desk.calls.filter((call) => call.cmd === 'session_save').some((call) => (call.args.session as { tabs: unknown[] }).tabs.length < 3),
  );
  expect(forgotten).toBe(false);
  await onDesk(
    page,
    (desk, [at, held]) => {
      desk.files[at!] = held!;
    },
    [onServer(2), base64(sheets(4))],
  );
  await tabsOf(page).nth(1).click();
  await shows(page, 4);
  await expect(tabsOf(page)).toHaveCount(3);
});

test('B2: with one drive not connected, the front tab is the next one that can be read; a file really gone still loses its tab', async ({ page, stayLocal: _ }) => {
  const local = 'C:\\d\\here.pdf';
  await desktop(page, {
    files: { [onServer(1)]: 'E_AWAY: the drive is not connected', [local]: base64(sheets(2)) },
    settings: { startWith: 'reopen' },
    session: { tabs: [onServer(1), local, 'C:\\d\\deleted.pdf'].map((path) => ({ path, page: 1, group: null })), groups: [], active: 0 },
  });
  await shows(page, 2);
  await expect(inFront(page)).toContainText('here');
  await tabsOf(page).filter({ hasText: 'deleted' }).click();
  await expect(page.locator('.banner-error')).toContainText('deleted');
  await expect(tabsOf(page)).toHaveCount(2);
  await expect(tabsOf(page).first()).toContainText('file 1');
});

test('B3: desktop: every document open last time comes back, past twelve of them', async ({ page, stayLocal: _ }) => {
  const list = Array.from({ length: 24 }, (_unused, n) => `C:\\d\\doc ${n + 1}.pdf`);
  await desktop(page, {
    files: Object.fromEntries(list.map((path) => [path, base64(sheets(1))])),
    settings: { startWith: 'reopen' },
    session: { tabs: list.map((path) => ({ path, page: 1, group: null })), groups: [], active: 13 },
  });
  await expect(inFront(page)).toContainText('doc 14');
  await expect(tabsOf(page)).toHaveCount(24);
});
