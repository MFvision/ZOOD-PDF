import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import type { Download, Locator, Page } from '@playwright/test';
import { chooseTool, documentStatus, openPdf, pageBox, test } from './helpers';
import { bigPdfFile } from './bigFile';
import { readable } from './pdfBytes';

// PROBE (not to be committed): a mark turned twice in the same breath, then Save.

const PAGES = 96;
const pane = (page: Page) => page.locator('.pane-end');
const embed = (page: Page) => page.locator('embedpdf-container');
const control = (page: Page, name: string) => pane(page).getByRole('button', { name, exact: true });
const saveButton = (page: Page) => page.getByRole('toolbar').getByRole('button', { name: 'Save', exact: true });
const angleField = (page: Page) => pane(page).getByRole('spinbutton', { name: 'Angle, in degrees' });

async function state(page: Page): Promise<{ pending: boolean; marks: { rotation: number; commitState: string }[] }> {
  return page.evaluate(async () => {
    type Tracked = { commitState?: string; object?: { rotation?: number } };
    type State = { hasPendingChanges?: boolean; byUid?: Record<string, Tracked> };
    type Registry = { getPlugin(id: string): { provides?: () => { getActiveDocumentId(): string; forDocument(id: string): { getState(): State } } } | null };
    const registry = await (document.querySelector('embedpdf-container') as unknown as { registry: Promise<Registry> }).registry;
    const id = registry.getPlugin('document-manager')?.provides?.().getActiveDocumentId() ?? '';
    const s = registry.getPlugin('annotation')?.provides?.().forDocument(id).getState();
    return {
      pending: s?.hasPendingChanges === true,
      marks: Object.values(s?.byUid ?? {})
        .filter((each) => each.object && 'rotation' in each.object)
        .map((each) => ({ rotation: each.object?.rotation ?? 0, commitState: each.commitState ?? '' })),
    };
  });
}

async function placeSignature(page: Page): Promise<void> {
  await page.goto('/');
  await openPdf(page, bigPdfFile('long-96.pdf', PAGES));
  await expect(documentStatus(page)).toContainText(`of ${PAGES}`);
  await chooseTool(page, 'Fill & sign');
  await control(page, 'Create a signature').click();
  const pad = embed(page).locator('canvas[style*="touch-action"]').first();
  await expect(pad).toBeVisible();
  const padBox = await pad.boundingBox();
  if (!padBox) throw new Error('no signature pad');
  await page.mouse.move(padBox.x + 30, padBox.y + 70);
  await page.mouse.down();
  for (const [x, y] of [[120, 62], [210, 74], [300, 64], [370, 70]] as const) await page.mouse.move(padBox.x + x, padBox.y + y, { steps: 6 });
  await page.mouse.up();
  await embed(page).getByRole('button', { name: 'Save', exact: true }).click();
  await control(page, 'Place signature').click();
  const offered = embed(page).getByAltText('Signature').first();
  await expect(offered).toBeVisible();
  await offered.click();
  const sheet = await pageBox(page);
  await page.mouse.move(sheet.x + sheet.width * 0.5, sheet.y + sheet.height * 0.5, { steps: 4 });
  await page.mouse.click(sheet.x + sheet.width * 0.5, sheet.y + sheet.height * 0.5);
  await expect(angleField(page)).toHaveValue('0');
  // Written into the view's file, and nothing left to write.
  await expect.poll(async () => JSON.stringify(await state(page))).toContain('"pending":false');
}

async function pressAll(page: Page, presses: readonly Locator[]): Promise<void> {
  const targets = await Promise.all(presses.map((press) => press.elementHandle()));
  await page.evaluate(async (list) => {
    const turn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
    for (const element of list) {
      if (!(element instanceof HTMLElement)) throw new Error('nothing to press');
      element.click();
      await turn();
    }
  }, targets);
}

const rotations = (bytes: Buffer) => [...readable(bytes).matchAll(/\/EPDFRotate\s+(-?[\d.]+)/g)].map((m) => m[1]);
const inks = (bytes: Buffer) => readable(bytes).split(/\/Subtype\s*\/Ink\b/).length - 1;

test('probe: a mark turned twice in the same breath, then Save', async ({ page, stayLocal: _ }) => {
  test.setTimeout(240_000);
  await placeSignature(page);
  console.log('PROBE before', JSON.stringify(await state(page)));
  const names = await page.evaluate(() => {
    const root = document.querySelector('embedpdf-container')?.shadowRoot;
    return [...(root?.querySelectorAll('button') ?? [])]
      .map((b) => b.getAttribute('aria-label') || b.getAttribute('title') || b.textContent?.trim() || '')
      .filter(Boolean)
      .slice(0, 80);
  });
  console.log('PROBE buttons', JSON.stringify(names));
  const downloads: Download[] = [];
  page.on('download', (d) => downloads.push(d));
  const right = pane(page).getByRole('button', { name: 'Turn right' });
  await pressAll(page, [right, right, saveButton(page)]);
  await expect.poll(() => downloads.length, { timeout: 100_000 }).toBe(1);
  const path = 'test-results/probe-turn-twice.pdf';
  await downloads[0]!.saveAs(path);
  const bytes = readFileSync(path);
  console.log('PROBE field', await angleField(page).inputValue());
  console.log('PROBE after', JSON.stringify(await state(page)));
  console.log('PROBE saved rotations', JSON.stringify(rotations(bytes)), 'inks', inks(bytes));
  console.log('PROBE status', await documentStatus(page).textContent());
});

test('probe: a mark turned and deleted in the same breath, then Save', async ({ page, stayLocal: _ }) => {
  test.setTimeout(240_000);
  await placeSignature(page);
  const downloads: Download[] = [];
  page.on('download', (d) => downloads.push(d));
  const right = pane(page).getByRole('button', { name: 'Turn right' });
  // One turn, and the Delete key in the next turn of the event loop.
  const handle = await right.elementHandle();
  await page.evaluate(async (element) => {
    const turn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
    (element as HTMLElement).click();
    await turn();
    const registry = await (document.querySelector('embedpdf-container') as unknown as {
      registry: Promise<{ getPlugin(id: string): { provides?: () => { getActiveDocumentId(): string; forDocument(id: string): { getSelectedAnnotations(): { object: { id: string; pageIndex: number } }[]; deleteAnnotation(page: number, id: string): void } } } | null }>;
    }).registry;
    const id = registry.getPlugin('document-manager')?.provides?.().getActiveDocumentId() ?? '';
    const scope = registry.getPlugin('annotation')?.provides?.().forDocument(id);
    const selected = scope?.getSelectedAnnotations()[0]?.object;
    if (!selected || !scope) throw new Error('nothing selected');
    scope.deleteAnnotation(selected.pageIndex, selected.id);
    await turn();
  }, handle);
  await saveButton(page).click();
  await expect.poll(() => downloads.length, { timeout: 100_000 }).toBe(1);
  const path = 'test-results/probe-turn-delete.pdf';
  await downloads[0]!.saveAs(path);
  const bytes = readFileSync(path);
  console.log('PROBE2 after', JSON.stringify(await state(page)));
  console.log('PROBE2 saved rotations', JSON.stringify(rotations(bytes)), 'inks', inks(bytes));
  await page.waitForTimeout(3000);
  console.log('PROBE2 later', JSON.stringify(await state(page)));
});
