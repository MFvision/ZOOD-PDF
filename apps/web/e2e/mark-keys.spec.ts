import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { activeMode, annotationTypes, corpus, embedTiles, pageBox, pendingRedactions, showWholePage, test, typingOnPage } from './helpers';

/**
 * The keys a person presses at a mark on the page (the break-tests of
 * 2026-12-31, rows G1 and G2 of the bug list), in both languages: Delete and
 * Backspace remove what is selected, one Undo brings it back, and the saved
 * file is without it.
 */

type Lang = 'en' | 'ar';
const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const words = (lang: Lang) => JSON.parse(readFileSync(here(`../../../packages/ui/src/i18n/${lang}.json`), 'utf8')) as Record<string, string>;
const WORDS: Record<Lang, Record<string, string>> = { en: words('en'), ar: words('ar') };
/** Three pages: text above, and the foot of the first one empty. */
const FILE = corpus('generated/chrome-notonaskh-justified-3pages.pdf');
/** Annotation subtypes, as `annotationTypes` gives them. */
const KIND = { note: 1, textBox: 3, rectangle: 5, highlight: 9, stamp: 13, draw: 15 } as const;

const pane = (page: Page) => page.locator('.pane-end');
const embed = (page: Page) => page.locator('embedpdf-container');

async function start(page: Page, lang: Lang, tool: string): Promise<void> {
  await page.addInitScript((language) => localStorage.setItem('warraq.preferences', JSON.stringify({ lang: language, theme: 'light' })), lang);
  await page.goto('/');
  await page.locator('input[type="file"]').first().setInputFiles(FILE);
  await expect.poll(() => embedTiles(page)).toBeGreaterThan(0);
  // The marks go near the foot of the page, which Fit width leaves below the window.
  await showWholePage(page);
  await pane(page).locator('.tool-card', { hasText: WORDS[lang][tool]! }).first().click();
}

const action = (page: Page, lang: Lang, key: string) => pane(page).getByRole('button', { name: WORDS[lang][key]!, exact: true });

async function take(page: Page, lang: Lang, key: string): Promise<void> {
  await action(page, lang, key).click();
  await expect.poll(() => activeMode(page)).not.toBe('pointerMode');
}

/** A point on the first page, as parts of its width and height. */
async function at(page: Page, x: number, y: number): Promise<[number, number]> {
  const box = await pageBox(page);
  return [box.x + box.width * x, box.y + box.height * y];
}

async function drag(page: Page, from: [number, number], to: [number, number]): Promise<void> {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...to, { steps: 8 });
  await page.mouse.up();
}

/** How many marks are selected in EmbedPDF. */
async function selected(page: Page): Promise<number> {
  return page.evaluate(async () => {
    type Registry = { getPlugin(id: string): { provides?: () => { getActiveDocumentId(): string; forDocument(id: string): { getSelectedAnnotations(): unknown[] } } } | null };
    const registry = await (document.querySelector('embedpdf-container') as unknown as { registry: Promise<Registry> }).registry;
    const id = registry.getPlugin('document-manager')?.provides?.().getActiveDocumentId() ?? '';
    return registry.getPlugin('annotation')?.provides?.().forDocument(id).getSelectedAnnotations().length ?? 0;
  });
}

/** Makes a mark of `kind`, puts its tool away and clicks the mark to select it. */
async function makeAndSelect(page: Page, lang: Lang, kind: 'rectangle' | 'draw' | 'highlight' | 'note' | 'textBox'): Promise<void> {
  await take(page, lang, `action.${kind}`);
  if (kind === 'highlight') await drag(page, await at(page, 0.9, 0.149), await at(page, 0.55, 0.149));
  else if (kind === 'rectangle' || kind === 'draw') await drag(page, await at(page, 0.3, 0.75), await at(page, 0.5, 0.8));
  else await page.mouse.click(...(await at(page, 0.3, 0.75)));
  // Words are a mark once they are typed, and not before.
  if (kind === 'textBox') {
    await page.keyboard.type('Sara 12');
    await page.keyboard.press('Enter');
  }
  await expect.poll(() => annotationTypes(page)).toContain(KIND[kind]);
  // A drawing is made a moment after its last stroke.
  await page.waitForTimeout(900);
  if ((await activeMode(page)) !== 'pointerMode') await action(page, lang, `action.${kind}`).click();
  await expect.poll(() => activeMode(page)).toBe('pointerMode');
  await page.mouse.click(...(await at(page, 0.75, 0.9)));
  await expect.poll(() => selected(page)).toBe(0);
  const spot = { highlight: [0.7, 0.149], rectangle: [0.3, 0.775], draw: [0.4, 0.775], note: [0.3, 0.75], textBox: [0.3, 0.75] }[kind] as [number, number];
  const [x, y] = await at(page, ...spot);
  const nudge = { highlight: [0, 0], rectangle: [1, 0], draw: [0, 0], note: [8, 8], textBox: [6, 6] }[kind] as [number, number];
  await page.mouse.click(x + nudge[0], y + nudge[1]);
  await expect.poll(() => selected(page)).toBe(1);
}

async function save(page: Page, lang: Lang, name: string): Promise<string> {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('toolbar').getByRole('button', { name: WORDS[lang]['file.save']!, exact: true }).click(),
  ]);
  const path = `test-results/mark-keys-${name}.pdf`;
  await download.saveAs(path);
  return path;
}

for (const lang of ['en', 'ar'] as const) {
  test.describe(lang, () => {
    for (const [kind, key] of [
      ['rectangle', 'Delete'],
      ['draw', 'Backspace'],
      ['highlight', 'Delete'],
      ['note', 'Backspace'],
      ['textBox', 'Delete'],
    ] as const) {
      test(`${key} removes a selected mark (${kind}), Undo brings it back, and the saved file is without it`, async ({ page, stayLocal: _ }) => {
        await start(page, lang, 'tool.comment');
        await makeAndSelect(page, lang, kind);
        await page.keyboard.press(key);
        await expect.poll(() => annotationTypes(page), { timeout: 5000 }).not.toContain(KIND[kind]);
        await page.keyboard.press('Control+z');
        await expect.poll(() => annotationTypes(page)).toContain(KIND[kind]);
        await page.keyboard.press('Control+Shift+z');
        await expect.poll(() => annotationTypes(page)).not.toContain(KIND[kind]);
        // Something is left to save: a mark that stays.
        await makeAndSelect(page, lang, kind === 'rectangle' ? 'draw' : 'rectangle');
        const saved = await save(page, lang, `${lang}-${kind}`);
        await page.goto('/');
        await page.locator('input[type="file"]').first().setInputFiles(saved);
        await expect.poll(() => embedTiles(page)).toBeGreaterThan(0);
        await expect.poll(() => annotationTypes(page)).toEqual([kind === 'rectangle' ? KIND.draw : KIND.rectangle]);
      });
    }

    test('Undo pressed while the deletion is being written brings the mark back, on the page and in the saved file', async ({ page, stayLocal: _ }) => {
      await start(page, lang, 'tool.comment');
      await makeAndSelect(page, lang, 'rectangle');
      // Its making is written first: what follows is a mark the file has.
      await page.waitForTimeout(1000);
      // On a big file, or with the computer busy, the deletion takes a while to be written.
      await page.evaluate(async () => {
        type Task = { wait(done: () => void, failed: (error: unknown) => void): void };
        type Engine = { removePageAnnotation(...all: unknown[]): Task };
        const registry = await (document.querySelector('embedpdf-container') as unknown as { registry: Promise<{ getEngine(): Engine }> }).registry;
        const engine = registry.getEngine();
        const remove = engine.removePageAnnotation.bind(engine);
        engine.removePageAnnotation = (...all) => {
          const task = remove(...all);
          return { wait: (done, failed) => void setTimeout(() => task.wait(done, failed), 400) };
        };
      });
      await page.keyboard.press('Delete');
      await page.waitForTimeout(100);
      await page.keyboard.press('Control+z');
      await page.waitForTimeout(1500);
      expect(await annotationTypes(page)).toEqual([KIND.rectangle]);
      const saved = await save(page, lang, `${lang}-undone-at-once`);
      await page.goto('/');
      await page.locator('input[type="file"]').first().setInputFiles(saved);
      await expect.poll(() => embedTiles(page)).toBeGreaterThan(0);
      await expect.poll(() => annotationTypes(page)).toEqual([KIND.rectangle]);
    });

    test('Delete removes a mark just drawn, with its tool still in the hand', async ({ page, stayLocal: _ }) => {
      await start(page, lang, 'tool.comment');
      await take(page, lang, 'action.rectangle');
      await drag(page, await at(page, 0.3, 0.75), await at(page, 0.5, 0.8));
      await expect.poll(() => selected(page)).toBe(1);
      await page.keyboard.press('Delete');
      await expect.poll(() => annotationTypes(page), { timeout: 5000 }).toEqual([]);
    });

    test('Delete removes a selected signature', async ({ page, stayLocal: _ }) => {
      await start(page, lang, 'tool.fillSign');
      await action(page, lang, 'action.createSignature').click();
      const pad = embed(page).locator('canvas[style*="touch-action"]').first();
      await expect(pad).toBeVisible();
      const box = (await pad.boundingBox())!;
      await drag(page, [box.x + 30, box.y + 70], [box.x + 370, box.y + 70]);
      await embed(page).getByRole('button', { name: lang === 'ar' ? 'حفظ' : 'Save', exact: true }).click();
      await action(page, lang, 'action.placeSignature').click();
      await embed(page).getByAltText(/Signature|التوقيع/).first().click();
      const [x, y] = await at(page, 0.5, 0.8);
      await page.mouse.move(x, y, { steps: 4 });
      await page.mouse.click(x, y);
      await expect.poll(() => selected(page)).toBe(1);
      await page.keyboard.press('Delete');
      await expect.poll(() => annotationTypes(page), { timeout: 5000 }).toEqual([]);
    });

    test('Delete removes a selected redaction mark, and it is no longer counted', async ({ page, stayLocal: _ }) => {
      await start(page, lang, 'tool.redact');
      await take(page, lang, 'action.redactArea');
      await drag(page, await at(page, 0.3, 0.7), await at(page, 0.5, 0.8));
      await expect.poll(() => pendingRedactions(page)).toBe(1);
      if ((await activeMode(page)) !== 'pointerMode') await action(page, lang, 'action.redactArea').click();
      await page.mouse.click(...(await at(page, 0.4, 0.75)));
      await page.keyboard.press('Delete');
      await expect.poll(() => pendingRedactions(page), { timeout: 5000 }).toBe(0);
    });
  });
}

test('while words are typed on the page, Delete and Backspace are the typing’s', async ({ page, stayLocal: _ }) => {
  await start(page, 'en', 'tool.comment');
  await take(page, 'en', 'action.textBox');
  await page.mouse.click(...(await at(page, 0.3, 0.75)));
  await expect(typingOnPage(page)).toBeFocused();
  await page.keyboard.type('Sarah');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Delete');
  await expect(typingOnPage(page)).toHaveValue('Sar');
  await page.mouse.click(...(await at(page, 0.75, 0.9)));
  await expect.poll(() => annotationTypes(page)).toEqual([KIND.textBox]);
  await expect(embed(page).getByText('Sar', { exact: true })).toBeVisible();
});

test('in the toolbar’s page box, Delete and Backspace leave the selected mark alone', async ({ page, stayLocal: _ }) => {
  await start(page, 'en', 'tool.comment');
  await makeAndSelect(page, 'en', 'rectangle');
  await page.getByRole('toolbar').getByRole('textbox').first().focus();
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Delete');
  await page.waitForTimeout(400);
  expect(await annotationTypes(page)).toContain(KIND.rectangle);
});

test('with the viewer’s Print window open, Delete and Backspace leave the selected mark behind it alone', async ({ page, stayLocal: _ }) => {
  await start(page, 'en', 'tool.comment');
  await makeAndSelect(page, 'en', 'rectangle');
  const before = await annotationTypes(page);
  await page.getByRole('toolbar').getByRole('button', { name: 'Markup toolbar', exact: true }).click();
  await embed(page).getByRole('button', { name: 'Document Menu', exact: true }).first().click();
  await embed(page).getByRole('menuitem', { name: 'Print' }).or(embed(page).getByRole('button', { name: 'Print', exact: true })).first().click();
  const print = embed(page).getByRole('heading', { name: 'Print' });
  await expect(print).toBeVisible();
  for (const key of ['Delete', 'Backspace', 'Escape']) await page.keyboard.press(key);
  await expect(print).toBeHidden();
  expect(await annotationTypes(page)).toEqual(before);
});

/**
 * Presses Escape in the very moment `text` is first on the screen, which no
 * test can do from outside the page: the press has to come before the next
 * picture is drawn. `pressed` says whether it has been.
 */
async function escapeAsItShows(page: Page, text: string): Promise<{ pressed(): Promise<boolean> }> {
  await page.evaluate((words) => {
    const root = document.querySelector('embedpdf-container')!.shadowRoot!;
    const seen = () => [...root.querySelectorAll('h2, button, [role="menuitem"]')].some((one) => one.textContent?.trim() === words);
    if (seen()) throw new Error(`"${words}" was there already`);
    const watch = new MutationObserver(() => {
      if (!seen()) return;
      watch.disconnect();
      document.documentElement.dataset.escaped = words;
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, composed: true, cancelable: true }));
    });
    watch.observe(root, { childList: true, subtree: true });
  }, text);
  return { pressed: () => page.evaluate((words) => document.documentElement.dataset.escaped === words, text) };
}

// GitHub's full run of 2027-01-01: the Print window stayed open after Escape.
// It was on the screen for up to 50 ms before it listened for the key, and a
// key that came in between was lost. EmbedPDF's menus were the same, but for
// the sheet a phone has for them, which is drawn only once it listens.
for (const [name, width] of [['in its menu', 1280], ['in the sheet a phone has for its menu', 390]] as const) {
  test(`Escape in the moment EmbedPDF’s own window or menu shows closes it, ${name}`, async ({ page, stayLocal: _ }) => {
    await start(page, 'en', 'tool.comment');
    await page.getByRole('toolbar').getByRole('button', { name: 'Markup toolbar', exact: true }).click();
    await page.setViewportSize({ width, height: 800 });
    if (width < 700) {
      // On a phone the tool's own panel has come up over the page: put away first.
      const behind = embed(page).locator('.bg-bg-overlay');
      await behind.click({ position: { x: 30, y: 30 } });
      await expect(behind).toHaveCount(0);
    }
    const menu = embed(page).getByRole('button', { name: 'Document Menu', exact: true }).first();
    const print = embed(page).getByRole('menuitem', { name: 'Print', exact: true }).or(embed(page).getByRole('button', { name: 'Print', exact: true })).first();

    const first = await escapeAsItShows(page, 'Print');
    await menu.click();
    await expect.poll(first.pressed).toBe(true);
    await expect(print).toBeHidden({ timeout: 5000 });

    await menu.click();
    await expect(print).toBeVisible();
    const second = await escapeAsItShows(page, 'Print Settings');
    await print.click();
    await expect.poll(second.pressed).toBe(true);
    await expect(embed(page).getByRole('heading', { name: 'Print Settings' })).toBeHidden({ timeout: 5000 });
  });
}

// It stayed open once more (GitHub, 2027-01-01, 08:00 UTC), in one press of
// five to ten here. The menu Print was chosen in was still there for a moment
// after the window had come up, heard Escape first and closed once more; that
// drew the window again, which stopped listening and began anew between the
// two, and a listener that begins while a key is being told is not told of it.
// Here the menu is closed once more at the key every time.
for (const over of ['Print window', 'menu'] as const) {
  test(`Escape closes EmbedPDF’s ${over} though something that hears the key first has it drawn again`, async ({ page, stayLocal: _ }) => {
    await start(page, 'en', 'tool.comment');
    await page.getByRole('toolbar').getByRole('button', { name: 'Markup toolbar', exact: true }).click();
    await page.evaluate(async () => {
      type Menus = { closeMenu(id: string): void };
      type Registry = { getPlugin(id: string): { provides(): { getActiveDocumentId(): string; forDocument(id: string): Menus } } };
      const registry = await (document.querySelector('embedpdf-container') as unknown as { registry: Promise<Registry> }).registry;
      const id = registry.getPlugin('document-manager').provides().getActiveDocumentId();
      document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') registry.getPlugin('ui').provides().forDocument(id).closeMenu('a menu that is not open');
      });
    });
    const print = embed(page).getByRole('menuitem', { name: 'Print', exact: true }).or(embed(page).getByRole('button', { name: 'Print', exact: true })).first();
    const settings = embed(page).getByRole('heading', { name: 'Print Settings' });
    await embed(page).getByRole('button', { name: 'Document Menu', exact: true }).first().click();
    await expect(print).toBeVisible();
    if (over === 'Print window') {
      await print.click();
      await expect(settings).toBeVisible();
    }
    await page.keyboard.press('Escape');
    await expect(over === 'menu' ? print : settings).toBeHidden({ timeout: 5000 });
  });
}

for (const lang of ['en', 'ar'] as const) {
  test.describe(`Escape, ${lang}`, () => {
    for (const [tool, key] of [
      ['tool.comment', 'action.rectangle'],
      ['tool.comment', 'action.draw'],
      ['tool.comment', 'action.highlight'],
      ['tool.redact', 'action.redactArea'],
    ] as const) {
      test(`Escape puts ${key} away, and the next drag draws nothing`, async ({ page, stayLocal: _ }) => {
        await start(page, lang, tool);
        await take(page, lang, key);
        await page.keyboard.press('Escape');
        await expect.poll(() => activeMode(page), { timeout: 5000 }).toBe('pointerMode');
        await expect(action(page, lang, key)).not.toHaveAttribute('aria-pressed', 'true');
        await drag(page, await at(page, 0.3, 0.75), await at(page, 0.5, 0.8));
        await page.waitForTimeout(900);
        expect(await annotationTypes(page)).toEqual([]);
        expect(await pendingRedactions(page)).toBe(0);
      });
    }

    test('Escape while typing on the page keeps the words and puts the tool away', async ({ page, stayLocal: _ }) => {
      await start(page, lang, 'tool.comment');
      await take(page, lang, 'action.textBox');
      await page.mouse.click(...(await at(page, 0.3, 0.75)));
      await expect(typingOnPage(page)).toBeFocused();
      await page.keyboard.type('Sara 12');
      await page.keyboard.press('Escape');
      await expect.poll(() => activeMode(page), { timeout: 5000 }).toBe('pointerMode');
      await page.mouse.click(...(await at(page, 0.75, 0.9)));
      await page.waitForTimeout(400);
      expect(await annotationTypes(page)).toEqual([KIND.textBox]);
      await expect(embed(page).getByText('Sara 12')).toBeVisible();
    });

    test('Escape puts a signature in the hand away', async ({ page, stayLocal: _ }) => {
      await start(page, lang, 'tool.fillSign');
      await action(page, lang, 'action.createSignature').click();
      const pad = embed(page).locator('canvas[style*="touch-action"]').first();
      await expect(pad).toBeVisible();
      const box = (await pad.boundingBox())!;
      await drag(page, [box.x + 30, box.y + 70], [box.x + 370, box.y + 70]);
      await embed(page).getByRole('button', { name: lang === 'ar' ? 'حفظ' : 'Save', exact: true }).click();
      await action(page, lang, 'action.placeSignature').click();
      await embed(page).getByAltText(/Signature|التوقيع/).first().click();
      await expect.poll(() => activeMode(page)).not.toBe('pointerMode');
      await page.mouse.move(...(await at(page, 0.5, 0.8)), { steps: 4 });
      await page.keyboard.press('Escape');
      await expect.poll(() => activeMode(page), { timeout: 5000 }).toBe('pointerMode');
      await page.mouse.click(...(await at(page, 0.5, 0.8)));
      await page.waitForTimeout(400);
      expect(await annotationTypes(page)).toEqual([]);
    });
  });
}

test('Escape closes what is open first; the tool stays in the hand until the next one', async ({ page, stayLocal: _ }) => {
  await start(page, 'en', 'tool.comment');
  await take(page, 'en', 'action.rectangle');
  const mode = await activeMode(page);
  // A menu.
  await page.getByRole('menubar').getByRole('menuitem', { name: 'View', exact: true }).click();
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  expect(await activeMode(page)).toBe(mode);
  // A dialog.
  await page.keyboard.press('Control+g');
  const dialog = page.getByRole('dialog', { name: 'Go to page' });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  expect(await activeMode(page)).toBe(mode);
  // The search field.
  await page.keyboard.press('Control+f');
  await expect(embed(page).getByPlaceholder('Search')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(embed(page).getByPlaceholder('Search')).toHaveCount(0);
  expect(await activeMode(page)).toBe(mode);
  // Nothing open: the tool goes.
  await page.keyboard.press('Escape');
  await expect.poll(() => activeMode(page), { timeout: 5000 }).toBe('pointerMode');
});
