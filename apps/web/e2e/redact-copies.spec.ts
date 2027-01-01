import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import type { Page, TestInfo } from '@playwright/test';
import { base64, desktop, give, kept, onDesk, saveButton } from './desk';
import { chooseTool, documentStatus, pendingRedactions, test } from './helpers';
import { textOf } from './pdfBytes';

/**
 * What ZOOD itself keeps of a file, once something was redacted in it and it
 * was saved (2027-01-01). The saved file no longer said the word, and
 * File › Versions gave the file from before back with one click, while the
 * Library went on finding it. The copies from before go with that save, the
 * Redact tool says so beforehand, and another file's copies stay.
 */
const FILE = readFileSync(fileURLToPath(new URL('../../../tests/fixtures/redact/contract.pdf', import.meta.url)));
const EVERYTHING = readFileSync(fileURLToPath(new URL('../../../tests/fixtures/hidden/everything.pdf', import.meta.url)));
const WORD = 'Labs';
const STAYS = 'readable';
const PATH = '/Users/me/contract.pdf';
const OTHER = '/Users/me/contract to send.pdf';

test.setTimeout(150_000);

const panel = (page: Page) => page.locator('.pane-end');
const edited = (page: Page) => expect(documentStatus(page)).toContainText('Edited');
const notEdited = (page: Page) => expect(documentStatus(page)).not.toContainText('Edited');
const versions = (page: Page) => kept(page, 'zood-versions');

/** Whether the file says `word`, as ZOOD reads it. */
async function says(info: TestInfo, bytes: Buffer, word: string): Promise<boolean> {
  const path = info.outputPath('asked.pdf');
  writeFileSync(path, bytes);
  return (await textOf(path)).includes(word);
}

async function mark(page: Page, word: string): Promise<void> {
  await panel(page).getByLabel('Words to find').fill(word);
  await panel(page).getByRole('button', { name: 'Find', exact: true }).click();
  await panel(page).getByRole('button', { name: 'Mark selected (1)' }).click();
  await expect.poll(() => pendingRedactions(page)).toBe(1);
}

async function apply(page: Page): Promise<void> {
  await panel(page).getByRole('button', { name: 'Apply redactions', exact: true }).click();
  await expect.poll(() => pendingRedactions(page)).toBe(0);
  await edited(page);
}

async function redact(page: Page, word: string): Promise<void> {
  await chooseTool(page, 'Redact');
  await mark(page, word);
  await apply(page);
}

/** One save with the word still there, which keeps the file as it was opened: a mark, not applied, is a change. */
async function savedOnceWithIt(page: Page, save: (page: Page) => Promise<void>): Promise<void> {
  await chooseTool(page, 'Redact');
  await mark(page, WORD);
  await save(page);
  await expect.poll(async () => (await versions(page)).length).toBe(1);
}

const download = async (page: Page) => {
  await Promise.all([page.waitForEvent('download'), saveButton(page).click()]);
  await notEdited(page);
};
const onDisk = async (page: Page) => {
  await saveButton(page).click();
  await notEdited(page);
};
const disk = async (page: Page, path: string) => Buffer.from(await onDesk(page, (desk, at) => desk.files[at] ?? '', path), 'base64');

/** What File › Versions lists. */
async function listed(page: Page): Promise<number> {
  await page.getByRole('menubar').getByRole('menuitem', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Versions…' }).click();
  const sheet = page.locator('dialog.versions-dialog');
  await expect(sheet.locator('.versions-empty, .versions-item').first()).toBeVisible();
  const count = await sheet.locator('.versions-item').count();
  await sheet.getByRole('button', { name: 'Done', exact: true }).click();
  return count;
}

test('once a redacted file is saved, no earlier version gives the word back; the next save keeps one again', async ({ page, stayLocal: _ }, info) => {
  await page.goto('/');
  await give(page, 'contract.pdf', FILE);
  await savedOnceWithIt(page, download);
  const [before] = await versions(page);
  expect(await says(info, before!.bytes, WORD), 'the version has the word').toBe(true);
  // Said before it happens.
  await expect(panel(page)).toContainText('Once you save, this file’s earlier versions are deleted from File › Versions too');

  await apply(page);
  // Not saved yet: the file still has the word, and so has its version.
  expect(await versions(page)).toHaveLength(1);
  await download(page);
  await expect.poll(async () => (await versions(page)).length).toBe(0);
  expect(await listed(page)).toBe(0);

  // Versions go on as before: the next one is the redacted file.
  await redact(page, 'Signed');
  await chooseTool(page, 'Redact');
  await download(page);
  await expect.poll(async () => (await versions(page)).length).toBe(0);
  await mark(page, 'Keep this line');
  await download(page);
  await expect.poll(async () => (await versions(page)).length).toBe(1);
  const [after] = await versions(page);
  expect(await says(info, after!.bytes, WORD)).toBe(false);
  expect(await says(info, after!.bytes, STAYS)).toBe(true);
});

test('a mark that was not applied takes no version away', async ({ page, stayLocal: _ }) => {
  await page.goto('/');
  await give(page, 'contract.pdf', FILE);
  await savedOnceWithIt(page, download);
  await panel(page).getByRole('button', { name: 'Clear marks' }).click();
  await expect.poll(() => pendingRedactions(page)).toBe(0);
  await mark(page, STAYS);
  await download(page);
  await expect.poll(async () => (await versions(page)).length).toBe(2);
});

test('removing hidden information does the same', async ({ page, stayLocal: _ }) => {
  await page.goto('/');
  await give(page, 'everything.pdf', EVERYTHING);
  await chooseTool(page, 'Redact');
  await panel(page).getByRole('button', { name: 'Check the file' }).click();
  await panel(page).getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(panel(page).getByText('Removed. The file was written anew')).toBeVisible();
  await download(page);
  // The file as it was opened would have been kept.
  await page.waitForTimeout(500);
  expect(await versions(page)).toHaveLength(0);
});

test('redacted, then the app went away before it was saved: brought back and saved, it is the same', async ({ page, stayLocal: _ }) => {
  await page.clock.install();
  await page.goto('/');
  await give(page, 'contract.pdf', FILE);
  await savedOnceWithIt(page, download);
  await apply(page);
  await page.clock.fastForward(65_000);
  await expect.poll(async () => (await kept(page, 'zood-recovery')).length).toBe(1);
  await page.reload();
  await page.locator('.banner-recovery').getByRole('button', { name: 'Restore' }).click();
  await edited(page);
  expect(await versions(page)).toHaveLength(1);
  await download(page);
  await expect.poll(async () => (await versions(page)).length).toBe(0);
});

test.describe('on the desktop', () => {
  test('saved over the file, its versions go; a save given up takes nothing', async ({ page, stayLocal: _ }, info) => {
    await desktop(page, { files: { [PATH]: base64(FILE) }, waiting: [PATH], savePath: PATH });
    await savedOnceWithIt(page, onDisk);
    await apply(page);
    await onDesk(page, (desk) => void (desk.savePath = null));
    await saveButton(page).click();
    await page.waitForTimeout(500);
    await edited(page);
    expect(await versions(page)).toHaveLength(1);
    await onDesk(page, (desk, path) => void (desk.savePath = path), PATH);
    await onDisk(page);
    await expect.poll(async () => (await versions(page)).length).toBe(0);
    expect(await says(info, await disk(page, PATH), WORD)).toBe(false);
  });

  test('saved as a new file, the original keeps its versions and the new one has none', async ({ page, stayLocal: _ }, info) => {
    await desktop(page, { files: { [PATH]: base64(FILE) }, waiting: [PATH], savePath: PATH });
    await savedOnceWithIt(page, onDisk);
    await apply(page);
    await onDesk(page, (desk, path) => void (desk.savePath = path), OTHER);
    await onDisk(page);
    await page.waitForTimeout(500);
    const left = await versions(page);
    expect(left.map((one) => one.key.split('\u0000')[0])).toEqual([PATH.toLowerCase()]);
    expect(await listed(page), 'the new file has none').toBe(0);
    expect(await says(info, await disk(page, PATH), WORD), 'the original is as it was').toBe(true);
    expect(await says(info, await disk(page, OTHER), WORD)).toBe(false);
  });

  /** contract.pdf on the disk and in the Library, and open. */
  async function inLibrary(page: Page): Promise<void> {
    await page.addInitScript((path) => {
      localStorage.setItem('warraq.preferences', JSON.stringify({ lang: 'en' }));
      const desk = () => (window as unknown as { __desk: { files: Record<string, string> } }).__desk;
      const host = window as unknown as { __plays: unknown; __index: Uint8Array | null };
      host.__index = null;
      host.__plays = {
        'plugin:dialog|open': () => [path],
        library_read_file: ({ path: asked }: { path: string }) => Uint8Array.from(atob(desk().files[asked]!), (c) => c.charCodeAt(0)).buffer,
        library_stat: () => ({ exists: true, size: 1, modified: 1 }),
        library_places_remember: () => null,
        library_watch_stop: () => null,
        library_index_list: () => [],
        library_index_path: () => '',
        library_index_load: () => (host.__index ? host.__index.slice().buffer : Promise.reject(new Error('E_MISSING: no such index'))),
        library_index_save: (bytes: Uint8Array) => (host.__index = bytes.slice()).length,
        library_index_delete: () => false,
      };
    }, PATH);
    await desktop(page, { files: { [PATH]: base64(FILE) }, savePath: PATH });
    await page.locator('.home .tool-cards-grid .tool-card', { hasText: 'Library' }).click();
    await panel(page).getByText(/^Add files/i).first().click();
    await expect(panel(page).getByText(/^Added: \d+\./)).toContainText('Added: 1.', { timeout: 60_000 });
    await finds(page, WORD, true);
    await panel(page).locator('.library-hit-open').first().click();
    await expect(documentStatus(page)).toContainText('of 1');
  }
  /** The Library's answer to `word`: the line of the file that has it, or that nothing does. */
  async function finds(page: Page, word: string, found: boolean): Promise<void> {
    await panel(page).getByRole('searchbox', { name: 'Search the library' }).fill(word);
    if (found) await expect(panel(page).locator('.library-hit-open').filter({ hasText: word })).toHaveCount(1);
    else await expect(panel(page).getByText(`Nothing in the library holds “${word}”.`)).toBeVisible();
  }
  const indexSaves = (page: Page) => onDesk(page, (desk) => desk.calls.filter((call) => call.cmd === 'library_index_save').length);

  test('the Library no longer finds the word, and still finds the file', async ({ page, stayLocal: _ }, info) => {
    await inLibrary(page);
    await redact(page, WORD);
    const before = await indexSaves(page);
    await onDisk(page);
    await expect.poll(() => indexSaves(page)).toBeGreaterThan(before);
    await chooseTool(page, 'Library');
    await finds(page, STAYS, true);
    await finds(page, WORD, false);
    await page.screenshot({ path: info.outputPath('library.png') });
  });

  test('nor when the Library is open while the file is saved', async ({ page, stayLocal: _ }) => {
    await inLibrary(page);
    await redact(page, WORD);
    await chooseTool(page, 'Library');
    await finds(page, STAYS, true);
    const before = await indexSaves(page);
    await onDisk(page);
    await expect.poll(() => indexSaves(page)).toBeGreaterThan(before);
    await finds(page, WORD, false);
    await finds(page, STAYS, true);
  });
});
