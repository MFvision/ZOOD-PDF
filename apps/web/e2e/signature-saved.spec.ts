import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { INVOICE, chooseTool, openPdf, pageBox, showWholePage, test } from './helpers';
import { INSTALLED } from './installed';
import { core } from './pdfBytes';

/**
 * The person's own signature in Fill & sign (the owner, 2026-12-21):
 *
 * - "It doesn't remember my signature": a signature drawn once is offered
 *   again after the app is closed and opened, as a picture to click, and can
 *   be removed. It lived only in the memory of the viewer that drew it.
 * - "It doesn't give me a tool to edit the signature angle": a placed
 *   signature turns, by the round handle or the panel's buttons, and the
 *   saved file shows it turned in another reader — checked here by drawing
 *   the saved page with the app's own engine, which is not the one that
 *   wrote it, and measuring which way the new ink runs.
 */

const embed = (page: Page) => page.locator('embedpdf-container');
const pane = (page: Page) => page.locator('.pane-end');
const pad = (page: Page, index: number) => embed(page).locator('canvas[style*="touch-action"]').nth(index);
const offered = (page: Page) => embed(page).getByAltText('Signature');
const angleField = (page: Page) => pane(page).getByRole('spinbutton', { name: 'Angle, in degrees' });

/** A long, nearly flat stroke: the way it runs is the way the signature lies. */
async function drawSignature(page: Page): Promise<void> {
  const box = await pad(page, 0).boundingBox();
  if (!box) throw new Error('no signature pad');
  const points: [number, number][] = [[30, 70], [120, 62], [210, 74], [300, 64], [370, 70]];
  await page.mouse.move(box.x + points[0]![0], box.y + points[0]![1]);
  await page.mouse.down();
  for (const [x, y] of points.slice(1)) await page.mouse.move(box.x + x, box.y + y, { steps: 6 });
  await page.mouse.up();
}

async function openFillSign(page: Page, file: string): Promise<void> {
  await openPdf(page, file);
  await chooseTool(page, 'Fill & sign');
}

/**
 * How many signatures this browser has kept (the store of
 * `embed/savedSignatures.ts`), or -1 when it cannot be read.
 *
 * Keeping a new signature is a read and then a write, some tens of
 * milliseconds after Save is pressed. No person closes the app that fast; a
 * test does. "A typed signature turns by the buttons alone" reloaded in that
 * moment, found no signature offered, and failed four of GitHub's seven builds
 * of 2026-12-21; here it took a browser slowed six times to see it once. So
 * these tests close the app when the signature is kept, as it is for a person.
 */
async function keptSignatures(page: Page): Promise<number> {
  // The desktop app keeps them in a sealed file of its own, not in the browser's store.
  if (INSTALLED) {
    return page.evaluate(async () => {
      const host = (window as unknown as { __TAURI_INTERNALS__: { invoke(command: string): Promise<string | null> } }).__TAURI_INTERNALS__;
      const kept = JSON.parse((await host.invoke('saved_signatures_get')) ?? '{}') as { entries?: unknown[] };
      return kept.entries?.length ?? 0;
    });
  }
  return page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const opening = indexedDB.open('zood-signatures', 1);
        // Not there yet: nothing is kept, and this look must not be what makes it.
        opening.onupgradeneeded = () => opening.transaction?.abort();
        opening.onerror = () => resolve(0);
        opening.onsuccess = () => {
          const db = opening.result;
          const done = (count: number) => {
            db.close();
            resolve(count);
          };
          try {
            const read = db.transaction('entries', 'readonly').objectStore('entries').get('saved');
            read.onsuccess = () => {
              const kept = (read.result as { value?: { entries?: unknown } } | undefined)?.value?.entries;
              done(Array.isArray(kept) ? kept.length : 0);
            };
            read.onerror = () => done(-1);
          } catch {
            done(-1);
          }
        };
      }),
  );
}

/** Where on the page a placed signature goes: the empty foot of the invoice (or wherever `at` says). */
async function placeOffered(page: Page, at: [number, number] = [0.5, 0.9]): Promise<void> {
  await pane(page).getByRole('button', { name: 'Place signature', exact: true }).click();
  await expect(offered(page).first()).toBeVisible();
  await offered(page).first().click();
  await showWholePage(page);
  const sheet = await pageBox(page);
  const x = sheet.x + sheet.width * at[0];
  const y = sheet.y + sheet.height * at[1];
  await page.mouse.move(x, y, { steps: 4 });
  await page.mouse.click(x, y);
  await expect(embed(page).locator('[data-epdf-rotation-handle]')).toBeVisible();
}

/** Drags EmbedPDF's round handle around the selected mark's middle, clockwise by `degrees`. */
async function dragHandle(page: Page, degrees: number): Promise<void> {
  const geometry = await page.evaluate(() => {
    const root = document.querySelector('embedpdf-container')?.shadowRoot;
    const handle = root?.querySelector('[data-epdf-rotation-handle]')?.getBoundingClientRect();
    const first = root?.querySelector('[data-epdf-handle="nw"]')?.getBoundingClientRect();
    const last = root?.querySelector('[data-epdf-handle="se"]')?.getBoundingClientRect();
    if (!handle || !first || !last) return null;
    return {
      hx: handle.x + handle.width / 2,
      hy: handle.y + handle.height / 2,
      cx: (first.x + last.right) / 2,
      cy: (first.y + last.bottom) / 2,
    };
  });
  if (!geometry) throw new Error('nothing selected to turn');
  const radius = Math.hypot(geometry.hx - geometry.cx, geometry.hy - geometry.cy);
  const start = Math.atan2(geometry.hx - geometry.cx, -(geometry.hy - geometry.cy));
  await page.mouse.move(geometry.hx, geometry.hy);
  await page.mouse.down();
  for (let step = 1; step <= 12; step += 1) {
    const turn = start + (degrees * Math.PI * step) / (180 * 12);
    await page.mouse.move(geometry.cx + radius * Math.sin(turn), geometry.cy - radius * Math.cos(turn));
  }
  await page.mouse.up();
}

/** The marks EmbedPDF holds on the first page: their kind and angle, read from its own state. */
async function marks(page: Page): Promise<{ type: number; rotation: number; subject: string }[]> {
  return page.evaluate(async () => {
    type State = { pages?: Record<number, string[]>; byUid?: Record<string, { object?: { type?: number; rotation?: number; subject?: string } }> };
    type Registry = { getPlugin(id: string): { provides?: () => { getActiveDocumentId(): string; forDocument(id: string): { getState(): State } } } | null };
    const registry = await (document.querySelector('embedpdf-container') as unknown as { registry: Promise<Registry> }).registry;
    const id = registry.getPlugin('document-manager')?.provides?.().getActiveDocumentId() ?? '';
    const state = registry.getPlugin('annotation')?.provides?.().forDocument(id).getState();
    return (state?.pages?.[0] ?? []).map((uid) => {
      const object = state?.byUid?.[uid]?.object;
      return { type: object?.type ?? -1, rotation: object?.rotation ?? 0, subject: object?.subject ?? '' };
    });
  });
}

async function save(page: Page, name: string): Promise<string> {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('toolbar').getByRole('button', { name: 'Save' }).click(),
  ]);
  const path = `test-results/signature-saved-${name}.pdf`;
  await download.saveAs(path);
  return path;
}

interface Drawn {
  width: number;
  height: number;
  rgba: Uint8Array;
}

/** The first page as the app's own engine draws it (not PDFium, which wrote the signature). */
async function draw(path: string): Promise<Drawn> {
  const { Document } = (await core()) as unknown as {
    Document: { open(bytes: Uint8Array): { render_page(index: number, scale: number): Drawn & { free(): void }; free(): void } };
  };
  const doc = Document.open(new Uint8Array(readFileSync(path)));
  try {
    const rendered = doc.render_page(0, 2);
    const drawn = { width: rendered.width, height: rendered.height, rgba: rendered.rgba.slice() };
    rendered.free();
    return drawn;
  } finally {
    doc.free();
  }
}

/**
 * Which way the ink added between two drawings of a page runs: the angle of
 * its long axis in degrees, clockwise from pointing right as the page is
 * seen, from 0 up to 180 — and how many pixels changed.
 */
function inkDirection(before: Drawn, after: Drawn): { angle: number; pixels: number } {
  expect([after.width, after.height]).toEqual([before.width, before.height]);
  let n = 0;
  let sx = 0;
  let sy = 0;
  const xs: number[] = [];
  const ys: number[] = [];
  for (let y = 0; y < after.height; y += 1) {
    for (let x = 0; x < after.width; x += 1) {
      const at = (y * after.width + x) * 4;
      const changed = Math.abs((after.rgba[at] ?? 0) - (before.rgba[at] ?? 0)) + Math.abs((after.rgba[at + 1] ?? 0) - (before.rgba[at + 1] ?? 0));
      if (changed > 120) {
        n += 1;
        sx += x;
        sy += y;
        xs.push(x);
        ys.push(y);
      }
    }
  }
  if (n === 0) return { angle: Number.NaN, pixels: 0 };
  const mx = sx / n;
  const my = sy / n;
  let xx = 0;
  let yy = 0;
  let xy = 0;
  for (let i = 0; i < n; i += 1) {
    const dx = (xs[i] ?? 0) - mx;
    const dy = (ys[i] ?? 0) - my;
    xx += dx * dx;
    yy += dy * dy;
    xy += dx * dy;
  }
  // The long axis of the cloud of changed pixels; y grows downwards, so a positive angle is clockwise.
  const angle = (0.5 * Math.atan2(2 * xy, xx - yy) * 180) / Math.PI;
  return { angle: (angle + 180) % 180, pixels: n };
}

/** How far two directions are apart, as lines (0 and 180 are the same line). */
const apart = (a: number, b: number) => {
  const d = Math.abs(a - b) % 180;
  return Math.min(d, 180 - d);
};

test('a drawn signature is remembered after the app is reopened, tilts, and is saved at that angle', async ({ page, stayLocal: _ }) => {
  await page.goto('/');
  await openFillSign(page, INVOICE);
  await pane(page).getByRole('button', { name: 'Create a signature', exact: true }).click();
  await expect(pad(page, 0)).toBeVisible();
  await drawSignature(page);
  // Only the signature, no initials: Save was grey until both were drawn.
  await embed(page).getByRole('button', { name: 'Save', exact: true }).click();
  await pane(page).getByRole('button', { name: 'Place signature', exact: true }).click();
  await expect(offered(page)).toHaveCount(1);
  await expect.poll(() => keptSignatures(page)).toBe(1);

  // The app is closed and opened again.
  await page.reload();
  await openFillSign(page, INVOICE);
  await placeOffered(page);
  expect(await marks(page)).toEqual([{ type: 15, rotation: 0, subject: 'Signature' }]);

  // The panel shows the angle of what is selected; the handle turns it.
  await expect(angleField(page)).toHaveValue('0');
  await dragHandle(page, 30);
  await expect.poll(async () => (await marks(page))[0]?.rotation).toBeGreaterThan(26);
  const dragged = (await marks(page))[0]?.rotation ?? 0;
  expect(dragged).toBeLessThan(34);
  await expect(angleField(page)).toHaveValue(String(dragged));

  // The buttons go to the next fifteen either way; Undo takes a turn back, Redo makes it again.
  await pane(page).getByRole('button', { name: 'Turn right' }).click();
  await expect(angleField(page)).toHaveValue(dragged < 30 ? '30' : '45');
  await pane(page).getByRole('button', { name: 'Turn left' }).click();
  if (dragged >= 30) await expect(angleField(page)).toHaveValue('30');
  await angleField(page).fill('60');
  await expect.poll(async () => (await marks(page))[0]?.rotation).toBe(60);
  await angleField(page).fill('30');
  await expect.poll(async () => (await marks(page))[0]?.rotation).toBe(30);
  await embed(page).getByRole('button', { name: 'Undo' }).click();
  await expect.poll(async () => (await marks(page))[0]?.rotation).toBe(60);
  await embed(page).getByRole('button', { name: 'Redo' }).click();
  await expect.poll(async () => (await marks(page))[0]?.rotation).toBe(30);

  // Saved: another engine draws the new ink running 30° clockwise.
  const saved = await save(page, 'tilted');
  const direction = inkDirection(await draw(INVOICE), await draw(saved));
  expect(direction.pixels).toBeGreaterThan(300);
  expect(apart(direction.angle, 30), `the ink runs at ${direction.angle}°`).toBeLessThan(4);

  // Reopened: the signature is there at that angle, and can still be turned.
  await page.reload();
  await openPdf(page, saved);
  await expect.poll(() => marks(page)).toEqual([{ type: 15, rotation: 30, subject: 'Signature' }]);
});

test('a typed signature turns by the buttons alone, on a page that is itself turned', async ({ page, stayLocal: _ }) => {
  // The same invoice with its page turned a quarter (/Rotate 90).
  const { Document } = (await core()) as unknown as {
    Document: { open(bytes: Uint8Array): { call(op: string, args: string, blobs: Uint8Array[]): unknown; save(): Uint8Array; free(): void } };
  };
  const source = Document.open(new Uint8Array(readFileSync(INVOICE)));
  source.call('pages.rotate', JSON.stringify({ pages: [0], quarterTurns: 1 }), []);
  const sideways = 'test-results/signature-saved-sideways-source.pdf';
  mkdirSync('test-results', { recursive: true });
  writeFileSync(sideways, source.save());
  source.free();

  await page.goto('/');
  await openFillSign(page, sideways);
  await pane(page).getByRole('button', { name: 'Create a signature', exact: true }).click();
  await embed(page).getByRole('button', { name: 'Type', exact: true }).click();
  await embed(page).getByPlaceholder('e.g. John Smith').fill('Test Signer');
  await embed(page).getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => keptSignatures(page)).toBe(1);

  await page.reload();
  await openFillSign(page, sideways);
  // The empty strip along the top of the page as it is seen now.
  await placeOffered(page, [0.5, 0.12]);
  // Upright as the page is seen: a quarter turn back against the page as stored.
  await expect.poll(() => marks(page)).toEqual([{ type: 13, rotation: 270, subject: 'Signature' }]);
  await expect(angleField(page)).toHaveValue('0');

  // In the saved file the name is there (it was an empty frame) and reads level.
  const upright = await save(page, 'sideways-upright');
  const flat = inkDirection(await draw(sideways), await draw(upright));
  expect(flat.pixels).toBeGreaterThan(200);
  expect(apart(flat.angle, 0), `the name runs at ${flat.angle}°`).toBeLessThan(4);

  // Two presses, from the keyboard: 30° clockwise as seen.
  await pane(page).getByRole('button', { name: 'Turn right' }).focus();
  await page.keyboard.press('Enter');
  await expect(angleField(page)).toHaveValue('15');
  await page.keyboard.press('Enter');
  await expect(angleField(page)).toHaveValue('30');
  expect((await marks(page))[0]?.rotation).toBe(300);
  const tilted = await save(page, 'sideways-tilted');
  const direction = inkDirection(await draw(sideways), await draw(tilted));
  expect(direction.pixels).toBeGreaterThan(200);
  expect(apart(direction.angle, 30), `the name runs at ${direction.angle}°`).toBeLessThan(4);
});

/** The invoice with its page turned `quarterTurns` (/Rotate), written beside the results. */
async function turnedInvoice(quarterTurns: number): Promise<string> {
  const { Document } = (await core()) as unknown as {
    Document: { open(bytes: Uint8Array): { call(op: string, args: string, blobs: Uint8Array[]): unknown; save(): Uint8Array; free(): void } };
  };
  const source = Document.open(new Uint8Array(readFileSync(INVOICE)));
  source.call('pages.rotate', JSON.stringify({ pages: [0], quarterTurns }), []);
  const path = `test-results/signature-saved-turned-${quarterTurns}.pdf`;
  mkdirSync('test-results', { recursive: true });
  writeFileSync(path, source.save());
  source.free();
  return path;
}

/** The box a mark takes on the page as stored, and that page's size. */
async function markBox(page: Page): Promise<{ x: number; y: number; right: number; bottom: number; width: number; height: number }> {
  return page.evaluate(async () => {
    type Rect = { origin: { x: number; y: number }; size: { width: number; height: number } };
    type State = { byUid: Record<string, { object: { rect: Rect } }> };
    type Plugin = {
      getActiveDocumentId(): string;
      getActiveDocument(): { pages: { size: { width: number; height: number } }[] };
      forDocument(id: string): { getState(): State };
    };
    type Registry = { getPlugin(id: string): { provides(): Plugin } };
    const registry = await (document.querySelector('embedpdf-container') as unknown as { registry: Promise<Registry> }).registry;
    const documents = registry.getPlugin('document-manager').provides();
    const state = registry.getPlugin('annotation').provides().forDocument(documents.getActiveDocumentId()).getState();
    const { origin, size } = Object.values(state.byUid)[0]!.object.rect;
    return { x: origin.x, y: origin.y, right: origin.x + size.width, bottom: origin.y + size.height, ...documents.getActiveDocument().pages[0]!.size };
  });
}

// The break-test of 2026-12-31 (bug list G4): a drawn signature lay on its
// side on a turned page, where a typed one was stood upright.
for (const quarterTurns of [1, 2, 3]) {
  test(`a drawn signature is placed upright on a page turned ${quarterTurns * 90} degrees, and saved so`, async ({ page, stayLocal: _ }) => {
    const turned = await turnedInvoice(quarterTurns);
    await page.goto('/');
    await openFillSign(page, turned);
    await pane(page).getByRole('button', { name: 'Create a signature', exact: true }).click();
    await expect(pad(page, 0)).toBeVisible();
    await drawSignature(page);
    await embed(page).getByRole('button', { name: 'Save', exact: true }).click();
    // The edge of the page: turned, the signature is still wholly on it.
    await placeOffered(page, [0.97, quarterTurns === 2 ? 0.03 : 0.12]);
    await expect(angleField(page)).toHaveValue('0', { timeout: 5000 });
    expect(await marks(page)).toEqual([{ type: 15, rotation: 360 - quarterTurns * 90, subject: 'Signature' }]);
    const box = await markBox(page);
    expect(box.x).toBeGreaterThanOrEqual(-0.5);
    expect(box.y).toBeGreaterThanOrEqual(-0.5);
    expect(box.right).toBeLessThanOrEqual(box.width + 0.5);
    expect(box.bottom).toBeLessThanOrEqual(box.height + 0.5);

    const saved = await save(page, `drawn-turned-${quarterTurns}`);
    const direction = inkDirection(await draw(turned), await draw(saved));
    expect(direction.pixels).toBeGreaterThan(300);
    expect(apart(direction.angle, 0), `the ink runs at ${direction.angle}°`).toBeLessThan(4);
    // One Undo takes the whole signature away, not its turn alone.
    await embed(page).getByRole('button', { name: 'Undo' }).click();
    await expect.poll(() => marks(page)).toEqual([]);
  });
}

test('a removed signature is not offered again, and the others stay', async ({ page, stayLocal: _ }) => {
  await page.goto('/');
  await openFillSign(page, INVOICE);
  for (const name of ['First Signer', 'Second Signer']) {
    await pane(page).getByRole('button', { name: 'Create a signature', exact: true }).click();
    await embed(page).getByRole('button', { name: 'Type', exact: true }).click();
    await embed(page).getByPlaceholder('e.g. John Smith').fill(name);
    await embed(page).getByRole('button', { name: 'Save', exact: true }).click();
    await expect(embed(page).getByPlaceholder('e.g. John Smith')).toHaveCount(0);
  }
  await pane(page).getByRole('button', { name: 'Place signature', exact: true }).click();
  await expect(offered(page)).toHaveCount(2);
  await expect.poll(() => keptSignatures(page)).toBe(2);
  await embed(page).getByTitle('Remove signature').first().click();
  await expect(offered(page)).toHaveCount(1);

  // At once, on purpose: a removal holds even when the page goes before the store has written it.
  await page.reload();
  await openFillSign(page, INVOICE);
  await pane(page).getByRole('button', { name: 'Place signature', exact: true }).click();
  await expect(offered(page)).toHaveCount(1);
});

test('the app opens and signs when what was kept is not signatures at all', async ({ page, stayLocal: _ }) => {
  await page.goto('/');
  // Something else wrote the store: an older shape, a half-written value.
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const opening = indexedDB.open('zood-signatures', 1);
        opening.onupgradeneeded = () => opening.result.createObjectStore('entries', { keyPath: 'key' }).createIndex('at', 'at');
        opening.onerror = () => reject(new Error('IndexedDB'));
        opening.onsuccess = () => {
          const write = opening.result.transaction('entries', 'readwrite');
          write.objectStore('entries').put({
            key: 'saved',
            at: 1,
            value: { version: 1, entries: [null, 7, { id: 'x', signature: { creationType: 'upload', previewDataUrl: 'https://example.com/a.png' } }] },
          });
          write.oncomplete = () => resolve();
          write.onerror = () => reject(new Error('IndexedDB'));
        };
      }),
  );
  await page.reload();
  await openFillSign(page, INVOICE);
  await pane(page).getByRole('button', { name: 'Place signature', exact: true }).click();
  await expect(embed(page).getByText('No signatures yet. Create one to get started.')).toBeVisible();
  await expect(offered(page)).toHaveCount(0);
});

/**
 * In a narrow window the list is a sheet over the lower half of the page. It
 * stayed there once a signature was chosen from it: the press that was to put
 * the signature down only closed the sheet, and it took a second one (found
 * 2027-01-02, at 1024 by 677 with the tools' panel open).
 */
for (const kind of ['signature', 'stamp'] as const) {
  test(`in a narrow window the list goes once a ${kind} is chosen, and the first press puts it down`, async ({ page, stayLocal: _ }) => {
    await page.setViewportSize({ width: 1024, height: 677 });
    await page.goto('/');
    await openFillSign(page, INVOICE);
    const list = embed(page).locator('[data-sidebar-id]');
    if (kind === 'signature') {
      await pane(page).getByRole('button', { name: 'Create a signature', exact: true }).click();
      await embed(page).getByRole('button', { name: 'Type', exact: true }).click();
      await embed(page).getByPlaceholder('e.g. John Smith').fill('First Signer');
      await embed(page).getByRole('button', { name: 'Save', exact: true }).click();
      await expect(embed(page).getByPlaceholder('e.g. John Smith')).toHaveCount(0);
      await pane(page).getByRole('button', { name: 'Place signature', exact: true }).click();
      await offered(page).first().click();
    } else {
      await pane(page).getByRole('button', { name: 'Stamp', exact: true }).click();
      await list.locator('.grid > div').first().click();
    }
    // Where the sheet was: the lower half of what is seen of the page.
    const view = await embed(page).boundingBox();
    const sheet = await pageBox(page);
    const x = sheet.x + sheet.width / 2;
    const y = view!.y + view!.height * 0.75;
    await expect(list).toHaveCount(0);
    await page.mouse.move(x, y, { steps: 4 });
    await page.mouse.click(x, y);
    await expect(embed(page).locator('[data-epdf-rotation-handle]')).toBeVisible();
    // It is asked for again, and is there again.
    await pane(page).getByRole('button', { name: kind === 'signature' ? 'Place signature' : 'Stamp', exact: true }).click();
    await expect(list).toBeVisible();
  });
}
