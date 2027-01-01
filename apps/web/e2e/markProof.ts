import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import ar from '../../../packages/ui/src/i18n/ar.json' with { type: 'json' };
import en from '../../../packages/ui/src/i18n/en.json' with { type: 'json' };
import { activeMode, openPdf, pageBox, showWholePage, test } from './helpers';
import { core } from './pdfBytes';

/**
 * What the click-through tests of the marking, stamping and form tools stand
 * on (the features the bug list's row H20 found with no test at all): the
 * app in either language, a line of a page found by its words, and what a
 * saved file then holds, read by two engines. EmbedPDF (PDFium) wrote the
 * marks; ZOOD's own engine, which did not, draws the saved page.
 */

export type Lang = 'ar' | 'en';

/** The words the interface shows, in either language. */
export const words = (lang: Lang, key: string): string => {
  const text = ((lang === 'ar' ? ar : en) as Record<string, string>)[key];
  if (text === undefined) throw new Error(`no words for ${key}`);
  return text;
};

/** A plain English purchase order, one page, with an empty lower half. */
export const ENGLISH = fileURLToPath(new URL('../../../tests/fixtures/forms/en-invoice-lines.pdf', import.meta.url));

/** Fractions of the page's width and height, from its top left corner as it is seen. */
export interface Part {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Starts the app in `lang` and opens `file`, as a person does. */
export async function start(page: Page, lang: Lang, file: string): Promise<void> {
  await page.goto('/');
  // The app remembers the language: only the first start of a test chooses it.
  if (lang === 'ar' && (await page.locator('html').getAttribute('lang')) !== 'ar') {
    await page.getByRole('menubar').getByRole('combobox', { name: 'Language' }).selectOption({ label: 'العربية' });
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  }
  await openPdf(page, file);
  // Points are given in parts of the page: all of it has to be on screen.
  await showWholePage(page);
}

export const pane = (page: Page) => page.locator('.pane-end');
export const viewer = (page: Page) => page.locator('embedpdf-container');

/** Chooses a tool from the tools pane by its key, in the language on screen. */
export async function tool(page: Page, lang: Lang, key: string): Promise<void> {
  const back = page.getByRole('button', { name: words(lang, 'tool.back') });
  if (await back.isVisible()) await back.click();
  await pane(page).locator('.tool-card', { hasText: words(lang, key) }).first().click();
}

/** Presses one of the tool's buttons, and waits until the pointer really is that tool. */
export async function press(page: Page, lang: Lang, key: string): Promise<void> {
  await pane(page).getByRole('button', { name: words(lang, key), exact: true }).click();
  await expect.poll(() => activeMode(page)).not.toBe('pointerMode');
}

/** Drags across the page between two points of it (fractions). */
export async function drag(page: Page, from: [number, number], to: [number, number]): Promise<void> {
  const box = await pageBox(page);
  await page.mouse.move(box.x + box.width * from[0], box.y + box.height * from[1]);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * to[0], box.y + box.height * to[1], { steps: 15 });
  await page.mouse.up();
}

export async function click(page: Page, at: [number, number]): Promise<void> {
  const box = await pageBox(page);
  await page.mouse.click(box.x + box.width * at[0], box.y + box.height * at[1]);
}

/** Drags across a line of text the way it is read: from the right in Arabic. */
export async function dragAcross(page: Page, lang: Lang, line: Part): Promise<void> {
  const middle = line.y + line.height / 2;
  const left = line.x + 0.001;
  const right = line.x + line.width - 0.001;
  await drag(page, [lang === 'ar' ? right : left, middle], [lang === 'ar' ? left : right, middle]);
}

interface Engine {
  Document: {
    open(bytes: Uint8Array): {
      page_count(): number;
      page_size(index: number): Float32Array;
      text_lines(index: number): { text: string; x: number; y: number; width: number; height: number }[];
      render_page(index: number, scale: number): { width: number; height: number; rgba: Uint8Array; free(): void };
      free(): void;
    };
  };
}

/** Where on a page the line holding `needle` stands. */
export async function lineOf(file: string, needle: string, index = 0): Promise<Part & { text: string }> {
  const { Document } = (await core()) as unknown as Engine;
  const doc = Document.open(new Uint8Array(readFileSync(file)));
  try {
    const [w = 1, h = 1] = doc.page_size(index);
    const line = doc.text_lines(index).find((one) => one.text.includes(needle));
    if (!line) throw new Error(`no line with “${needle}”: ${doc.text_lines(index).map((one) => one.text).join(' | ')}`);
    return { text: line.text, x: line.x / w, y: line.y / h, width: line.width / w, height: line.height / h };
  } finally {
    doc.free();
  }
}

export interface Drawn {
  width: number;
  height: number;
  rgba: Uint8Array;
}

/** A page as ZOOD's own engine draws it: not the engine that wrote the marks. */
export async function draw(file: string, index = 0): Promise<Drawn> {
  const { Document } = (await core()) as unknown as Engine;
  const doc = Document.open(new Uint8Array(readFileSync(file)));
  try {
    const page = doc.render_page(index, 2);
    const drawn = { width: page.width, height: page.height, rgba: page.rgba.slice() };
    page.free();
    return drawn;
  } finally {
    doc.free();
  }
}

/** What changed between two drawings of a page: the part of it, how many dots, and their middle colour. */
export function changed(before: Drawn, after: Drawn): { part: Part; pixels: number; color: [number, number, number] } | null {
  expect([after.width, after.height]).toEqual([before.width, before.height]);
  let [x0, y0, x1, y1, n, r, g, b] = [Infinity, Infinity, -1, -1, 0, 0, 0, 0];
  for (let y = 0; y < after.height; y += 1) {
    for (let x = 0; x < after.width; x += 1) {
      const at = (y * after.width + x) * 4;
      const by = [0, 1, 2].reduce((sum, c) => sum + Math.abs((after.rgba[at + c] ?? 0) - (before.rgba[at + c] ?? 0)), 0);
      if (by < 60) continue;
      n += 1;
      r += after.rgba[at] ?? 0;
      g += after.rgba[at + 1] ?? 0;
      b += after.rgba[at + 2] ?? 0;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
  }
  if (n === 0) return null;
  return {
    part: { x: x0 / after.width, y: y0 / after.height, width: (x1 - x0 + 1) / after.width, height: (y1 - y0 + 1) / after.height },
    pixels: n,
    color: [Math.round(r / n), Math.round(g / n), Math.round(b / n)],
  };
}

export interface Mark {
  type: number;
  contents: string;
  /** On the page, as fractions of it. */
  part: Part;
  /** An arrow's ends, first the one it was drawn from. */
  ends?: [[number, number], [number, number]];
  /** What is drawn at each end of a line (PDFium's numbers; 0 is nothing). */
  tips?: [number, number];
}

/** The marks on a page as EmbedPDF holds them; after a reopen, as it read them from the file. */
export async function marksOn(page: Page, index = 0): Promise<Mark[]> {
  return page.evaluate(async (at) => {
    type Point = { x: number; y: number };
    type Obj = { type?: number; contents?: string; rect?: { origin: Point; size: { width: number; height: number } }; linePoints?: { start: Point; end: Point }; lineEndings?: { start: number; end: number } };
    type State = { pages?: Record<number, string[]>; byUid?: Record<string, { object?: Obj }> };
    type Plugin = { getActiveDocumentId(): string; getActiveDocument(): { pages: { size: { width: number; height: number } }[] } | null; forDocument(id: string): { getState(): State } };
    const registry = await (document.querySelector('embedpdf-container') as unknown as { registry: Promise<{ getPlugin(id: string): { provides?: () => Plugin } | null }> }).registry;
    const manager = registry.getPlugin('document-manager')?.provides?.();
    const size = manager?.getActiveDocument()?.pages[at]?.size;
    const state = registry.getPlugin('annotation')?.provides?.().forDocument(manager?.getActiveDocumentId() ?? '').getState();
    if (!size || !state) return [];
    const on = (point: Point): [number, number] => [point.x / size.width, point.y / size.height];
    return (state.pages?.[at] ?? []).map((uid) => {
      const object = state.byUid?.[uid]?.object ?? {};
      const rect = object.rect ?? { origin: { x: 0, y: 0 }, size: { width: 0, height: 0 } };
      return {
        type: object.type ?? -1,
        contents: object.contents ?? '',
        part: { x: rect.origin.x / size.width, y: rect.origin.y / size.height, width: rect.size.width / size.width, height: rect.size.height / size.height },
        ...(object.linePoints ? { ends: [on(object.linePoints.start), on(object.linePoints.end)] as [[number, number], [number, number]] } : {}),
        ...(object.lineEndings ? { tips: [object.lineEndings.start, object.lineEndings.end] as [number, number] } : {}),
      };
    });
  }, index);
}

/** Clicks Save and returns the path of the file the person gets. */
export async function save(page: Page, name: string): Promise<string> {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('toolbar').getByRole('button', { name: /^(Save|حفظ)$/ }).click(),
  ]);
  // In the test's own folder: two run side by side read each other's file (2026-12-31).
  const path = test.info().outputPath(`${name}.pdf`);
  await download.saveAs(path);
  return path;
}

/** `part` lies where `wanted` does, each edge within `slack` of the page. */
export function expectPart(part: Part, wanted: Part, slack: number, what: string): void {
  const edges = (one: Part) => [one.x, one.y, one.x + one.width, one.y + one.height];
  const [got, want] = [edges(part), edges(wanted)];
  got.forEach((edge, i) => expect(Math.abs(edge - want[i]!), `${what}: ${['left', 'top', 'right', 'bottom'][i]} edge at ${edge.toFixed(3)}, wanted ${want[i]!.toFixed(3)}`).toBeLessThan(slack));
}

/** How many dark dots the window shows in a part of the page: what the person sees there. */
export async function darkOnScreen(page: Page, part: Part): Promise<number> {
  const box = await pageBox(page);
  const shot = await page.screenshot({ clip: { x: box.x + box.width * part.x, y: box.y + box.height * part.y, width: box.width * part.width, height: box.height * part.height } });
  return page.evaluate(async (png) => {
    const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
    const picture = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = new OffscreenCanvas(picture.width, picture.height);
    const context = canvas.getContext('2d')!;
    context.drawImage(picture, 0, 0);
    const { data } = context.getImageData(0, 0, picture.width, picture.height);
    let dark = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i]! + data[i + 1]! + data[i + 2]! < 300) dark += 1;
    return dark;
  }, shot.toString('base64'));
}

/** Whether the keyboard is in the page view's own search field, which has no other name to find it by. */
export const inFind = (page: Page): Promise<boolean> =>
  page.evaluate(() => {
    let active: Element | null = document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    return active instanceof HTMLInputElement && active.placeholder !== '' && active.closest('dialog') === null && active.getRootNode() instanceof ShadowRoot;
  });

/**
 * Clicks the first stamp of the list beside the page, which is Approved. The
 * page itself is a picture in the same view, and the only one there until
 * the list has come: the stamp is the first picture under the list's title.
 */
export async function clickFirstStamp(page: Page, lang: Lang): Promise<void> {
  const title = viewer(page).getByText(lang === 'ar' ? 'الأختام' : 'Rubber Stamps', { exact: true });
  await expect(title).toBeVisible();
  const at = () =>
    title.evaluate((heading) => {
      const column = heading.getBoundingClientRect();
      for (const image of (heading.getRootNode() as ShadowRoot).querySelectorAll('img')) {
        const box = image.getBoundingClientRect();
        if (image.naturalWidth > 0 && box.width > 0 && box.width < 120 && box.top > column.bottom && Math.abs(box.x - column.x) < 250) return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      }
      return null;
    });
  await expect.poll(at).not.toBeNull();
  const point = (await at())!;
  await page.mouse.click(point.x, point.y);
}
