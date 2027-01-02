import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { activeMode, pageBox, test } from './helpers';
import { ENGLISH, drag, press, save, start, tool, viewer } from './markProof';
import type { Lang } from './markProof';
import { callOn } from './pdfBytes';

/**
 * A field's properties and the keys (row J25 of the bug list, 2026-12-31).
 * With the cursor in one of their boxes Escape did nothing, so the form tool
 * stayed in the hand and the next drag on the page drew another field. And a
 * new name was no step of its own: Undo left it, and took back the step
 * before it, which was the field.
 */

/** The box a field's name is typed in, in its properties. */
const nameBox = (page: Page, lang: Lang) =>
  viewer(page).locator('label, div').filter({ hasText: lang === 'ar' ? /^اسم الحقل/ : /^Field Name/ }).locator('input').first();

/** The names of the fields on the first page, asked of PDFium: what is written, not what a box shows. */
const names = (page: Page): Promise<string[]> =>
  page.evaluate(async () => {
    type Doc = { pages: unknown[] };
    type Registry = {
      getPlugin(id: string): { provides?: () => { getActiveDocument(): Doc | null } } | null;
      getEngine(): { getPageAnnoWidgets(doc: Doc, page: unknown): { toPromise(): Promise<{ field?: { name?: string } }[]> } };
    };
    const registry = await (document.querySelector('embedpdf-container') as unknown as { registry: Promise<Registry> }).registry;
    const doc = registry.getPlugin('document-manager')?.provides?.().getActiveDocument();
    if (!doc) return [];
    return (await registry.getEngine().getPageAnnoWidgets(doc, doc.pages[0]).toPromise()).map((widget) => widget.field?.name ?? '');
  });

/** Draws a field and opens its properties, the tool still in the hand. */
async function draw(page: Page, lang: Lang, key: string): Promise<void> {
  await start(page, lang, ENGLISH);
  await tool(page, lang, 'tool.prepareForm');
  await press(page, lang, key);
  await drag(page, [0.3, 0.3], [0.6, 0.33]);
  const box = await pageBox(page);
  await expect.poll(async () => (await names(page)).length).toBe(1);
  await page.mouse.click(box.x + box.width * 0.31, box.y + box.height * 0.308);
  const gear = viewer(page).getByRole('button', { name: lang === 'ar' ? 'خصائص الحقل' : /widgetEdit|properties/i });
  await gear.click();
  await expect(nameBox(page, lang)).toBeVisible();
}

for (const lang of ['en', 'ar'] as const) {
  for (const key of ['action.textField', 'action.dropdown', 'action.checkbox'] as const) {
    test(`Escape in a field's name puts the tool away and keeps what was typed: ${key}, ${lang}`, async ({ page, stayLocal: _ }) => {
      await draw(page, lang, key);
      expect(await activeMode(page), 'the tool is in the hand').not.toBe('pointerMode');
      await nameBox(page, lang).click({ clickCount: 3 });
      await page.keyboard.type('City');
      await page.keyboard.press('Escape');
      await expect.poll(() => activeMode(page)).toBe('pointerMode');
      await expect.poll(() => names(page)).toEqual(['City']);
      // A drag draws nothing more.
      await drag(page, [0.3, 0.4], [0.6, 0.43]);
      expect(await names(page)).toHaveLength(1);
    });
  }
}

for (const lang of ['en', 'ar'] as const) {
  test(`a new name is a step of its own: Undo brings the old one back, Redo the new, on the page and in the saved file (${lang})`, async ({ page, stayLocal: _ }) => {
    await draw(page, lang, 'action.textField');
    const [first] = await names(page);
    for (const name of ['City', 'Town']) {
      await nameBox(page, lang).fill(name);
      await nameBox(page, lang).press('Tab');
      await expect.poll(() => names(page)).toEqual([name]);
    }
    // The cursor out of the boxes: in one of them Undo is the typing's. The
    // one it is in now was not changed, so leaving it is no step.
    await page.evaluate(() => (document.activeElement?.shadowRoot?.activeElement as HTMLElement | null)?.blur());
    for (const [keys, name] of [
      ['ControlOrMeta+z', 'City'],
      ['ControlOrMeta+z', first],
      ['ControlOrMeta+Shift+z', 'City'],
    ] as const) {
      await page.keyboard.press(keys);
      await expect.poll(() => names(page)).toEqual([name]);
      await expect(nameBox(page, lang)).toHaveValue(name!);
    }
    const saved = await save(page, `renamed-${lang}`);
    expect((await callOn<{ fields: { name: string }[] }>('forms.inspect', saved)).result.fields.map((field) => field.name)).toEqual(['City']);
    // Pressed one after another without a pause, each still counts.
    for (const keys of ['ControlOrMeta+Shift+z', 'ControlOrMeta+z', 'ControlOrMeta+z', 'ControlOrMeta+Shift+z']) await page.keyboard.press(keys);
    await expect(nameBox(page, lang)).toHaveValue('City');
    await expect.poll(() => names(page)).toEqual(['City']);
    // The names all taken back, Undo goes on to the field.
    await page.keyboard.press('ControlOrMeta+z');
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => names(page)).toEqual([]);
  });
}
