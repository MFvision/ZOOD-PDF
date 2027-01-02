import { copyFileSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { corpus, test } from './helpers';

/**
 * A file the Library has read and cannot read now: given a password, or met
 * while it was half written (the checker, 2027-01-01). Its words go, also when
 * the app is closed half way, and the tags the person gave it stay.
 */
const OPEN = corpus('generated/variant-encrypted-aes256-owner-only.pdf');
/** The same pages, behind the password "warraq". */
const LOCKED = corpus('generated/variant-encrypted-aes128.pdf');
const SCAN = corpus('generated/scan-notonaskh-300dpi-skewed-jpeg.pdf');
const WORD = 'فاتورة';

test.setTimeout(120_000);

/** `from` as a file of this name, saved a minute after the one before. */
let minute = 0;
function saved(from: string | Buffer, name = 'contract.pdf'): string {
  const folder = test.info().outputPath('files');
  mkdirSync(folder, { recursive: true });
  const path = `${folder}/${name}`;
  if (typeof from === 'string') copyFileSync(from, path);
  else writeFileSync(path, from);
  minute += 1;
  utimesSync(path, 1_790_000_000 + minute * 60, 1_790_000_000 + minute * 60);
  return path;
}

async function library(page: Page): Promise<Locator> {
  await page.goto('/');
  await page.locator('.tool-cards-grid .tool-card', { hasText: 'Library' }).click();
  const panel = page.locator('.pane-end');
  await expect(panel.getByRole('heading', { name: 'Folders and files' })).toBeVisible({ timeout: 30_000 });
  return panel;
}

async function read(panel: Locator, files: string[], answer: RegExp): Promise<void> {
  await panel.locator('input[type="file"][accept]').setInputFiles(files);
  await expect(panel.getByText(answer)).toBeVisible({ timeout: 60_000 });
}

async function finds(panel: Locator, found: boolean): Promise<void> {
  await panel.getByRole('searchbox', { name: 'Search the library' }).fill(WORD);
  await panel.getByRole('button', { name: 'Search', exact: true }).click();
  if (found) await expect(panel.locator('.library-hit-name').first()).toHaveText('contract.pdf');
  else await expect(panel.getByText(`Nothing in the library holds “${WORD}”.`)).toBeVisible();
}

const urgent = (panel: Locator) => panel.locator('.library-hit-foot .badge', { hasText: 'Urgent' }).first();

async function tagged(panel: Locator): Promise<void> {
  await finds(panel, true);
  await panel.getByRole('button', { name: /^Tags for / }).first().click();
  await panel.getByLabel('Add a tag').fill('Urgent');
  await panel.locator('.library-section', { hasText: 'Tags for' }).getByRole('button', { name: 'Add', exact: true }).click();
  await expect(urgent(panel)).toBeVisible();
}

test('a file given a password is not found, and read with it has its tags', async ({ page, stayLocal: _ }) => {
  let panel = await library(page);
  await read(panel, [saved(OPEN)], /^Added: 1\./);
  await tagged(panel);
  await read(panel, [saved(LOCKED)], /^Added: 0\./);
  // Its line goes from the results on screen as well.
  await expect(panel.getByText(`Nothing in the library holds “${WORD}”.`)).toBeVisible();
  panel = await library(page);
  await finds(panel, false);
  await panel.getByLabel('Password for protected files (optional)').fill('warraq');
  await read(panel, [saved(LOCKED)], /^Added: 1\./);
  await finds(panel, true);
  await expect(urgent(panel)).toBeVisible();
});

test('a file met half written keeps its tags', async ({ page, stayLocal: _ }) => {
  const panel = await library(page);
  await read(panel, [saved(OPEN)], /^Added: 1\./);
  await tagged(panel);
  await read(panel, [saved(Buffer.from('%PDF-1.7 and no more of it yet'))], /^Added: 0\./);
  await finds(panel, false);
  await read(panel, [saved(OPEN)], /^Added: 1\./);
  await finds(panel, true);
  await expect(urgent(panel)).toBeVisible();
});

test('the app closed while later files were read: the next reading takes the words out', async ({ page, stayLocal: _ }) => {
  let panel = await library(page);
  await read(panel, [saved(OPEN)], /^Added: 1\./);
  await finds(panel, true);
  await panel.locator('input[type="file"][accept]').setInputFiles([saved(LOCKED), saved(SCAN, 'scan.pdf')]);
  await expect(panel.getByText(/scan\.pdf · /).first()).toBeVisible({ timeout: 60_000 });
  await page.reload();
  panel = await library(page);
  await read(panel, [saved(LOCKED)], /^Added: 0\./);
  await finds(panel, false);
});
