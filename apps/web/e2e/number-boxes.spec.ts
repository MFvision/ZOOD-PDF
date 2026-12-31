import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { test } from './helpers';
import { openQuick, pdfOf, say } from './quickHost';

/**
 * Number boxes hold what is typed. Emptied, these went back to a number of
 * their own at once, and what was typed next was added to it: 40 became
 * 7240 in the watermark's size (docs/bugs/BUGS.md, G3, in its other places).
 */

async function clearAndType(box: Locator, number: string) {
  await box.click();
  await box.press('End');
  for (let left = (await box.inputValue()).length; left > 0; left -= 1) await box.press('Backspace');
  await box.pressSequentially(number);
  await expect(box).toHaveValue(number);
  await box.press('Tab');
  await expect(box, 'and keeps it when left').toHaveValue(number);
}

const box = (page: Page, name: string) => page.getByRole('spinbutton', { name, exact: true });

for (const lang of ['ar', 'en'] as const) {
  test.describe(lang === 'ar' ? 'in Arabic' : 'in English', () => {
    test("a quick tool's marks: size, opacity, angle, first number and digits", async ({ page, stayLocal: _ }) => {
      await page.setViewportSize({ width: 760, height: 640 });
      await openQuick(page, lang, 'watermark', { 'five.pdf': pdfOf(5) });
      await clearAndType(box(page, say(lang, 'marks.size')), '40');
      await clearAndType(box(page, say(lang, 'marks.opacity')), '55');
      await clearAndType(box(page, say(lang, 'marks.rotation')), '-30');
      await page.locator('.quick-options select').first().selectOption('bates');
      await clearAndType(box(page, say(lang, 'marks.start')), '12');
      await clearAndType(box(page, say(lang, 'marks.digits')), '4');
      await page.locator('.quick-options select').first().selectOption('pageNumber');
      await clearAndType(box(page, say(lang, 'marks.start')), '7');
    });

    test('Put away: the days before the Bin', async ({ page, stayLocal: _ }) => {
      await page.addInitScript((language) => {
        Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'Win32', configurable: true });
        localStorage.setItem('warraq.preferences', JSON.stringify({ lang: language, theme: 'light' }));
        let next = 1;
        const rule = { name: 'installers', icon: 'folder', exts: ['exe'], words: [], to: '', bin: true, binDays: 2 };
        let putAway: unknown = { on: true, desktop: true, downloads: true, waitMinutes: 2, madeFollow: true, since: 0, rules: [rule] };
        const w = window as unknown as Record<string, unknown>;
        w.__putAway = () => putAway;
        w.__TAURI_INTERNALS__ = {
          metadata: { currentWindow: { label: 'main' } },
          transformCallback: () => next++,
          unregisterCallback: () => undefined,
          invoke: async (cmd: string, args: { settings?: unknown } | undefined) => {
            if (cmd === 'plugin:event|listen') return next++;
            if (cmd === 'shell_menu_state') return { kind: 'registry', on: true };
            if (cmd === 'ring_settings') return { ring: true, background: true, scale: 1, shortcut: 'CommandOrControl+Alt+Z', dragKey: 'any', dropZone: true };
            if (cmd === 'putaway_set') putAway = args!.settings;
            if (cmd.startsWith('putaway_') && cmd !== 'putaway_places') return putAway;
            if (cmd === 'putaway_places') return { home: 'C:\\', documents: 'C:\\d', pictures: 'C:\\p', videos: 'C:\\v', music: 'C:\\m', desktop: 'C:\\k', downloads: 'C:\\w' };
            throw new Error(`not played by this stand-in: ${cmd}`);
          },
        };
      }, lang);
      await page.goto('/');
      await expect(page.locator('.shell')).toBeVisible();
      await page.keyboard.press('Control+,');
      await page.locator('.prefs-nav-item:has(.prefs-nav-icon-quick)').click();
      await page.locator('.putaway-card', { hasText: 'installers' }).click();
      await clearAndType(box(page, say(lang, 'putAway.edit.days')), '30');
      const kept = await page.evaluate(() => (window as unknown as { __putAway: () => { rules: { binDays: number }[] } }).__putAway());
      expect(kept.rules[0]!.binDays).toBe(30);
    });
  });
}
