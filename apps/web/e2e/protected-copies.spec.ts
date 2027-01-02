import { fileURLToPath } from 'node:url';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import type { Download, Page } from '@playwright/test';
import { unzipSync } from 'fflate';
import { chooseTool, corpus, embedTiles, openPdf, test } from './helpers';
import { callOn, core } from './pdfBytes';
import { openQuick } from './quickWindow';

/**
 * What is taken from a file that asks for a password opens without one: the
 * new file is written from scratch, and the password is not ours to put on it.
 * The app did that and said nothing (row L10 of the bug list; the quick window
 * has said it since G10). Someone who sends on three pages of a protected
 * contract has to know that anyone can open them. So every tool that makes a
 * file out of the open one says so, in words that stay until they are closed,
 * and says nothing of a file that opens for everybody anyway.
 */
const NAME = 'variant-encrypted-aes256.pdf';
const LOCKED = corpus(`generated/${NAME}`);
/** Protected by an owner's password alone: it opens for everybody. */
const LIMITED = corpus('generated/variant-encrypted-aes256-owner-only.pdf');
const PLAIN = corpus('generated/chrome-cairo-mixed-invoice.pdf');
const FORM = fileURLToPath(new URL('../../../tests/fixtures/forms/choices-plain.pdf', import.meta.url));

const pane = (page: Page) => page.locator('.pane-end');
const tiles = (page: Page) => page.locator('.organize-tile');
const tabs = (page: Page) => page.getByRole('tablist', { name: 'Open documents' }).getByRole('tab');
/** The words that stay: a banner over the document, not the three seconds of a toast. */
const said = (page: Page) => page.locator('.banner-open-copy');

/** A copy of `file` that asks for "warraq", as Protect makes one. */
async function locked(file: string, name: string): Promise<string> {
  const { call_static } = await core();
  const { blobs } = call_static('protect.set', JSON.stringify({ openPassword: 'warraq' }), [new Uint8Array(readFileSync(file))]);
  mkdirSync('test-results/protected-copies', { recursive: true });
  const path = `test-results/protected-copies/${name}`;
  writeFileSync(path, blobs[0]!);
  return path;
}

/** Opens a protected file, in a tab of its own beside what is open. */
async function openLocked(page: Page, file: string = LOCKED): Promise<void> {
  await page.locator('input[type="file"]').first().setInputFiles(file);
  const ask = page.getByRole('dialog');
  await ask.locator('input[type="password"]').fill('warraq');
  await page.keyboard.press('Enter');
  await expect(ask).toHaveCount(0);
  await expect.poll(() => embedTiles(page)).toBeGreaterThan(0);
}

/** Whether these bytes ask for a password: read by the engine, not by their looks. */
async function asks(bytes: Uint8Array): Promise<boolean> {
  mkdirSync('test-results/protected-copies', { recursive: true });
  const path = `test-results/protected-copies/made-${Math.random().toString(36).slice(2)}.pdf`;
  writeFileSync(path, bytes);
  try {
    await callOn('protect.inspect', path);
    const { Document } = await core();
    Document.open(new Uint8Array(bytes)).free();
    return false;
  } catch {
    return true;
  }
}

const bytesOf = async (download: Download) => new Uint8Array(readFileSync(await download.path()));

/** Presses `button` in the tool's pane and takes the file that comes of it. */
async function fileFrom(page: Page, button: string | RegExp): Promise<Uint8Array> {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    pane(page).getByRole('button', { name: button, exact: typeof button === 'string' }).click(),
  ]);
  return bytesOf(download);
}

async function arabic(page: Page): Promise<void> {
  await page.getByRole('menubar').getByRole('combobox', { name: 'Language' }).selectOption({ label: 'العربية' });
}

/** Drags page 1 onto a place in the tab bar, as a person does. */
async function dragPageTo(page: Page, target: string): Promise<void> {
  const from = (await tiles(page).nth(0).boundingBox())!;
  const to = (await page.locator(target).first().boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 40, from.y + 40, { steps: 5 });
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 10 });
  await expect(page.locator('.organize-drag-ghost')).toHaveText('Pages: 1');
  await page.mouse.up();
}

/** The menu of page `n` in the page panel beside the document, which is drawn in the viewer's own tree. */
async function panelMenu(page: Page, n: number): Promise<void> {
  const place = () =>
    page.evaluate((wanted) => {
      const root = document.querySelector('embedpdf-container')?.shadowRoot;
      const label = [...(root?.querySelectorAll('span') ?? [])].find(
        (span) => span.textContent?.trim() === String(wanted) && span.parentElement?.previousElementSibling?.querySelector('img'),
      );
      const box = label?.parentElement?.previousElementSibling?.getBoundingClientRect();
      return box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null;
    }, n);
  await expect.poll(place).not.toBeNull();
  const at = (await place())!;
  await page.mouse.click(at.x, at.y, { button: 'right' });
  await expect(page.getByRole('menu')).toBeVisible();
}

/** Another file's pages into the open one, through the button that asks for a file. */
async function choose(page: Page, press: () => Promise<void>, file: string): Promise<void> {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), press()]);
  await chooser.setFiles(file);
}

test.describe('what is taken from a protected file is said to open without its password', () => {
  test('Extract: the words stay until they are closed', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openLocked(page);
    await chooseTool(page, 'Organize pages');
    await tiles(page).nth(0).click();
    expect(await asks(await fileFrom(page, 'Extract as a new file'))).toBe(false);
    await expect(said(page)).toContainText(`“${NAME}” asks for a password. What was taken from it opens without one.`);
    // The toast that says where the pages went is gone after three seconds. This is still there.
    await expect(page.locator('.toast')).toHaveCount(0, { timeout: 8000 });
    await expect(said(page)).toBeVisible();
    await said(page).getByRole('button').click();
    await expect(said(page)).toHaveCount(0);
  });

  test('Split, in Arabic', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await arabic(page);
    await openLocked(page);
    await chooseTool(page, 'تنظيم الصفحات');
    await expect(tiles(page)).toHaveCount(3);
    const parts = unzipSync(await fileFrom(page, 'تقسيم وحفظ'));
    expect(Object.keys(parts)).toHaveLength(3);
    for (const part of Object.values(parts)) expect(await asks(part)).toBe(false);
    await expect(said(page)).toContainText(`يطلب «${NAME}» كلمة مرور، أما ما أُخذ منه فيُفتح من دونها.`);
  });

  test('Extract from the menu of a page beside the document', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openLocked(page);
    await panelMenu(page, 1);
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: 'Extract Pages' }).click()]);
    expect(await asks(await bytesOf(download))).toBe(false);
    await expect(said(page)).toContainText(`“${NAME}” asks for a password.`);
  });

  test('pages dragged to a tab of their own, and onto a file that opens for everybody; not onto a protected one', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openPdf(page, PLAIN);
    await openLocked(page, await locked(PLAIN, 'other-locked.pdf'));
    await openLocked(page);
    await expect(tabs(page)).toHaveCount(3);
    await chooseTool(page, 'Organize pages');
    await expect(tiles(page)).toHaveCount(3);

    // Onto the protected one: its own password keeps them.
    await dragPageTo(page, '[data-tab-drop]:has-text("other-locked")');
    await expect(page.getByText('The pages were copied to the end of that document.', { exact: false })).toBeVisible();
    await expect(said(page)).toHaveCount(0);

    // Onto the one anybody can open.
    await dragPageTo(page, '[data-tab-drop]:has-text("invoice")');
    await expect(said(page)).toContainText(`“${NAME}” asks for a password. Its pages in “chrome-cairo-mixed-invoice.pdf” open without one.`);
    await said(page).getByRole('button').click();

    // Onto "+": a document of their own.
    await dragPageTo(page, '[data-tab-drop="new"]');
    await expect(tabs(page)).toHaveCount(4);
    await expect(said(page)).toContainText(`“${NAME}” asks for a password. What was taken from it opens without one.`);
  });

  test('Combine names the files that ask, one or several', async ({ page, stayLocal: _ }) => {
    const other = await locked(PLAIN, 'other-locked.pdf');
    await page.goto('/');
    await openLocked(page);
    await chooseTool(page, 'Combine');
    const list = pane(page).locator('.combine-item');
    await pane(page).locator('input[type="file"]').setInputFiles(PLAIN);
    await expect(list).toHaveCount(2);
    await pane(page).getByRole('button', { name: /^Combine \d+ pages$/ }).click();
    await expect(said(page)).toContainText(`“${NAME}” asks for a password. The combined file opens without one.`);
    await expect.poll(() => embedTiles(page)).toBeGreaterThan(0);
    const [download] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Control+s')]);
    expect(await asks(await bytesOf(download))).toBe(false);

    // Two of three ask for one: both are named, in one sentence, and the third is not.
    await said(page).getByRole('button').click();
    await chooseTool(page, 'Combine');
    await expect(list).toHaveCount(1);
    await pane(page).locator('input[type="file"]').setInputFiles([LOCKED, other]);
    await expect(list).toHaveCount(3);
    for (const name of [NAME, 'other-locked.pdf']) {
      const entry = list.filter({ hasText: name });
      await entry.locator('input[type="password"]').fill('warraq');
      await entry.getByRole('button', { name: 'Unlock' }).click();
      await expect(entry).toContainText('page');
    }
    await pane(page).getByRole('button', { name: /^Combine \d+ pages$/ }).click();
    // Each name keeps its own direction: two Arabic ones would change places in an English sentence.
    const quoted = (name: string) => `“\u2068${name}\u2069”`;
    await expect(said(page)).toContainText(`${quoted(NAME)}, ${quoted('other-locked.pdf')} ask for a password. The combined file opens without one.`);
  });

  test('pages of a protected file put into an open one, by Insert and by Replace; not into a protected one', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openPdf(page, PLAIN);
    await chooseTool(page, 'Organize pages');
    await choose(page, () => pane(page).getByRole('button', { name: 'Insert pages from a file' }).click(), LOCKED);
    await pane(page).locator('input[type="password"]').fill('warraq');
    await pane(page).getByRole('button', { name: 'Insert', exact: true }).click();
    await expect(tiles(page)).toHaveCount(4);
    const inserted = `“${NAME}” asks for a password. Its pages in “chrome-cairo-mixed-invoice.pdf” open without one.`;
    await expect(said(page)).toContainText(inserted);
    // Out again, and no longer true: it goes with them.
    await page.keyboard.press('Control+z');
    await expect(tiles(page)).toHaveCount(1);
    await expect(said(page)).toHaveCount(0);
    await page.keyboard.press('Control+Shift+z');
    await expect(tiles(page)).toHaveCount(4);

    await tiles(page).nth(0).click({ button: 'right' });
    await choose(page, () => page.getByRole('menuitem', { name: 'Replace Page' }).click(), LOCKED);
    const ask = page.getByRole('dialog');
    await ask.locator('input[type="password"]').fill('warraq');
    await ask.getByRole('button', { name: 'Insert', exact: true }).click();
    await expect(tiles(page)).toHaveCount(6);
    await expect(said(page)).toContainText(inserted);
    await said(page).getByRole('button').click();

    // Into a file with a password of its own, which keeps them. (Opened with Organize closed: its own file box comes first.)
    await chooseTool(page, 'Compress');
    await openLocked(page, await locked(PLAIN, 'other-locked.pdf'));
    await chooseTool(page, 'Organize pages');
    await expect(tiles(page)).toHaveCount(1);
    await choose(page, () => pane(page).getByRole('button', { name: 'Insert pages from a file' }).click(), LOCKED);
    await pane(page).locator('input[type="password"]').fill('warraq');
    await pane(page).getByRole('button', { name: 'Insert', exact: true }).click();
    await expect(tiles(page)).toHaveCount(4);
    await expect(said(page)).toHaveCount(0);
  });

  test('an export says it where it says what was exported', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openLocked(page);
    await chooseTool(page, 'Export');
    await pane(page).getByRole('radio', { name: 'Text (.txt)' }).check();
    await fileFrom(page, 'Export');
    await expect(pane(page).getByRole('status')).toHaveText('Exported “variant-encrypted-aes256.txt”. It opens without a password.');
  });

  test('an archive copy says it before it is saved, and why', async ({ page, stayLocal: _ }) => {
    test.setTimeout(120_000);
    await page.goto('/');
    await openLocked(page);
    await chooseTool(page, 'Standards');
    await pane(page).getByRole('button', { name: 'Make a PDF/A copy' }).click();
    await expect(pane(page).locator('.standards-result')).toContainText('No password and no limits on printing or copying: a file of this kind cannot have them', { timeout: 60_000 });
    expect(await asks(await fileFrom(page, 'Save the copy'))).toBe(false);
  });

  test('a report on two versions says it of the protected one', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openLocked(page);
    await chooseTool(page, 'Compare');
    await pane(page).getByRole('radio', { name: 'Another PDF' }).check();
    await choose(page, () => pane(page).getByRole('button', { name: 'Choose a PDF…' }).click(), PLAIN);
    await pane(page).getByRole('button', { name: 'Compare', exact: true }).click();
    const [download] = await Promise.all([page.waitForEvent('download'), pane(page).getByRole('button', { name: 'Save the comparison (HTML)…' }).click()]);
    expect(download.suggestedFilename()).toMatch(/\.html$/);
    await expect(said(page)).toContainText(`“${NAME}” asks for a password. What was taken from it opens without one.`);
  });

  test('tables the AI tool found, saved as a sheet', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openLocked(page, await locked(PLAIN, 'locked-invoice.pdf'));
    await chooseTool(page, 'AI');
    const ai = pane(page);
    await ai.getByRole('button', { name: 'Model settings', exact: true }).first().click();
    await ai.getByRole('radio', { name: 'Ollama or LM Studio: a model server you install and run yourself' }).check();
    await ai.getByRole('button', { name: 'Back to the chat' }).click();
    await ai.getByRole('button', { name: 'Document tools' }).click();
    await ai.getByRole('radio', { name: 'Extract the tables' }).check();
    await ai.getByRole('button', { name: 'Find tables on this device — nothing is sent' }).click();
    const found = ai.getByRole('region', { name: 'Tables found on this device' });
    for (const button of ['Save as Excel (.xlsx)', 'Save as CSV']) {
      await Promise.all([page.waitForEvent('download'), found.getByRole('button', { name: button }).click()]);
      await expect(said(page)).toContainText('“locked-invoice.pdf” asks for a password. What was taken from it opens without one.');
      await said(page).getByRole('button').click();
      await expect(said(page)).toHaveCount(0);
    }
  });

  test('Combine in the quick window names the file that asks, and stays to be read', async ({ page, stayLocal: _ }) => {
    const quick = await openQuick(page, {
      tool: 'combine',
      files: [
        { name: 'plain.pdf', bytes: readFileSync(PLAIN) },
        { name: 'locked.pdf', bytes: readFileSync(LOCKED) },
      ],
    });
    await page.getByLabel('Password (only if the files are locked)').fill('warraq');
    await page.getByRole('button', { name: 'Run on 2 files' }).click();
    await expect.poll(async () => (await quick.written()).length).toBe(1);
    expect(await asks((await quick.written())[0]!.bytes)).toBe(false);
    await expect(page.getByRole('status').filter({ hasText: 'locked.pdf' })).toContainText('“locked.pdf” asks for a password. The combined file opens without one.');
    await expect(page.getByText('“plain.pdf” asks')).toHaveCount(0);
    // A window whose files simply went well is gone by then.
    await page.waitForTimeout(1600);
    expect(await quick.closed()).toBe(false);
  });

  test('flattening a protected form is refused, and the reason is said', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openLocked(page, await locked(FORM, 'locked-form.pdf'));
    await chooseTool(page, 'Prepare form');
    await pane(page).getByRole('button', { name: 'Flatten form' }).click();
    await expect(page.getByRole('alert')).toContainText('This form is protected. Flattening writes the file from scratch and would lose the protection; remove it with Protect first if you want the form flattened.');
  });

  test('nothing is said of a file that opens for everybody', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    for (const [index, file] of [PLAIN, LIMITED].entries()) {
      await page.locator('input[type="file"]').first().setInputFiles(file);
      await expect(tabs(page)).toHaveCount(index + 1);
      if (index === 0) await expect.poll(() => embedTiles(page)).toBeGreaterThan(0);
      await chooseTool(page, 'Organize pages');
      await expect(tabs(page).nth(index)).toHaveAttribute('aria-selected', 'true');
      await expect(tiles(page)).toHaveCount(1);
      await tiles(page).nth(0).click();
      expect(await asks(await fileFrom(page, 'Extract as a new file'))).toBe(false);
      await expect(page.locator('.toast')).toBeVisible();
      await expect(said(page)).toHaveCount(0);
      await chooseTool(page, 'Export');
      await pane(page).getByRole('radio', { name: 'Text (.txt)' }).check();
      await fileFrom(page, 'Export');
      await expect(pane(page).getByRole('status')).toHaveText(/^Exported “[^”]+”\.$/);
    }
  });
});
