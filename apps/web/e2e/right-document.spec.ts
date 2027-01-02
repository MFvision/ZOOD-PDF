import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { embedDocument, showWholePage, test } from './helpers';
import { readSaved } from './bigFile';
import { base64, desktop, give, inFront, onDesk, saveButton, sheets, shows, tabsOf } from './desk';
import { drag, dragAcross, lineOf, marksOn, press, tool } from './markProof';

/**
 * The document on the page is the one whose tab is in front, and what is done
 * to it is in the file Save writes.
 *
 * ZOOD comes up with last time's tabs while the page view is still starting.
 * A file that arrived in that time had its tab and its name in front, and the
 * view, once started, opened the document it had been made with: the one from
 * before. A mark made then was made on that one; Save said "done", and wrote
 * the new file without it (found in the installed Windows app, 2027-01-01).
 * Up to 0.4.45 Save read the view itself, so the other document's pages were
 * written over the file just opened.
 */

/** PDFium's numbers for them. The sample's first page has a form field of its own, which is a mark too. */
const HIGHLIGHT = 9;
const RECTANGLE = 5;
const AT = 'C:\\Users\\me\\Documents\\';
const OLD = `${AT}old.pdf`;
const NEW = `${AT}new.pdf`;
const MORE = `${AT}more.pdf`;
const last = (...paths: string[]) => ({ tabs: paths.map((path) => ({ path, page: 1, group: null })), groups: [] as [], active: 0 });
const files: Record<string, string> = { [OLD]: base64(sheets(3, 'Older')), [NEW]: base64(sheets(5, 'Newer')), [MORE]: base64(sheets(7, 'Third')) };
const settings = { startWith: 'reopen', hiddenHomeSections: [] };

/** Holds the page view's own engine back, as a slow or busy computer does, until the answer is called. */
async function viewStartsLate(page: Page): Promise<() => void> {
  let go = (): void => undefined;
  const held = new Promise<void>((resolve) => {
    go = resolve;
  });
  await page.route(/pdfium-[^/]*\.wasm/, async (route) => {
    await held;
    await route.continue();
  });
  return go;
}

/** The app as it was left, with `old.pdf` in front, and its page view not ready yet. */
async function startsWithOld(page: Page, also: string[] = []): Promise<() => void> {
  const go = await viewStartsLate(page);
  await desktop(page, { files, session: last(OLD, ...also), settings, savePath: '=' });
  await expect(inFront(page)).toContainText('old');
  await shows(page, 3);
  return go;
}

/** The view shows this document, a line of it is highlighted, and Save writes that and nothing else. */
async function isTheDocument(page: Page, path: string, pages: number, word: string): Promise<void> {
  await shows(page, pages);
  await expect.poll(async () => (await embedDocument(page)).pages, 'the document on the page is the one in front').toBe(pages);
  await showWholePage(page);
  const copy = test.info().outputPath('on-screen.pdf');
  writeFileSync(copy, Buffer.from(files[path]!, 'base64'));
  await tool(page, 'en', 'tool.comment');
  await press(page, 'en', 'action.highlight');
  await dragAcross(page, 'en', await lineOf(copy, `${word} 1`));
  await expect.poll(async () => (await marksOn(page)).filter((mark) => mark.type === HIGHLIGHT).length).toBe(1);
  await expect(inFront(page)).toContainText('•');
  const before = await onDesk(page, (desk) => ({ ...desk.files }));
  await saveButton(page).click();
  await expect(inFront(page)).not.toContainText('•');
  const after = await onDesk(page, (desk) => ({ ...desk.files }));
  for (const other of Object.keys(files)) if (other !== path) expect(after[other] === before[other], `${other} is as it was`).toBe(true);
  const written = Buffer.from(after[path]!, 'base64');
  const read = await readSaved(written);
  expect(read.pages).toBe(pages);
  expect(read.text[0]).toContain(`${word} 1`);
  expect(written.includes('/Highlight'), 'the mark is in the saved file').toBe(true);
}

test('a PDF double-clicked while last time’s tab is coming back is the one on the page', async ({ page, stayLocal: _ }) => {
  const go = await startsWithOld(page);
  await onDesk(page, (desk, path) => desk.arrive([path]), NEW);
  await expect(inFront(page)).toContainText('new');
  go();
  await isTheDocument(page, NEW, 5, 'Newer');
});

test('of two double-clicked one after the other, the last is the one on the page', async ({ page, stayLocal: _ }) => {
  const go = await startsWithOld(page);
  await onDesk(page, (desk, path) => desk.arrive([path]), NEW);
  await expect(inFront(page)).toContainText('new');
  await onDesk(page, (desk, path) => desk.arrive([path]), MORE);
  await expect(inFront(page)).toContainText('more');
  go();
  await isTheDocument(page, MORE, 7, 'Third');
});

test('several files chosen together while last time’s tab is coming back: the one in front is on the page', async ({ page, stayLocal: _ }) => {
  const go = await startsWithOld(page);
  await onDesk(page, (desk, paths) => desk.arrive(paths), [NEW, MORE]);
  await expect(tabsOf(page)).toHaveCount(3);
  await expect(inFront(page)).toContainText('more');
  go();
  await isTheDocument(page, MORE, 7, 'Third');
});

test('ZOOD started by double-clicking several files: the one in front is on the page', async ({ page, stayLocal: _ }) => {
  const go = await viewStartsLate(page);
  await desktop(page, { files, waiting: [NEW, MORE], session: last(OLD), settings, savePath: '=' });
  await expect(tabsOf(page)).toHaveCount(3);
  await expect(inFront(page)).toContainText('more');
  go();
  await isTheDocument(page, MORE, 7, 'Third');
});

test('a tab clicked while last time’s tab is coming back is the one on the page', async ({ page, stayLocal: _ }) => {
  const go = await startsWithOld(page, [NEW]);
  await tabsOf(page).filter({ hasText: 'new' }).click();
  await expect(inFront(page)).toContainText('new');
  go();
  await isTheDocument(page, NEW, 5, 'Newer');
});

test('in a browser, a file opened or dropped while the one before is coming up is the one on the page', async ({ page, stayLocal: _ }) => {
  for (const way of ['open', 'drop'] as const) {
    const go = await viewStartsLate(page);
    await page.goto('/');
    await give(page, 'old.pdf', sheets(3, 'Older'));
    await shows(page, 3);
    if (way === 'open') await give(page, 'new.pdf', sheets(5, 'Newer'));
    else {
      await page.evaluate((text) => {
        const moved = new DataTransfer();
        moved.items.add(new File([Uint8Array.from(atob(text), (c) => c.charCodeAt(0))], 'new.pdf', { type: 'application/pdf' }));
        (window as unknown as { __moved: DataTransfer }).__moved = moved;
        window.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: moved, clientX: 300, clientY: 300 }));
      }, base64(sheets(5, 'Newer')));
      // On "Open", not on "Combine" beside it.
      const zone = page.locator('.drop-zone-open');
      await expect(zone).toBeVisible();
      const box = (await zone.boundingBox())!;
      await page.evaluate(
        (at) => {
          const moved = (window as unknown as { __moved: DataTransfer }).__moved;
          for (const kind of ['dragover', 'drop']) window.dispatchEvent(new DragEvent(kind, { bubbles: true, cancelable: true, dataTransfer: moved, ...at }));
        },
        { clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 },
      );
    }
    await expect(inFront(page)).toContainText('new');
    go();
    await shows(page, 5);
    await expect.poll(async () => (await embedDocument(page)).pages, `${way}: the document on the page is the one in front`).toBe(5);
  }
});

/**
 * The second lock: whatever brings another document onto the page, Save never
 * says "saved" of a file without what was just done there. Nothing in the app
 * does this any more, so the test does it itself, behind the app's back.
 */
test('Save refuses while the page shows another document than the one in front', async ({ page, stayLocal: _ }) => {
  await desktop(page, { files, waiting: [NEW], settings, savePath: '=' });
  await expect(inFront(page)).toContainText('new');
  await expect.poll(async () => (await embedDocument(page)).pages).toBe(5);
  await page.evaluate(async (text) => {
    interface Manager {
      openDocumentBuffer(given: object): { toPromise(): Promise<{ documentId: string; task: { toPromise(): Promise<unknown> } }> };
      setActiveDocument(id: string): void;
    }
    const registry = await (document.querySelector('embedpdf-container') as unknown as { registry: Promise<{ getPlugin(id: string): { provides(): Manager } }> }).registry;
    const manager = registry.getPlugin('document-manager').provides();
    const bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
    const opened = await manager.openDocumentBuffer({ buffer: bytes.buffer, name: 'old.pdf', autoActivate: false }).toPromise();
    await opened.task.toPromise();
    manager.setActiveDocument(opened.documentId);
  }, files[OLD]!);
  await expect.poll(async () => (await embedDocument(page)).pages).toBe(3);
  await showWholePage(page);
  await tool(page, 'en', 'tool.comment');
  await press(page, 'en', 'action.rectangle');
  await drag(page, [0.3, 0.3], [0.6, 0.5]);
  await expect.poll(async () => (await marksOn(page)).filter((mark) => mark.type === RECTANGLE).length).toBe(1);
  await saveButton(page).click();
  await expect(page.getByText(/^Not saved: the file is still being updated/)).toBeVisible();
  await expect(inFront(page), 'and the work still counts as not saved').toContainText('•');
  const after = await onDesk(page, (desk) => ({ ...desk.files }));
  expect(after[NEW] === files[NEW], 'nothing was written').toBe(true);
});
