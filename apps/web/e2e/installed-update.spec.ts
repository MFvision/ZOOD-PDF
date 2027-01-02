import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, copyFileSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { INVOICE, chooseTool, corpus, documentStatus, openPdf } from './helpers';
import { begin, end } from './installed';

/**
 * An update as a person lives it: the released version installed and used for
 * a while, then the new one put over it the way the app's own updater does.
 * Everything the person had must be there, and their own files untouched.
 * `ZOOD_OLD_SETUP` and `ZOOD_SETUP` name the two installers; the old one is
 * installed already when this starts.
 */
const NEW = process.env.ZOOD_SETUP;
const DATA = join(process.env.APPDATA ?? '', 'app.warraq.desktop');
const THREE = corpus('generated/chrome-notonaskh-justified-3pages.pdf');

test.skip(!process.env.ZOOD_OLD_SETUP, 'only where an older version was installed first');
test.setTimeout(600_000);

const pane = (page: Page) => page.locator('.pane-end');
const embed = (page: Page) => page.locator('embedpdf-container');
const tabs = (page: Page) => page.getByRole('tablist', { name: 'Open documents' }).getByRole('tab');
const sum = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');

function everyFile(root: string): Record<string, string> {
  const found: Record<string, string> = {};
  const look = (at: string) => {
    for (const name of readdirSync(at)) {
      const path = join(at, name);
      if (statSync(path).isDirectory()) look(path);
      else found[path.slice(root.length + 1)] = sum(path);
    }
  };
  look(root);
  return found;
}

async function settings(page: Page, section: string): Promise<Locator> {
  await page.getByRole('menubar').getByRole('menuitem', { name: 'ZOOD PDF' }).click();
  await page.getByRole('menuitem', { name: /^Settings…/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Settings' });
  await sheet.getByRole('navigation').getByRole('button', { name: section, exact: true }).click();
  return sheet;
}

async function library(page: Page): Promise<Locator> {
  await chooseTool(page, 'Library');
  await expect(pane(page).locator('.library-panel')).toBeVisible();
  await expect(pane(page).getByText('Opening the index…')).toHaveCount(0);
  return pane(page);
}

async function found(page: Page, words: string): Promise<void> {
  const shown = await library(page);
  await shown.getByRole('searchbox', { name: 'Search the library' }).fill(words);
  await expect(shown.locator('.library-hit-open').first()).toBeVisible();
}

/** What the page itself keeps: every setting, and how much is in each of its stores. */
const stored = (page: Page) =>
  page.evaluate(async () => {
    const stores: Record<string, number> = {};
    for (const { name } of await indexedDB.databases()) {
      if (!name) continue;
      const db = await new Promise<IDBDatabase>((done, fail) => {
        const opening = indexedDB.open(name);
        opening.onsuccess = () => done(opening.result);
        opening.onerror = () => fail(opening.error);
      });
      for (const store of db.objectStoreNames) {
        stores[`${name}/${store}`] = await new Promise<number>((done) => {
          const counting = db.transaction(store).objectStore(store).count();
          counting.onsuccess = () => done(counting.result);
          counting.onerror = () => done(-1);
        });
      }
      db.close();
    }
    return { settings: { ...localStorage } as Record<string, string>, stores };
  });

test('the new version over the old one keeps everything a person had', async ({ baseURL: _ }, info) => {
  const mine = mkdtempSync(join(tmpdir(), 'my files '));
  const contract = join(mine, 'عقد الإيجار.pdf');
  copyFileSync(THREE, contract);
  const own = sum(contract);

  /* ---- the old version, used */
  let { page } = await begin(info);
  await page.evaluate(() => localStorage.setItem('warraq.fontLibrary', JSON.stringify({ allowed: false })));
  await page.reload();
  const before = await page.evaluate(() => (window as unknown as { __TAURI_INTERNALS__: { invoke(c: string): Promise<string> } }).__TAURI_INTERNALS__.invoke('plugin:app|version'));
  console.log(`the old version says it is ${before}`);

  // My details.
  let sheet = await settings(page, 'My details');
  await sheet.getByLabel('Name (English)', { exact: true }).fill('Salem Test Alnajdi');
  await sheet.getByLabel('Name (Arabic)', { exact: true }).fill('سالم تجربة النجدي');
  await sheet.getByLabel('E-mail', { exact: true }).fill('salem.test@example.sa');
  await sheet.getByRole('button', { name: 'Save my details', exact: true }).click();
  await expect(sheet.getByRole('button', { name: 'Save my details', exact: true })).toBeDisabled();
  // A setting a person sees at once: the look.
  await sheet.getByRole('navigation').getByRole('button', { name: 'Appearance', exact: true }).click();
  const look = sheet.getByRole('radio').nth(2);
  const chosen = (await look.getAttribute('aria-label')) ?? (await look.getAttribute('value')) ?? '';
  await look.click({ force: true });
  await page.waitForTimeout(500);
  const dressed = await page.evaluate(() => ({ look: document.documentElement.dataset.look, theme: document.documentElement.dataset.theme }));
  console.log(`chosen in Appearance: ${chosen} ${JSON.stringify(dressed)}`);
  await sheet.getByRole('button', { name: 'Close' }).click();

  // The signature, drawn.
  await openPdf(page, INVOICE);
  await chooseTool(page, 'Fill & sign');
  await pane(page).getByRole('button', { name: 'Create a signature', exact: true }).click();
  const pad = await embed(page).locator('canvas[style*="touch-action"]').first().boundingBox();
  if (!pad) throw new Error('no signature pad');
  await page.mouse.move(pad.x + 30, pad.y + 70);
  await page.mouse.down();
  for (const [x, y] of [[120, 50], [210, 84], [300, 54], [370, 70]] as const) await page.mouse.move(pad.x + x, pad.y + y, { steps: 6 });
  await page.mouse.up();
  await embed(page).getByRole('button', { name: 'Save', exact: true }).click();
  await page.waitForTimeout(1500);

  // The Library: the person's own file, added and read.
  const shelf = await library(page);
  const [choose] = await Promise.all([page.waitForEvent('filechooser'), shelf.getByText(/^Add files/i).first().click()]);
  await choose.setFiles(contract);
  await expect(shelf.getByText(/^Added: \d+\./)).toContainText('Added: 1.', { timeout: 120_000 });
  await found(page, 'الثالث');

  // Two tabs, the second on its third page; a folder of models and voices, as if downloaded.
  await openPdf(page, THREE);
  await expect(documentStatus(page)).toContainText('of 3');
  await page.keyboard.press('ControlOrMeta+Shift+N');
  await page.waitForTimeout(700);
  await page.keyboard.type('3');
  await page.keyboard.press('Enter');
  await expect(documentStatus(page)).toContainText('Page 3 of 3');
  await expect(tabs(page)).toHaveCount(2);
  for (const folder of ['models', 'voices']) {
    mkdirSync(join(DATA, folder), { recursive: true });
    writeFileSync(join(DATA, folder, 'kept-by-the-update.bin'), Buffer.alloc(3_000_000, folder));
  }
  // The page's own small storage reaches the disk up to a minute after a change.
  await page.waitForTimeout(90_000);
  const was = await stored(page);
  await end();
  const files = everyFile(DATA);
  console.log(`kept by the old version: ${Object.keys(files).join(', ')}\n${JSON.stringify(was.stores)}\n${Object.keys(was.settings).join(', ')}`);

  /* ---- the update, as the app's updater runs it: shown, not asked, and started again */
  execFileSync(NEW!, ['/P', '/R', '/UPDATE'], { timeout: 300_000 });
  await new Promise((done) => setTimeout(done, 15_000));
  const now = everyFile(DATA);
  for (const name of Object.keys(files).filter((one) => /^(models|voices|library)|signatures/.test(one))) {
    expect(now[name], `${name} is as it was`).toBe(files[name]);
  }

  /* ---- the new version, started again by the installer */
  ({ page } = await begin(info, false));
  const after = await page.evaluate(() => (window as unknown as { __TAURI_INTERNALS__: { invoke(c: string): Promise<string> } }).__TAURI_INTERNALS__.invoke('plugin:app|version'));
  console.log(`the new version says it is ${after}`);
  expect(after).not.toBe(before);

  await expect(tabs(page)).toHaveCount(2, { timeout: 60_000 });
  await expect(documentStatus(page)).toContainText('Page 3 of 3');
  const kept = await stored(page);
  for (const [name, count] of Object.entries(was.stores)) expect(kept.stores[name] ?? 0, `${name} holds no less`).toBeGreaterThanOrEqual(count);
  for (const name of ['zood.settings', 'warraq.preferences', 'warraq.settings', 'warraq.recent', 'warraq.starred'].filter((one) => one in was.settings)) {
    expect.soft(JSON.parse(kept.settings[name] ?? 'null'), name).toMatchObject(JSON.parse(was.settings[name]!) as Record<string, unknown>);
  }
  expect(await page.evaluate(() => ({ look: document.documentElement.dataset.look, theme: document.documentElement.dataset.theme }))).toEqual(dressed);

  sheet = await settings(page, 'My details');
  await expect(sheet.getByLabel('Name (English)', { exact: true })).toHaveValue('Salem Test Alnajdi');
  await expect(sheet.getByLabel('Name (Arabic)', { exact: true })).toHaveValue('سالم تجربة النجدي');
  await expect(sheet.getByLabel('E-mail', { exact: true })).toHaveValue('salem.test@example.sa');
  await sheet.getByRole('button', { name: 'Close' }).click();

  await chooseTool(page, 'Fill & sign');
  await pane(page).getByRole('button', { name: 'Place signature', exact: true }).click();
  await expect(embed(page).getByAltText('Signature')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await found(page, 'الثالث');
  await end();

  /* ---- taken off the computer: the person's own files stay */
  execFileSync(join(process.env.LOCALAPPDATA ?? '', 'ZOOD PDF', 'uninstall.exe'), ['/S'], { timeout: 120_000 });
  await new Promise((done) => setTimeout(done, 10_000));
  expect(sum(contract), 'the person’s own file').toBe(own);
});
