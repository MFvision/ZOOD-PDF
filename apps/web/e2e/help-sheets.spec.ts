import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { test } from './helpers';
import { ENGLISH, inFind, start, words } from './markProof';
import type { Lang } from './markProof';
import { closeSettings, openSettings, row } from './settingsProof';

/** Help › What's new and Help › Keyboard shortcuts: opened by nothing before (bug list, H20). */

async function help(page: Page, lang: Lang, key: string): Promise<void> {
  await page.getByRole('menubar').getByRole('menuitem', { name: words(lang, 'menu.help'), exact: true }).click();
  await page.getByRole('menuitem', { name: words(lang, key), exact: true }).click();
}

const shown = (page: Page) => page.locator('dialog[open]');

for (const lang of ['en', 'ar'] as const) {
  const said = lang === 'ar' ? 'Arabic' : 'English';

  test(`What's new, ${said}: shows what the latest update brought, takes the person to it, and closes`, async ({ page, stayLocal: _ }) => {
    await start(page, lang, ENGLISH);
    await help(page, lang, 'help.whatsNew');
    await expect(shown(page)).toHaveCount(1);
    await expect(shown(page)).toContainText(words(lang, 'whatsNew.title'));
    // Words, never the name of a key.
    expect(await shown(page).innerText()).not.toMatch(/\b[a-z]+[A-Za-z]*\.[a-z][A-Za-z]+\.[a-z]/);
    await shown(page).getByRole('button', { name: words(lang, 'whatsNew.done'), exact: true }).click();
    await expect(shown(page)).toHaveCount(0);

    await help(page, lang, 'help.whatsNew');
    await shown(page).getByRole('button', { name: words(lang, 'whatsNew.try'), exact: true }).click();
    await expect(shown(page)).toHaveCount(0);
    // The newest thing in a browser is Folders: it is on screen.
    await expect(page.getByRole('heading', { name: words(lang, 'folders.title') }).first()).toBeVisible();
  });

  test(`Keyboard shortcuts, ${said}: every line has its keys and what they do, and the whole list can be reached`, async ({ page, stayLocal: _ }) => {
    await page.setViewportSize({ width: 1000, height: 600 });
    await start(page, lang, ENGLISH);
    await help(page, lang, 'help.shortcuts');
    const rows = shown(page).locator('.shortcuts-table tbody tr');
    expect(await rows.count()).toBeGreaterThan(15);
    for (const row of await rows.all()) {
      await expect(row.locator('kbd')).not.toBeEmpty();
      await expect(row.locator('td').nth(1)).toHaveText(lang === 'ar' ? /[\u0600-\u06ff]/ : /[A-Za-z]/);
    }
    await rows.last().scrollIntoViewIfNeeded();
    await expect(rows.last()).toBeInViewport();
    await page.keyboard.press('Escape');
    await expect(shown(page)).toHaveCount(0);
  });
}

test('Keyboard shortcuts: a command the person gave other keys is listed with those keys', async ({ page, stayLocal: _ }) => {
  await start(page, 'en', ENGLISH);
  await openSettings(page, 'shortcuts');
  await row(page, 'Go to page…').locator('.prefs-shortcut .prefs-button').click();
  await page.keyboard.press('Control+Alt+g');
  await expect(row(page, 'Go to page…').locator('kbd')).toHaveText('Ctrl+Alt+G');
  await closeSettings(page);
  // They work…
  await page.keyboard.press('Control+Alt+g');
  await expect(page.getByRole('dialog', { name: /Go to page/ })).toBeVisible();
  await page.keyboard.press('Escape');
  // …so they are the keys the sheet teaches, and the old ones, which do nothing now, are not.
  await help(page, 'en', 'help.shortcuts');
  await expect(shown(page).locator('.shortcuts-table').first()).toContainText(words('en', 'shortcuts.goToPage'));
  await expect(shown(page).locator('.shortcuts-table').first()).toContainText('Ctrl+Alt+G');
  await expect(shown(page).locator('.shortcuts-table').first()).not.toContainText('Ctrl+Shift+N');
});

for (const how of ['Ctrl+F', 'the toolbar', 'Edit › Find']) {
  test(`Find opened from ${how} is ready to be typed in`, async ({ page, stayLocal: _ }) => {
    await start(page, 'en', ENGLISH);
    if (how === 'Ctrl+F') await page.keyboard.press('Control+f');
    else if (how === 'the toolbar') await page.getByRole('toolbar').getByRole('button', { name: 'Find', exact: true }).click();
    else {
      await page.getByRole('menubar').getByRole('menuitem', { name: 'Edit', exact: true }).click();
      await page.getByRole('menuitem', { name: /^Find/ }).first().click();
    }
    await expect.poll(() => inFind(page), 'the keyboard is in the search field').toBe(true);
  });
}
