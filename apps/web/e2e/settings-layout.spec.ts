import type { Locator, Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { test } from './helpers';

/**
 * Settings, looked at the way the owner's computer shows it: Windows, the
 * desktop app (so the quick tools, the drop panel and Put away are there),
 * Arabic and English, in a full window and in the small one a laptop at 200%
 * display scaling leaves (about 720 by 520).
 *
 * These breaks were found by walking every page (2026-12-21, the owner:
 * "breaking down, with lines up and down, very confusing"), and none of them
 * may come back:
 *  - a tile dragged in a picture of the drop panel, the ring, the menu, Home
 *    or the chat was drawn behind the Settings window, so nothing followed
 *    the pointer while the rows jumped about;
 *  - Put away's rule cards stood in one column a thousand pixels tall;
 *  - the open-source notices ran out of their card in a narrow window;
 *  - a long choice in a list (the model on the AI page) ran out of its card;
 *  - a tile held over a full row changed places with a different neighbour
 *    at every move of the pointer, so the row flickered.
 */

/** `ZOOD_SETTINGS_SWEEP=1` walks the pages at the sizes in between and in the dark look too, and keeps a picture of each under /tmp/agent-out/settings/sweep. */
const SWEEP = process.env.ZOOD_SETTINGS_SWEEP === '1';
const SIZES: ReadonlyArray<{ width: number; height: number }> = [
  { width: 720, height: 520 },
  { width: 1400, height: 1000 },
];
const WALKED = SWEEP ? [...SIZES, { width: 900, height: 600 }, { width: 1100, height: 700 }] : SIZES;
const THEMES = SWEEP ? (['light', 'dark'] as const) : (['light'] as const);
const LANGS = ['ar', 'en'] as const;

/** The desktop host, stood in for: what Settings asks of it, and nothing else. */
async function openSettings(page: Page, lang: 'ar' | 'en', size: { width: number; height: number }, theme: 'light' | 'dark' = 'light') {
  await page.setViewportSize(size);
  await page.addInitScript(([chosen, look]) => {
    Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'Win32', configurable: true });
    localStorage.setItem('warraq.preferences', JSON.stringify({ lang: chosen, theme: look }));
    let next = 1;
    let ring = { ring: true, background: true, scale: 1, shortcut: 'CommandOrControl+Alt+Z', dragKey: 'any', dropZone: true };
    let putAway: unknown = { on: true, desktop: true, downloads: true, waitMinutes: 2, madeFollow: true, since: 0, rules: [] };
    const home = 'C:\\Users\\Sami';
    (window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' } },
      transformCallback: () => next++,
      unregisterCallback: () => undefined,
      invoke: (cmd: string, args: Record<string, unknown> | undefined) => {
        switch (cmd) {
          case 'plugin:event|listen':
            return Promise.resolve(next++);
          case 'plugin:event|unlisten':
            return Promise.resolve(null);
          case 'shell_menu_state':
            return Promise.resolve({ kind: 'registry', on: true });
          case 'shell_menu_set':
            return Promise.resolve({ kind: 'registry', on: args?.on === true });
          case 'ring_settings':
            return Promise.resolve(ring);
          case 'ring_configure':
            ring = { ...ring, ...(args as Partial<typeof ring>) };
            return Promise.resolve(ring);
          case 'putaway_get':
            return Promise.resolve(putAway);
          case 'putaway_set':
            putAway = args?.settings;
            return Promise.resolve(putAway);
          case 'putaway_places':
            return Promise.resolve({
              home,
              documents: `${home}\\Documents`,
              pictures: `${home}\\Pictures`,
              videos: `${home}\\Videos`,
              music: `${home}\\Music`,
              desktop: `${home}\\Desktop`,
              downloads: `${home}\\Downloads`,
            });
          case 'system_user_name':
            return Promise.resolve('Sami');
          default:
            return Promise.reject(new Error(`not played by this stand-in: ${cmd}`));
        }
      },
    };
  }, [lang, theme] as const);
  await page.goto('/');
  await expect(page.locator('.shell')).toBeVisible();
  await page.keyboard.press('Control+,');
  await expect(page.locator('dialog.prefs-dialog')).toHaveJSProperty('open', true);
  await expect(page.locator('.prefs-nav-item').first()).toBeVisible();
}

async function goTo(page: Page, section: string) {
  await page.locator(`.prefs-nav-item:has(.prefs-nav-icon-${section})`).click();
  await expect(page.locator(`.prefs-nav-item.is-current .prefs-nav-icon-${section}`)).toBeVisible();
}

/** Everything wrong with the page on screen, in words; empty when it is sound. */
function faults(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const found: string[] = [];
    const dialog = document.querySelector<HTMLElement>('dialog.prefs-dialog')!;
    const sheet = document.querySelector<HTMLElement>('.prefs-page')!;
    const name = (element: Element) => `<${element.tagName.toLowerCase()} class="${element.getAttribute('class') ?? ''}"> "${(element.textContent ?? '').trim().slice(0, 32)}"`;
    if (document.documentElement.scrollWidth > window.innerWidth + 1) found.push('the window scrolls sideways');
    const frame = dialog.getBoundingClientRect();
    if (frame.left < -1 || frame.right > window.innerWidth + 1 || frame.top < -1 || frame.bottom > window.innerHeight + 1) found.push('Settings is not wholly inside the window');
    const inner = sheet.getBoundingClientRect();
    if (sheet.scrollWidth > sheet.clientWidth + 1) found.push(`the page scrolls sideways (${sheet.scrollWidth} in ${sheet.clientWidth})`);
    for (const element of sheet.querySelectorAll<HTMLElement>('*')) {
      // A picture's own shapes are clipped by the picture; a screen reader's line is one pixel on purpose.
      if (element.closest('svg') && element.tagName.toLowerCase() !== 'svg') continue;
      if (element.closest('.board-said')) continue;
      const style = getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const box = element.getBoundingClientRect();
      if (box.width <= 1 || box.height <= 1) continue;
      // A place that scrolls shows what is in it by scrolling; the rest must fit as they stand.
      const clipped = (one: Element | null): boolean => {
        for (let up = one; up && up !== sheet; up = up.parentElement) {
          const overflow = getComputedStyle(up);
          if (overflow.overflowX !== 'visible' || overflow.clipPath !== 'none') return true;
        }
        return false;
      };
      if ((box.left < inner.left - 1 || box.right > inner.right + 1) && !clipped(element.parentElement)) found.push(`runs out of the page: ${name(element)}`);
      if ((style.overflowX === 'auto' || style.overflowX === 'scroll') && element.scrollWidth > element.clientWidth + 1) found.push(`scrolls sideways: ${name(element)}`);
      // A control is whole: inside its card, not cut by it.
      if (element.matches('button, input, select, textarea, kbd, .segmented')) {
        const card = element.closest('.prefs-card');
        const edge = card?.getBoundingClientRect();
        if (edge && (box.left < edge.left - 1 || box.right > edge.right + 1)) found.push(`a control cut by its card: ${name(element)}`);
      }
      // Words stood on end, a letter or two to the line.
      for (const node of element.childNodes) {
        if (node.nodeType !== Node.TEXT_NODE || (node.textContent ?? '').trim().length < 6) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        const text = range.getBoundingClientRect();
        const line = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.4;
        if (text.width > 0 && text.width < 40 && text.height > 3 * line) found.push(`words in a column a letter wide: ${name(element)}`);
      }
    }
    // A grid of cards uses the row it is in: one column in a row with room for two is the break.
    for (const grid of sheet.querySelectorAll<HTMLElement>('.putaway-grid')) {
      const row = grid.closest('.prefs-row')!.getBoundingClientRect();
      const width = grid.getBoundingClientRect().width;
      if (width < row.width * 0.8) found.push(`a grid ${Math.round(width)} wide in a row ${Math.round(row.width)} wide`);
      const tops = new Set([...grid.children].map((card) => Math.round(card.getBoundingClientRect().top)));
      if (grid.children.length > 2 && tops.size === grid.children.length) found.push('the rule cards stand in one column');
    }
    // Tiles in a picture do not sit on one another (the ring's are placed round a circle, and checked by distance).
    for (const zone of sheet.querySelectorAll<HTMLElement>('[data-board-zone]')) {
      const tiles = [...zone.querySelectorAll<HTMLElement>('[data-board-item]')].map((tile) => ({ tile, box: tile.getBoundingClientRect() }));
      const edge = zone.getBoundingClientRect();
      for (let a = 0; a < tiles.length; a += 1) {
        const one = tiles[a]!;
        if (one.box.left < edge.left - 2 || one.box.right > edge.right + 2) found.push(`a tile outside its row: ${name(one.tile)}`);
        for (let b = a + 1; b < tiles.length; b += 1) {
          const other = tiles[b]!.box;
          const across = Math.min(one.box.right, other.right) - Math.max(one.box.left, other.left);
          const down = Math.min(one.box.bottom, other.bottom) - Math.max(one.box.top, other.top);
          if (across > 3 && down > 3) found.push(`tiles on one another: ${name(one.tile)} and ${name(tiles[b]!.tile)}`);
        }
      }
    }
    return [...new Set(found)];
  });
}

for (const lang of LANGS) {
  for (const size of WALKED) {
    for (const theme of THEMES) {
      test(`every Settings page fits its window: ${lang}, ${size.width}x${size.height}${theme === 'dark' ? ', dark' : ''}`, async ({ page, stayLocal: _ }) => {
        await openSettings(page, lang, size, theme);
        const sections = await page.locator('.prefs-nav-item .prefs-nav-icon').evaluateAll((icons) => icons.map((icon) => [...icon.classList].find((one) => one.startsWith('prefs-nav-icon-'))!.slice('prefs-nav-icon-'.length)));
        expect(sections, 'the desktop app has the quick tools').toContain('quick');
        for (const section of sections) {
          await goTo(page, section);
          const where = `${section}, ${lang}, ${size.width}x${size.height}`;
          if (section === 'quick') {
            await expect(page.locator('.board-island'), where).toBeVisible();
            await expect(page.locator('.board-ring'), where).toBeVisible();
            await expect(page.locator('.board-menu'), where).toBeVisible();
            await expect(page.locator('.putaway-card').nth(3), where).toBeVisible();
            // A rule's editor opens under the cards, as wide as they are.
            await page.locator('.putaway-card').nth(2).click();
            const editor = await page.locator('.putaway-editor').boundingBox();
            const grid = await page.locator('.putaway-grid').boundingBox();
            expect(Math.abs((editor?.width ?? 0) - (grid?.width ?? 1)), `the rule editor is as wide as the cards: ${where}`).toBeLessThan(2);
            expect(editor?.y ?? 0, `the rule editor is under the cards: ${where}`).toBeGreaterThanOrEqual((grid?.y ?? 0) + (grid?.height ?? 0));
          }
          if (section === 'about') {
            await page.locator('.prefs-notices summary').click();
            await expect(page.locator('.prefs-notices li').first()).toBeVisible();
          }
          if (SWEEP) await page.screenshot({ path: `/tmp/agent-out/settings/sweep/${section}-${lang}-${theme}-${size.width}.png` });
          expect(await faults(page), where).toEqual([]);
        }
      });
    }
  }
}

/* ------------------------------------------------------------ the drop panel */

interface Rows {
  big: string[];
  small: string[];
  pills: string[];
  tray: string[];
}

const rowsOf = (board: Locator): Promise<Rows> =>
  board.evaluate((root) => {
    const rows: Record<string, string[]> = {};
    for (const zone of root.querySelectorAll<HTMLElement>('[data-board-zone]')) rows[zone.dataset.boardZone!] = [...zone.querySelectorAll<HTMLElement>('[data-board-item]')].map((tile) => tile.dataset.boardItem!);
    return rows as unknown as Rows;
  });

const everyTile = (rows: Rows) => [...rows.big, ...rows.small, ...rows.pills, ...rows.tray].sort();

async function middle(locator: Locator) {
  const box = (await locator.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Nothing of a drag is left on screen. */
async function expectAtRest(page: Page, where: string) {
  await expect(page.locator('.board-ghost'), `no tile left in the air: ${where}`).toHaveCount(0);
  await expect(page.locator('.is-dragged, .is-dragging, .board-place.is-over'), `no drag marks left: ${where}`).toHaveCount(0);
  // The tiles have finished gliding to their places: where they are is where they stay.
  await page.waitForFunction(() => [...document.querySelectorAll('.board [data-board-item]')].every((tile) => tile.getAnimations().length === 0));
}

for (const lang of LANGS) {
  for (const size of SIZES) {
    test(`the drop panel picture: a dragged tile is seen under the pointer, lands once, and every tile is kept: ${lang}, ${size.width}x${size.height}`, async ({ page, stayLocal: _ }) => {
      const where = `${lang}, ${size.width}x${size.height}`;
      await openSettings(page, lang, size);
      await goTo(page, 'quick');
      const board = page.locator('.board-island');
      const sheet = page.locator('.prefs-page');
      const tile = (id: string) => board.locator(`[data-board-item="${id}"]`);
      const row = (id: string) => board.locator(`[data-board-zone="${id}"]`);
      await expect(tile('tile:web')).toBeVisible();
      const first = await rowsOf(board);
      const all = everyTile(first);
      expect(first.big.length, where).toBe(4);
      expect(new Set(all).size, where).toBe(all.length);

      // A big tile, taken by the pointer: it is drawn above Settings, its middle on the pointer.
      const taken = first.big[0]!;
      await tile(taken).scrollIntoViewIfNeeded();
      const from = await middle(tile(taken));
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(from.x + 8, from.y + 12, { steps: 3 });
      await page.mouse.move(from.x + 14, from.y + 30, { steps: 3 });
      const ghost = page.locator('.board-ghost');
      await expect(ghost, where).toHaveCount(1);
      const seen = await ghost.evaluate((element) => {
        const box = element.getBoundingClientRect();
        // The browser's top layer is the only place above a modal window.
        return { x: box.left + box.width / 2, y: box.top + box.height / 2, top: element.matches(':popover-open'), shown: getComputedStyle(element).display !== 'none' && box.width > 20 };
      });
      expect(seen.top && seen.shown, `the tile in hand is drawn above the Settings window: ${where}`).toBe(true);
      expect(Math.abs(seen.x - (from.x + 14)) + Math.abs(seen.y - (from.y + 30)), `the tile in hand is under the pointer: ${where}`).toBeLessThan(3);

      // Down to the page's bottom edge: the page scrolls until the tray comes under the pointer.
      const edge = (await sheet.boundingBox())!;
      const before = await sheet.evaluate((element) => element.scrollTop);
      await page.mouse.move(from.x, edge.y + edge.height - 10, { steps: 6 });
      await expect
        .poll(async () => {
          const tray = await row('tray').boundingBox();
          return tray !== null && tray.y > edge.y && tray.y + tray.height / 2 < edge.y + edge.height - 12;
        }, { message: `the page scrolls under a held tile: ${where}` })
        .toBe(true);
      if (size.height < 600) expect(await sheet.evaluate((element) => element.scrollTop), `it had to scroll: ${where}`).toBeGreaterThan(before);
      const tray = await middle(row('tray'));
      await page.mouse.move(tray.x, tray.y, { steps: 5 });
      await expect.poll(async () => (await rowsOf(board)).tray, where).toContain(taken);
      await page.mouse.up();
      await expectAtRest(page, where);
      let now = await rowsOf(board);
      expect(now.tray, where).toEqual([taken]);
      expect(now.big, where).toEqual(first.big.slice(1));
      expect(everyTile(now), `every tile exactly once: ${where}`).toEqual(all);

      // A small chip into the big row grows into a big tile there.
      const chip = now.small[0]!;
      // (The rows in the middle of the page, away from the edges that scroll it.)
      await row('small').evaluate((element) => element.scrollIntoView({ block: 'center' }));
      const chipAt = await middle(tile(chip));
      const bigAt = await middle(row('big'));
      await page.mouse.move(chipAt.x, chipAt.y);
      await page.mouse.down();
      await page.mouse.move(chipAt.x, chipAt.y - 10, { steps: 3 });
      await page.mouse.move(bigAt.x, bigAt.y, { steps: 8 });
      await expect.poll(async () => (await rowsOf(board)).big, where).toContain(chip);
      await page.mouse.up();
      await expectAtRest(page, where);
      now = await rowsOf(board);
      expect(now.big.length, where).toBe(4);
      expect(now.small, where).not.toContain(chip);
      expect(everyTile(now), `every tile exactly once: ${where}`).toEqual(all);
      await expect(tile(chip), where).toHaveClass(/board-item-big/);

      // The big row is full: one more changes places with the one it lands on.
      const extra = now.small[0]!;
      const target = now.big[1]!;
      await row('small').evaluate((element) => element.scrollIntoView({ block: 'center' }));
      const extraAt = await middle(tile(extra));
      const targetAt = await middle(tile(target));
      await page.mouse.move(extraAt.x, extraAt.y);
      await page.mouse.down();
      await page.mouse.move(extraAt.x, extraAt.y - 10, { steps: 3 });
      await page.mouse.move(targetAt.x, targetAt.y, { steps: 8 });
      await expect.poll(async () => (await rowsOf(board)).big, where).toContain(extra);
      // Held there, the row settles: it once changed places with a neighbour at every move of the pointer.
      await page.waitForTimeout(400);
      const settled = await rowsOf(board);
      expect(settled.big.indexOf(extra), `it takes the place of the one it was put on: ${where}`).toBe(1);
      for (const nudge of [1, -1, 2, -2, 1, 0]) {
        await page.mouse.move(targetAt.x + nudge, targetAt.y + nudge);
        expect(await rowsOf(board), `a full row does not flicker under a held tile: ${where}`).toEqual(settled);
      }
      await page.mouse.up();
      await expectAtRest(page, where);
      now = await rowsOf(board);
      expect(now.big.length, `a full row stays full: ${where}`).toBe(4);
      expect(now.small, where).toContain(target);
      expect(everyTile(now), `every tile exactly once: ${where}`).toEqual(all);

      // Escape in the middle of a drag puts the tile back and leaves Settings open.
      const kept = await rowsOf(board);
      const held = kept.small[1]!;
      await tile(held).scrollIntoViewIfNeeded();
      const heldAt = await middle(tile(held));
      await page.mouse.move(heldAt.x, heldAt.y);
      await page.mouse.down();
      await page.mouse.move(heldAt.x + 20, heldAt.y + 40, { steps: 5 });
      await expect(page.locator('.board-ghost'), where).toHaveCount(1);
      await page.keyboard.press('Escape');
      await expectAtRest(page, where);
      await expect(page.locator('dialog.prefs-dialog'), `Escape ends the drag, not Settings: ${where}`).toHaveJSProperty('open', true);
      await page.mouse.up();
      expect(await rowsOf(board), where).toEqual(kept);

      // By the keyboard: the arrows move a tile along its row, Delete takes it off the panel.
      const keyed = kept.big[0]!;
      await tile(keyed).focus();
      await page.keyboard.press(lang === 'ar' ? 'ArrowLeft' : 'ArrowRight');
      await expect.poll(async () => (await rowsOf(board)).big.indexOf(keyed), where).toBe(1);
      await page.keyboard.press('Delete');
      await expect.poll(async () => (await rowsOf(board)).tray, where).toContain(keyed);
      now = await rowsOf(board);
      expect(now.big.length, where).toBe(3);
      expect(everyTile(now), `every tile exactly once: ${where}`).toEqual(all);

      // An emptied row keeps its place in the picture, to be dropped into again.
      for (const one of now.big) {
        await tile(one).focus();
        await page.keyboard.press('Delete');
      }
      await expect.poll(async () => (await rowsOf(board)).big, where).toEqual([]);
      expect((await row('big').boundingBox())?.height ?? 0, `an empty row does not collapse: ${where}`).toBeGreaterThan(60);
      await expectAtRest(page, where);
      expect(await faults(page), `after the moves: ${where}`).toEqual([]);

      // What was arranged is what the app keeps.
      const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('zood.settings') ?? '{}') as { dropBig?: string[]; dropSmall?: string[]; dropPills?: string[] });
      now = await rowsOf(board);
      expect({ big: stored.dropBig, small: stored.dropSmall, pills: stored.dropPills }, where).toEqual({ big: now.big, small: now.small, pills: now.pills });

      // Start again: the first layout, whole.
      await page.locator('.prefs-group', { has: board }).locator('.prefs-row:not(.prefs-row-stacked) .prefs-button').click();
      await expect.poll(() => rowsOf(board), where).toEqual(first);
      await expectAtRest(page, where);
    });
  }
}

/* ------------------------------------------------------------------ shortcuts */

for (const lang of LANGS) {
  test(`a shortcut is recorded, a taken one is refused in words that fit the row, and Reset brings the first one back: ${lang}`, async ({ page, stayLocal: _ }) => {
    const size = SIZES[0]!;
    const where = `${lang}, ${size.width}x${size.height}`;
    await openSettings(page, lang, size);
    await goTo(page, 'shortcuts');
    const rows = page.locator('.prefs-page .prefs-row:has(.prefs-shortcut)');
    const open = rows.nth(0);
    const save = rows.nth(1);
    await expect(open.locator('kbd'), where).toHaveText('Ctrl+O');
    await expect(save.locator('kbd'), where).toHaveText('Ctrl+S');

    // Save's keys are taken: the row says by what, and keeps listening.
    await open.locator('.prefs-button').click();
    await page.keyboard.press('Control+s');
    await expect(open.getByRole('alert'), where).toBeVisible();
    expect(await faults(page), `with the refusal on screen: ${where}`).toEqual([]);

    // The longest keys there are still fit.
    await page.keyboard.press('Control+Alt+Shift+F8');
    await expect(open.locator('kbd'), where).toHaveText('Ctrl+Alt+Shift+F8');
    await expect(open.getByRole('alert'), where).toHaveCount(0);
    for (const at of [1, 2, 3]) {
      await rows.nth(at).locator('.prefs-button').click();
      await page.keyboard.press(`Control+Alt+Shift+F${at + 1}`);
      await expect(rows.nth(at).locator('kbd'), where).toHaveText(`Ctrl+Alt+Shift+F${at + 1}`);
    }
    expect(await faults(page), `with long shortcuts: ${where}`).toEqual([]);

    // Escape while listening keeps the keys and keeps Settings open.
    await open.locator('.prefs-button').click();
    await page.keyboard.press('Escape');
    await expect(page.locator('dialog.prefs-dialog'), where).toHaveJSProperty('open', true);
    await expect(open.locator('kbd'), where).toHaveText('Ctrl+Alt+Shift+F8');

    // One back, then all of them.
    await open.locator('.prefs-link').click();
    await expect(open.locator('kbd'), where).toHaveText('Ctrl+O');
    await page.locator('.prefs-page .prefs-group').last().locator('.prefs-button').click();
    await expect(save.locator('kbd'), where).toHaveText('Ctrl+S');
    await expect(page.locator('.prefs-page .prefs-link'), where).toHaveCount(0);

    // The ring's own shortcut, on the quick tools page.
    await goTo(page, 'quick');
    const ring = page.locator('.prefs-page .prefs-row:has(.prefs-shortcut)').first();
    await ring.locator('.prefs-button').click();
    await page.keyboard.press('Control+Alt+Shift+F9');
    await expect(ring.locator('kbd'), where).toHaveText('Ctrl+Alt+Shift+F9');
    expect(await faults(page), `with the ring's shortcut changed: ${where}`).toEqual([]);
    await ring.locator('.prefs-link').click();
    await expect(ring.locator('kbd'), where).toHaveText('Ctrl+Alt+Z');
  });
}
