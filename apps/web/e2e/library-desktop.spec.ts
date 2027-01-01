import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { base64, deletePage, desktop, onDesk, saveButton, shows } from './desk';
import { corpus, documentStatus, test } from './helpers';

/**
 * A file added to the Library in this session, on the desktop (the host is the
 * stand-in of `desk.ts`): its search result opens the file at its path as it is
 * now. It opened the copy from when it was added, over work saved since
 * (the checker, 2027-01-01).
 */

const PATH = '/Users/me/three.pdf';
const THREE = readFileSync(corpus('generated/chrome-notonaskh-justified-3pages.pdf'));
const OTHER = readFileSync(corpus('realworld/A_arwikibooks_mediawiki_guide_word2007.pdf'));
const OTHER_PAGES = 50;

test.setTimeout(120_000);

/** The app with three.pdf on the disk, added to the Library by its own button. */
async function added(page: Page): Promise<void> {
  await page.addInitScript((path) => {
    localStorage.setItem('warraq.preferences', JSON.stringify({ lang: 'en' }));
    const desk = () => (window as unknown as { __desk: { files: Record<string, string> } }).__desk;
    let index: Uint8Array | null = null;
    (window as unknown as { __plays: unknown }).__plays = {
      'plugin:dialog|open': () => [path],
      library_read_file: ({ path: asked }: { path: string }) => {
        const held = desk().files[asked];
        if (held === undefined) throw new Error(`E_IO: ${asked}: no such file`);
        return Uint8Array.from(atob(held), (c) => c.charCodeAt(0)).buffer;
      },
      library_stat: () => ({ exists: true, size: 1, modified: 1 }),
      library_places_remember: () => null,
      library_watch_stop: () => null,
      library_index_list: () => [],
      library_index_path: () => '',
      library_index_load: () => (index ? index.slice().buffer : Promise.reject(new Error('E_MISSING: no such index'))),
      library_index_save: (bytes: Uint8Array) => (index = bytes.slice()).length,
      library_index_delete: () => false,
    };
  }, PATH);
  await desktop(page, { files: { [PATH]: base64(THREE) }, savePath: PATH });
  await page.locator('.home .tool-cards-grid .tool-card', { hasText: 'Library' }).click();
  const library = page.locator('.pane-end');
  await library.getByText(/^Add files/i).first().click();
  await expect(library.getByText(/^Added: \d+\./)).toContainText('Added: 1.', { timeout: 60_000 });
}

/** Presses the search result of three.pdf's last page. */
async function pressHit(page: Page): Promise<void> {
  const library = page.locator('.pane-end');
  const field = library.getByRole('searchbox', { name: 'Search the library' });
  if (!(await field.isVisible())) await library.getByRole('button', { name: /^Library/ }).click();
  await field.fill('الثالث');
  await library.locator('.library-hit-open').first().click();
}

/** How often the file was read from its path by the Library. */
const reads = (page: Page) => onDesk(page, (desk) => desk.calls.filter((call) => call.cmd === 'library_read_file').length);

test('a file saved by another program since it was added opens as it is now', async ({ page, stayLocal: _ }) => {
  await added(page);
  await onDesk(page, (desk, [path, now]) => void (desk.files[path] = now), [PATH, base64(OTHER)] as [string, string]);
  await pressHit(page);
  await shows(page, OTHER_PAGES);
});

test('work saved in ZOOD stays when the search result is pressed again', async ({ page, stayLocal: _ }) => {
  await added(page);
  await pressHit(page);
  await shows(page, 3);
  await deletePage(page, 1, 2);
  await saveButton(page).click();
  await expect(documentStatus(page)).not.toContainText('Edited');
  const before = await reads(page);
  await pressHit(page);
  await expect.poll(() => reads(page)).toBeGreaterThan(before);
  // The tab takes a moment to take another file, so the old pages would come late.
  await page.waitForTimeout(1500);
  await shows(page, 2);
  await expect(documentStatus(page)).not.toContainText('Edited');
});

test('work not saved yet stays when the search result is pressed again', async ({ page, stayLocal: _ }) => {
  await added(page);
  await pressHit(page);
  await shows(page, 3);
  await deletePage(page, 1, 2);
  await pressHit(page);
  await page.waitForTimeout(1500);
  await shows(page, 2);
  await expect(documentStatus(page)).toContainText('Edited');
});

test('a file deleted since it was added is said to be gone', async ({ page, stayLocal: _ }) => {
  await added(page);
  await onDesk(page, (desk, path) => void delete desk.files[path], PATH);
  await pressHit(page);
  await expect(page.locator('.pane-end').getByRole('alert').filter({ hasText: 'three.pdf is not where it was.' })).toBeVisible();
  await expect(page.getByRole('tablist', { name: 'Open documents' })).toHaveCount(0);
});
