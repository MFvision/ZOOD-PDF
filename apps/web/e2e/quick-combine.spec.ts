import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { corpus, test } from './helpers';
import { core } from './pdfBytes';
import { pdfOf, say } from './quickHost';
import type { Lang } from './quickHost';
import { openHolding, openQuick } from './quickWindow';
import type { QuickFile } from './quickWindow';

/**
 * Combine in the quick window makes one file of all it is given, so one file
 * that does not open keeps them all from it. The window then said the same of
 * every file: a plain one was called protected beside one that is (row L27 of
 * the bug list), and a good one "not a PDF" beside a damaged one. Each file's
 * line is about that file, no line shows the engine's own words, on hover
 * either (row L45), and a password typed for one file combines all of them.
 *
 * The files say by their length which they are: 1 page, 2, 3.
 */
const PLAIN: QuickFile = { name: 'plain.pdf', bytes: pdfOf(1) };
const DAMAGED: QuickFile = { name: 'damaged.pdf', bytes: Buffer.from('%PDF-1.7\nnothing of a PDF follows') };

/** A file of `pages` pages that asks for `openPassword`. */
async function locked(name: string, pages: number, openPassword: string): Promise<QuickFile> {
  const { call_static } = await core();
  const { blobs } = call_static('protect.set', JSON.stringify({ openPassword }), [new Uint8Array(pdfOf(pages))]);
  return { name, bytes: blobs[0]! };
}

const row = (page: Page, name: string) => page.locator('.quick-file').filter({ hasText: name }).locator('.quick-file-note');
const passwordBox = (page: Page, lang: Lang = 'en') => page.getByLabel(say(lang, 'quick.password'));
/** Every hover text of the window, for the engine's codes among them. */
const hovers = (page: Page) => page.locator('[title]').evaluateAll((all) => all.map((one) => one.getAttribute('title')).join('\n'));

/** What each page of a PDF says, by the engine. */
async function pagesIn(bytes: Uint8Array): Promise<string[]> {
  const { Document } = await core();
  const doc = Document.open(new Uint8Array(bytes));
  try {
    return Array.from({ length: doc.page_count() }, (_, page) => doc.extract_text(page).trim());
  } finally {
    doc.free();
  }
}

test.describe('quick Combine, where one of the files does not open', () => {
  for (const lang of ['en', 'ar'] as const) {
    for (const first of ['plain', 'protected'] as const) {
      test(`only the protected file is called so: ${lang}, the ${first} one first`, async ({ page, stayLocal: _ }) => {
        const files = [PLAIN, await locked('locked.pdf', 2, 'warraq')];
        await openQuick(page, { tool: 'combine', lang, files: first === 'plain' ? files : files.reverse() });
        await expect(page.getByText(say(lang, 'quick.lockedNote'))).toBeVisible();
        await expect(row(page, 'locked.pdf')).toHaveText(say(lang, 'quick.needsPassword'));
        await expect(row(page, 'plain.pdf')).toHaveText(say(lang, 'batch.state.waiting'));
        expect(await hovers(page)).not.toMatch(/E_[A-Z]/);
      });
    }
  }

  test('the password, wrong once and then right, combines every file in its order', async ({ page, stayLocal: _ }) => {
    const quick = await openQuick(page, { tool: 'combine', files: [await locked('locked.pdf', 2, 'warraq'), PLAIN] });
    await passwordBox(page).fill('a guess');
    await page.getByRole('button', { name: 'Run on 2 files' }).click();
    await expect(row(page, 'locked.pdf')).toHaveText(say('en', 'quick.wrongPassword'));
    await expect(row(page, 'plain.pdf')).toHaveText('Waiting');
    expect(await quick.written()).toHaveLength(0);
    await passwordBox(page).fill('warraq');
    await page.getByRole('button', { name: 'Run on 2 files' }).click();
    await expect.poll(async () => (await quick.written()).length).toBe(1);
    expect(await pagesIn((await quick.written())[0]!.bytes)).toEqual(['Page 1', 'Page 2', 'Page 1']);
  });

  test('two files with a password each are combined once both were typed', async ({ page, stayLocal: _ }) => {
    const quick = await openQuick(page, { tool: 'combine', files: [await locked('first.pdf', 3, 'one'), PLAIN, await locked('second.pdf', 2, 'two')] });
    await expect(row(page, 'first.pdf')).toHaveText(say('en', 'quick.needsPassword'));
    await expect(row(page, 'second.pdf')).toHaveText(say('en', 'quick.needsPassword'));
    await passwordBox(page).fill('one');
    await page.getByRole('button', { name: 'Run on 3 files' }).click();
    await expect(row(page, 'second.pdf')).toHaveText(say('en', 'quick.wrongPassword'));
    await expect(row(page, 'first.pdf')).toHaveText('Waiting');
    await passwordBox(page).fill('two');
    await page.getByRole('button', { name: 'Run on 3 files' }).click();
    await expect.poll(async () => (await quick.written()).length).toBe(1);
    expect(await pagesIn((await quick.written())[0]!.bytes)).toEqual(['Page 1', 'Page 2', 'Page 3', 'Page 1', 'Page 1', 'Page 2']);
  });

  // Many a bank's statement: it limits printing or copying, and opens for everybody.
  for (const first of ['limited', 'protected'] as const) {
    test(`a file that only limits printing is combined with one that asks for a password, the ${first} one first`, async ({ page, stayLocal: _ }) => {
      const limited: QuickFile = { name: 'limited.pdf', bytes: readFileSync(corpus('generated/variant-encrypted-aes256-owner-only.pdf')) };
      const files = [limited, await locked('locked.pdf', 2, 'warraq')];
      const quick = await openQuick(page, { tool: 'combine', files: first === 'limited' ? files : files.reverse() });
      await expect(row(page, 'limited.pdf')).toHaveText('Waiting');
      await passwordBox(page).fill('warraq');
      await page.getByRole('button', { name: 'Run on 2 files' }).click();
      await expect.poll(async () => (await quick.written()).length).toBe(1);
      const pages = await pagesIn((await quick.written())[0]!.bytes);
      expect(pages.filter((text) => /^Page [12]$/.test(text))).toEqual(['Page 1', 'Page 2']);
      expect(pages.length).toBeGreaterThan(2);
      await expect(page.getByRole('status')).toContainText('“locked.pdf” asks for a password. The combined file opens without one.');
      await expect(page.getByRole('status')).not.toContainText('limited.pdf');
    });
  }

  test('only the damaged file is called damaged, and no password is asked for', async ({ page, stayLocal: _ }) => {
    const quick = await openQuick(page, { tool: 'combine', files: [PLAIN, DAMAGED, await locked('locked.pdf', 2, 'warraq')] });
    await expect(row(page, 'damaged.pdf')).toHaveText(say('en', 'batch.error.notPdf'));
    await expect(row(page, 'plain.pdf')).toHaveText(say('en', 'quick.combine.another'));
    await expect(row(page, 'locked.pdf')).toHaveText(say('en', 'quick.combine.another'));
    await expect(passwordBox(page)).toHaveCount(0);
    expect(await hovers(page)).not.toMatch(/E_[A-Z]/);
    expect(await quick.written()).toHaveLength(0);
  });

  // Both run Combine themselves and open the quick window for the password. With the protected file alone in it,
  // the "combined" PDF would lack every other file.
  for (const [where, button] of [
    ['ring', 'Combine'],
    ['dropzone', 'Merge into one PDF'],
  ] as const) {
    test(`from the ${where === 'ring' ? 'ring' : 'drop panel'}, the window that asks for the password has all the files`, async ({ page, stayLocal: _ }) => {
      const opened = await openHolding(page, where, [PLAIN, await locked('locked.pdf', 2, 'warraq')]);
      await page.getByRole('button', { name: button, exact: true }).click();
      await expect.poll(() => opened.handedOn()).toEqual([{ tool: 'combine', files: ['plain.pdf', 'locked.pdf'] }]);
    });
  }
});
