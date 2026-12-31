import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { activeMode, annotationTypes, fieldValues, pageBox, showWholePage, test } from './helpers';
import { ENGLISH, clickFirstStamp, drag, pane, press, start, tool, words } from './markProof';
import type { Lang } from './markProof';

/**
 * The tool in the hand is the one shown as on, and the only one. Fill & sign
 * showed "Fill form fields" as on whatever was in the hand, and nothing said
 * which tool that was (row L8 of the bug list, 2026-12-31); pressed then, it
 * switched the filling off.
 */

/** The names of the panel's buttons that are shown as on. */
const on = (page: Page) =>
  pane(page)
    .locator('.tool-actions')
    .first()
    .locator('button[aria-pressed="true"]')
    .evaluateAll((all) => all.map((button) => button.getAttribute('aria-label') ?? button.textContent?.trim() ?? ''));

const onlyOn = (page: Page, lang: Lang, key: string | null) => expect.poll(() => on(page), { timeout: 5000 }).toEqual(key ? [words(lang, key)] : []);

for (const lang of ['en', 'ar'] as const) {
  test(`Fill & sign, ${lang}: one tool is shown as on, the one in the hand, and Fill form fields takes over from it`, async ({ page, stayLocal: _ }) => {
    await start(page, lang, ENGLISH);
    await showWholePage(page);
    await tool(page, lang, 'tool.prepareForm');
    await press(page, lang, 'action.textField');
    await drag(page, [0.3, 0.8], [0.5, 0.83]);
    await page.keyboard.press('Escape');
    await expect.poll(() => activeMode(page)).toBe('pointerMode');

    await tool(page, lang, 'tool.fillSign');
    await onlyOn(page, lang, 'action.fillForm');
    await press(page, lang, 'action.addText');
    await onlyOn(page, lang, 'action.addText');
    // Escape puts typing down, and the fields are there to fill again.
    await page.keyboard.press('Escape');
    await onlyOn(page, lang, 'action.fillForm');

    // A stamp in the hand is one too, once it is picked in the list.
    await pane(page).getByRole('button', { name: words(lang, 'action.stamp'), exact: true }).click();
    await clickFirstStamp(page, lang);
    await onlyOn(page, lang, 'action.stamp');
    await pane(page).getByRole('button', { name: words(lang, 'action.fillForm'), exact: true }).click();
    await onlyOn(page, lang, 'action.fillForm');
    await expect.poll(() => activeMode(page), 'the stamp is put away').toBe('pointerMode');

    // It says so because it is so: the field takes what is typed, and nothing is stamped.
    const box = await pageBox(page);
    await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.815);
    await page.keyboard.type('Sara');
    await page.keyboard.press('Tab');
    await expect.poll(async () => (await fieldValues(page))[0]).toBe('Sara');
    expect((await annotationTypes(page)).filter((kind) => kind !== 20)).toEqual([]);
  });

  test(`Comment and Redact, ${lang}: the tool in the hand is shown as on until it is put away`, async ({ page, stayLocal: _ }) => {
    await start(page, lang, ENGLISH);
    for (const [panel, keys] of [
      ['tool.comment', ['action.highlight', 'action.draw', 'action.rectangle', 'action.arrow', 'action.textBox', 'action.note']],
      ['tool.redact', ['action.redactText', 'action.redactArea']],
    ] as const) {
      await tool(page, lang, panel);
      await onlyOn(page, lang, null);
      for (const key of keys) {
        await press(page, lang, key);
        await onlyOn(page, lang, key);
      }
      await page.keyboard.press('Escape');
      await onlyOn(page, lang, null);
    }
  });
}
