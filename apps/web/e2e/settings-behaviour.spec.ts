import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { DEFAULT_SETTINGS } from '../../../packages/ui/src/state/settings';
import type { AppSettings } from '../../../packages/ui/src/state/settings';
import { embedZoom, test } from './helpers';
import type { Boot, Control, Host, Rows } from './settingsProof';
import { DOCS, arrange, boot, callsOf, choice, closeSettings, copiesIn, everythingKept, kept, onHtml, openDoc, openSettings, pathOf, pick, ready, row, rowsOf, styleOf, tabs, toggle, typed, usable, view, watch } from './settingsProof';

/**
 * Every setting does what it says, keeps its value, and never breaks the app
 * (the owner, 2026-12-21: he changed settings and things "broke down").
 * `settings-layout.spec.ts` proves the Settings pages are drawn whole; this
 * proves what each control does.
 *
 * For every setting in `packages/ui/src/state/settings.ts`, and every value
 * it can take, the real Settings window is driven and then:
 *  (a) the app is looked at for the effect the setting names;
 *  (b) the value is still there after a reload, and a second window of the
 *      same app (sharing its storage) shows it without being told;
 *  (c) no error was reported, and a file still opens and a tool still opens.
 *
 * The table below has one entry per setting. A setting added to
 * `settings.ts` without an entry here fails "every setting has its proof".
 *
 * Desktop-only settings run against a stand-in for the desktop host
 * (`settingsProof.ts`): what the app asks of the host is proven, the host's
 * own part (Windows, macOS) is not. `docs/testing/settings-proof.md` says
 * which is which.
 */

type Key = keyof AppSettings;

/** A setting's proof walks every value it has; `ZOOD_PROOF_TIMEOUT` shortens the wait while one is being worked on. */
const PROOF_TIMEOUT = Number(process.env.ZOOD_PROOF_TIMEOUT ?? 420_000);

interface Value extends Control {
  name: string;
  /** What the app keeps for it. */
  stored: unknown;
  /** The app, started again with this value kept: what it shows. */
  effect: (page: Page) => Promise<void>;
  /** Something measured on screen that must differ between the values. */
  sign?: (page: Page) => Promise<string>;
}

interface Proof {
  section: string;
  host: Host;
  /** How far the proof goes: in the app itself, or only as far as what is asked of the stand-in host. */
  proven: 'app' | 'stub';
  seed?: Record<string, unknown>;
  storage?: Record<string, unknown>;
  session?: number[];
  viewport?: { width: number; height: number };
  /** The app's clock is the test's (autosave, the update check at launch). */
  clock?: boolean;
  values: Value[];
}

const BOARD = { home: '.board-home', chat: '.board-chat', ring: '.board-ring', menu: '.board-menu', island: '.board-island' } as const;

/** A value chosen by laying out a picture. */
const laid = (board: string, rows: Rows): Control => ({
  choose: (page) => arrange(page.locator(`.prefs-page ${board}`), rows),
  shown: async (page) => {
    for (const [name, order] of Object.entries(rows)) await expect.poll(async () => (await rowsOf(page.locator(`.prefs-page ${board}`)))[name]).toEqual(order);
  },
});

const both = (...controls: Control[]): Control => ({
  choose: async (page) => {
    for (const control of controls) await control.choose(page);
  },
  shown: async (page) => {
    for (const control of controls) await control.shown(page);
  },
});

/** Records the next keys pressed as the shortcut of the row named `label`. */
const keys = (label: string, combo: string, shownAs: string): Control => ({
  choose: async (page) => {
    await row(page, label).locator('.prefs-shortcut .prefs-button').click();
    await page.keyboard.press(combo);
  },
  shown: (page) => expect(row(page, label).locator('kbd')).toHaveText(shownAs),
});

const homeOrder = (page: Page) =>
  page.locator('.home-content').evaluate((content) =>
    [...content.children]
      .map((child) => (child.matches('.home-cards') ? 'actions' : child.getAttribute('aria-labelledby') === 'home-recent' ? 'recent' : child.getAttribute('aria-labelledby') === 'home-tools' ? 'tools' : child.getAttribute('aria-labelledby') === 'home-starred' ? 'starred' : null))
      .filter((one) => one !== null) as string[],
  );

const chips = (page: Page) => page.locator('.home-ai .home-chip').allTextContents();
const CHIP: Record<string, string> = { summarize: 'Summarize this document', keyPoints: 'Find the key points', explain: 'Explain it simply', translate: 'Translate', email: 'Draft an email from it', quiz: 'Make a quiz' };

const ACCENT: Record<string, string> = { blue: '#007aff', purple: '#9b51e0', pink: '#e0306e', red: '#e5352b', orange: '#e07800', green: '#26a148', graphite: '#6e6e73' };

/** Two pages of a spread stand side by side: the same top, different left. */
const sideBySide = (pages: { left: number; top: number }[]) => pages.some((one) => pages.some((other) => Math.abs(one.top - other.top) < 30 && Math.abs(one.left - other.left) > 100));

const save = async (page: Page) => {
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('toolbar').getByRole('button', { name: 'Save', exact: true }).click()]);
  await download.cancel().catch(() => undefined);
};

/** Makes the open document unsaved work (one page turned). */
async function edit(page: Page) {
  const pane = page.locator('.pane-end.inspector');
  if (!(await pane.isVisible())) await page.getByRole('toolbar').getByRole('button', { name: 'Tools panel', exact: true }).click();
  await pane.locator('.tool-card', { hasText: 'Organize' }).first().click();
  await pane.getByRole('button', { name: 'Select all', exact: true }).click();
  await pane.getByRole('button', { name: 'Rotate clockwise', exact: true }).click();
  await pane.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(page.getByRole('toolbar').getByRole('status', { name: 'Document status' })).toContainText('Edited');
}

/** The real ring window (`?ring`), with a PDF in hand: the names round it, in order. */
async function ringShows(page: Page): Promise<string[]> {
  const ring = await page.context().newPage();
  await ring.addInitScript(() => {
    const callbacks = new Map<number, (event: unknown) => void>();
    const listeners: { event: string; handler: number }[] = [];
    let next = 1;
    const w = window as unknown as Record<string, unknown>;
    w.__listening = () => listeners.map((one) => one.event);
    w.__emit = (event: string, payload: unknown) => {
      for (const one of listeners) if (one.event === event) callbacks.get(one.handler)?.({ event, payload });
    };
    w.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'ring' } },
      transformCallback(callback: (event: unknown) => void) {
        const id = next++;
        callbacks.set(id, callback);
        return id;
      },
      unregisterCallback: (id: number) => callbacks.delete(id),
      invoke(cmd: string, args: { event: string; handler: number } | undefined) {
        if (cmd === 'plugin:event|listen' && args) {
          listeners.push({ event: args.event, handler: args.handler });
          return Promise.resolve(listeners.length);
        }
        return Promise.resolve(cmd === 'ring_phone' ? false : null);
      },
    };
  });
  await ring.goto('/?ring');
  await expect.poll(() => ring.evaluate(() => (window as unknown as { __listening: () => string[] }).__listening())).toContain('ring://files');
  await ring.evaluate(() => (window as unknown as { __emit: (event: string, payload: unknown) => void }).__emit('ring://files', { names: ['عقد.pdf'] }));
  await expect(ring.locator('main.ring.ring-visible')).toBeVisible();
  const names = await ring.locator('.ring-segment').evaluateAll((segments) => segments.map((segment) => segment.getAttribute('aria-label') ?? ''));
  await ring.close();
  return names;
}

/** The real drop panel (`?dropzone=1`), with a picture and a PDF in hand: what is in each of its rows. */
async function panelShows(page: Page): Promise<{ big: string[]; small: string[]; pills: string[] }> {
  const panel = await page.context().newPage();
  await panel.emulateMedia({ reducedMotion: 'reduce' });
  await panel.setViewportSize({ width: 660, height: 290 });
  await panel.addInitScript(() => {
    const callbacks = new Map<number, (event: unknown) => void>();
    const listeners: { event: string; handler: number }[] = [];
    let next = 1;
    const w = window as unknown as Record<string, unknown>;
    w.__listening = () => listeners.map((one) => one.event);
    w.__emit = (event: string, payload: unknown) => {
      for (const one of listeners) if (one.event === event) callbacks.get(one.handler)?.({ event, payload });
    };
    w.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'dropzone' } },
      transformCallback(callback: (event: unknown) => void) {
        const id = next++;
        callbacks.set(id, callback);
        return id;
      },
      unregisterCallback: (id: number) => callbacks.delete(id),
      invoke(cmd: string, args: { event: string; handler: number } | undefined) {
        if (cmd === 'plugin:event|listen' && args) {
          listeners.push({ event: args.event, handler: args.handler });
          return Promise.resolve(listeners.length);
        }
        if (cmd === 'shelf_items') return Promise.resolve([]);
        return Promise.resolve(cmd === 'shelf_has_phone' ? true : null);
      },
    };
  });
  await panel.goto('/?dropzone=1');
  const emit = (event: string, payload: unknown) => panel.evaluate(([name, sent]) => (window as unknown as { __emit: (event: string, payload: unknown) => void }).__emit(name as string, sent), [event, payload] as const);
  await expect.poll(() => panel.evaluate(() => (window as unknown as { __listening: () => string[] }).__listening())).toContain('drop://pointer');
  await emit('drop://state', { look: 'open', count: 0, over: false });
  await emit('drop://hand', { names: ['صورة.png', 'عقد.pdf', 'ملحق.pdf'], pictures: [], gone: [] });
  await emit('drop://state', { look: 'over', count: 0, over: true });
  await expect(panel.locator('.zood-drop-stow')).toBeVisible();
  const rows = await panel.evaluate(() => {
    const ids = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].map((one) => one.dataset.drop ?? '').filter((id) => id !== 'keep');
    return { big: ids('.stow-tiles [data-drop]'), small: ids('.stow-formats [data-drop]'), pills: ids('.stow-more [data-drop]') };
  });
  await panel.close();
  return rows;
}

const RECENT_60 = Array.from({ length: 60 }, (_unused, n) => `kept ${n + 1}.pdf`);

const dropRowsProof = (name: 'dropBig' | 'dropSmall' | 'dropPills', layouts: { name: string; rows: { big: string[]; small: string[]; pills: string[] } }[]): Proof => ({
  section: 'quick',
  host: 'desktop',
  proven: 'app',
  // Auto off: the panel is exactly as laid out.
  seed: { dropAuto: false },
  values: layouts.map((layout) => ({
    name: layout.name,
    stored: layout.rows[name === 'dropBig' ? 'big' : name === 'dropSmall' ? 'small' : 'pills'],
    ...laid(BOARD.island, layout.rows),
    effect: async (page) => {
      const shown = await panelShows(page);
      const there = new Set([...shown.big, ...shown.small, ...shown.pills]);
      // The real panel shows, of each row, what does something with the files in hand, in the order laid out.
      expect(shown.big, 'the big row').toEqual(layout.rows.big.filter((id) => there.has(id)));
      expect(shown.small, 'the small row').toEqual(layout.rows.small.filter((id) => there.has(id)));
      expect(shown.pills, 'the bottom row').toEqual(layout.rows.pills.filter((id) => there.has(id)));
      expect(there.size, 'the panel shows targets').toBeGreaterThan(3);
    },
  })),
});

const FIRST_PANEL = { big: [...DEFAULT_SETTINGS.dropBig], small: [...DEFAULT_SETTINGS.dropSmall], pills: [...DEFAULT_SETTINGS.dropPills] };

const PROOFS: Record<Key, Proof> = {
  /* ---------------------------------------------------------------- General */
  startWith: {
    section: 'general',
    host: 'desktop',
    proven: 'stub',
    session: [1],
    values: [
      {
        name: 'home',
        stored: 'home',
        ...choice('When the app opens', 'Home screen'),
        effect: async (page) => {
          await expect(page.locator('.home')).toBeVisible();
          await expect(tabs(page)).toHaveCount(0);
          expect(await callsOf(page, 'read_file_bytes'), 'the last run’s files are not read').toEqual([]);
        },
      },
      {
        name: 'reopen',
        stored: 'reopen',
        ...choice('When the app opens', 'Last documents'),
        effect: async (page) => {
          await expect(tabs(page)).toHaveCount(1);
          await expect(tabs(page).first()).toContainText('file 2');
        },
      },
    ],
  },

  /* ------------------------------------------------------------- Appearance */
  icons: {
    section: 'appearance',
    host: 'web',
    proven: 'app',
    values: [
      {
        name: 'plain',
        stored: 'plain',
        ...toggle('Coloured icons', false),
        effect: async (page) => {
          expect(await onHtml(page, 'icons')).toBe('plain');
          expect(await styleOf(page, '.home .tool-icon', 'box-shadow')).toBe('none');
        },
        sign: async (page) => `${await styleOf(page, '.home .tool-icon', 'color')} on ${await styleOf(page, '.home .tool-icon', 'background-color')}`,
      },
      {
        name: 'color',
        stored: 'color',
        ...toggle('Coloured icons', true),
        effect: async (page) => expect(await onHtml(page, 'icons')).toBeNull(),
        sign: async (page) => `${await styleOf(page, '.home .tool-icon', 'color')} on ${await styleOf(page, '.home .tool-icon', 'background-color')}`,
      },
    ],
  },
  iconSize: {
    section: 'appearance',
    host: 'web',
    proven: 'app',
    values: (
      [
        ['small', 'Small', 0.86],
        ['large', 'Large', 1.18],
        ['medium', 'Medium', 1],
      ] as const
    ).map(([value, label, scale]) => ({
      name: value,
      stored: value,
      ...choice('Icon size', label),
      effect: async (page: Page) => {
        expect(await onHtml(page, 'iconSize')).toBe(value === 'medium' ? null : value);
        // A plain icon of the sidebar (Home), a tool's tile there, and the glyph in the tile: each drawn at
        // the size chosen, once. (The glyph was sized twice: 74% for Small, 139% for Large.)
        const sizes = await page.evaluate(() => {
          const drawn = (selector: string) => {
            const icon = document.querySelector<SVGElement | HTMLElement>(selector)!;
            return icon.getBoundingClientRect().width / (Number(icon.getAttribute('width')) || (icon as HTMLElement).offsetWidth);
          };
          return { plain: drawn('.home-sidebar .home-nav:not(.home-nav-tools) .lucide'), tile: drawn('.home-sidebar .home-nav-tools .tool-icon'), glyph: drawn('.home-sidebar .home-nav-tools .tool-icon .lucide') };
        });
        expect(sizes.plain, 'a sidebar icon').toBeCloseTo(scale, 1);
        expect(sizes.tile, 'a tool’s tile').toBeCloseTo(scale, 1);
        expect(sizes.glyph, 'the glyph in a tool’s tile').toBeCloseTo(scale, 1);
      },
      sign: async (page: Page) => String(await page.locator('.home-sidebar .home-nav-tools .tool-icon .lucide').first().evaluate((icon) => Math.round(icon.getBoundingClientRect().width * 10))),
    })),
  },
  accent: {
    section: 'appearance',
    host: 'web',
    proven: 'app',
    // Liquid Glass: a look whose own accent is none of the seven.
    seed: {},
    values: (['blue', 'purple', 'pink', 'red', 'orange', 'green', 'graphite', 'look'] as const).map((value) => {
      const swatch = (page: Page) => page.locator(`.prefs-page [data-accent-swatch="${value}"]`);
      return {
        name: value,
        stored: value,
        choose: (page: Page) => swatch(page).click(),
        shown: (page: Page) => expect(swatch(page)).toHaveAttribute('aria-checked', 'true'),
        effect: async (page: Page) => {
          expect(await onHtml(page, 'accent')).toBe(value === 'look' ? null : value);
          if (value !== 'look') expect(await styleOf(page, 'html', '--accent')).toBe(ACCENT[value]);
          else expect(Object.values(ACCENT)).not.toContain(await styleOf(page, 'html', '--accent'));
        },
        // Home's place in the sidebar is marked in the accent.
        sign: (page: Page) => styleOf(page, '.home-nav-item.is-current', 'background-color'),
      };
    }),
  },
  reduceTransparency: {
    section: 'appearance',
    host: 'web',
    proven: 'app',
    values: [
      {
        name: 'on',
        stored: 'on',
        ...toggle('Reduce transparency', true),
        effect: async (page) => {
          expect(await onHtml(page, 'reduceTransparency')).toBe('on');
          expect(await styleOf(page, 'html', '--blur-regular')).toBe('none');
          expect(await styleOf(page, '.home-sidebar', 'backdrop-filter')).toBe('none');
        },
      },
      {
        name: 'system',
        stored: 'system',
        ...toggle('Reduce transparency', false),
        effect: async (page) => {
          expect(await onHtml(page, 'reduceTransparency')).toBeNull();
          expect(await styleOf(page, 'html', '--blur-regular')).not.toBe('none');
        },
      },
    ],
  },
  reduceMotion: {
    section: 'appearance',
    host: 'web',
    proven: 'app',
    values: [
      {
        name: 'on',
        stored: 'on',
        ...toggle('Reduce motion', true),
        effect: async (page) => {
          expect(await onHtml(page, 'reduceMotion')).toBe('on');
          // Nothing glides: a control's change takes no time at all.
          expect(parseFloat(await styleOf(page, '.home-nav-item', 'transition-duration'))).toBeLessThan(0.001);
          expect(parseFloat(await styleOf(page, '.home-add', 'transition-duration'))).toBeLessThan(0.001);
        },
      },
      {
        name: 'system',
        stored: 'system',
        ...toggle('Reduce motion', false),
        effect: async (page) => {
          expect(await onHtml(page, 'reduceMotion')).toBeNull();
          expect(parseFloat(await styleOf(page, '.home-add', 'transition-duration'))).toBeGreaterThan(0.01);
        },
      },
    ],
  },
  menuBar: {
    section: 'appearance',
    host: 'web',
    proven: 'app',
    values: [
      {
        name: 'all',
        stored: 'all',
        ...choice('Menu', 'All'),
        effect: async (page) => {
          const menu = page.getByRole('tablist', { name: 'Main menu' });
          await expect(menu.getByRole('tab')).toHaveText(['ZOOD PDF', 'File', 'Edit', 'View', 'Tools', 'Help']);
          await menu.getByRole('tab', { name: 'File' }).click();
          await expect(page.getByRole('toolbar', { name: 'File' }).getByRole('button').first()).toBeVisible();
          await expect(page.getByRole('toolbar', { name: 'Commands shown as buttons' })).toHaveCount(0);
        },
      },
      {
        name: 'custom',
        stored: 'custom',
        ...choice('Menu', 'Custom'),
        effect: async (page) => {
          await expect(page.getByRole('toolbar', { name: 'Commands shown as buttons' }).getByRole('button')).toHaveCount(DEFAULT_SETTINGS.menuBarItems.length);
          await expect(page.getByRole('tablist', { name: 'Main menu' })).toHaveCount(0);
        },
      },
      {
        name: 'menus',
        stored: 'menus',
        ...choice('Menu', 'Sub-menus'),
        effect: async (page) => {
          await expect(page.getByRole('toolbar', { name: 'Commands shown as buttons' })).toHaveCount(0);
          await expect(page.getByRole('tablist', { name: 'Main menu' })).toHaveCount(0);
          // A drop-down menu opens and holds commands.
          await page.locator('.menubar .menu-button', { hasText: 'File' }).click();
          await expect(page.getByRole('menuitem', { name: /^Open…/ }).first()).toBeVisible();
          await page.keyboard.press('Escape');
        },
      },
    ],
  },
  menuBarItems: {
    section: 'appearance',
    host: 'web',
    proven: 'app',
    seed: { menuBar: 'custom' },
    values: (() => {
      const boxes = (page: Page) => page.locator('.prefs-menu-commands input[type="checkbox"]');
      const ticked = (page: Page) => page.locator('.prefs-menu-commands label.prefs-check:has(input:checked) span').allTextContents();
      const set = (want: (id: string, label: string) => boolean): Control => ({
        choose: async (page) => {
          const count = await boxes(page).count();
          for (let at = 0; at < count; at += 1) {
            const label = (await page.locator('.prefs-menu-commands label.prefs-check span').nth(at).textContent()) ?? '';
            await boxes(page).nth(at).setChecked(want('', label));
          }
        },
        shown: async (page) => {
          const labels = await page.locator('.prefs-menu-commands label.prefs-check span').allTextContents();
          await expect.poll(() => ticked(page)).toEqual(labels.filter((label) => want('', label)));
        },
      });
      const shownAsButtons = async (page: Page, labels: (all: string[]) => string[]) => {
        await openSettings(page, 'appearance');
        const chosen = await ticked(page);
        await closeSettings(page);
        const bar = page.getByRole('toolbar', { name: 'Commands shown as buttons' });
        if (chosen.length === 0) return expect(bar.getByRole('button')).toHaveCount(0);
        const buttons = await bar.getByRole('button').allTextContents();
        expect([...buttons].sort(), 'each ticked command is a button, and no other').toEqual([...labels(chosen)].sort());
        // Not one of them is pushed out of the window.
        const out = await bar.getByRole('button').evaluateAll((all) => all.filter((button) => button.getBoundingClientRect().right > window.innerWidth + 1 || button.getBoundingClientRect().left < -1).length);
        expect(out, 'buttons outside the window').toBe(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'the window does not scroll sideways').toBe(true);
      };
      return [
        {
          name: 'only Find',
          stored: ['find'],
          ...set((_id, label) => label === 'Find…'),
          effect: async (page: Page) => {
            await shownAsButtons(page, (all) => all);
            // And the button runs the command.
            await openDoc(page, 'web', 0);
            await page.getByRole('toolbar', { name: 'Commands shown as buttons' }).getByRole('button', { name: 'Find…' }).click();
            await expect.poll(() => page.evaluate(() => document.querySelector('embedpdf-container')?.shadowRoot?.querySelector('input[type="text"], input[type="search"]') !== null)).toBe(true);
          },
        },
        {
          name: 'every command',
          stored: expect.arrayContaining(['open', 'save', 'find', 'settings']),
          ...set(() => true),
          effect: (page: Page) => shownAsButtons(page, (all) => all),
        },
        {
          name: 'none',
          stored: [],
          ...set(() => false),
          effect: async (page: Page) => {
            await shownAsButtons(page, () => []);
            // With nothing chosen the menus are still there, and Settings with them.
            await expect(page.locator('.menubar .menu-button').first()).toBeVisible();
          },
        },
      ];
    })(),
  },

  /* ---------------------------------------------------------------- Viewing */
  pageLayout: {
    section: 'viewing',
    host: 'web',
    proven: 'app',
    values: (
      [
        ['single', 'none'],
        ['two', 'odd'],
        ['book', 'even'],
        ['continuous', 'none'],
      ] as const
    ).map(([value, spread]) => ({
      name: value,
      stored: value,
      ...pick('Page layout', value),
      effect: async (page: Page) => {
        await openDoc(page, 'web', 0);
        await expect.poll(async () => (await view(page)).spread).toBe(spread);
        await expect
          .poll(async () => {
            const { pages } = await view(page);
            const lefts = new Set(pages.map((one) => Math.round(one.left / 30)));
            const tops = new Set(pages.map((one) => Math.round(one.top / 60)));
            // One page at a time: pages in a row, one to the screen. Two pages and book: a pair side by side, and (book) the cover alone above it.
            if (value === 'single') return lefts.size >= 2 && sideBySide(pages) && tops.size === 1;
            if (value === 'continuous') return lefts.size === 1 && pages.length >= 2;
            const firstRow = pages.filter((one) => Math.abs(one.top - Math.min(...pages.map((p) => p.top))) < 30).length;
            return sideBySide(pages) && tops.size >= 2 && firstRow === (value === 'two' ? 2 : 1);
          }, { message: `the pages stand as "${value}"` })
          .toBe(true);
      },
    })),
  },
  openZoom: {
    section: 'viewing',
    host: 'web',
    proven: 'app',
    // Narrow enough that fitting the width is under 150% (above it the app shows the whole page instead, on purpose).
    viewport: { width: 1150, height: 900 },
    values: [
      {
        name: 'fit-page',
        stored: 'fit-page',
        ...pick('Zoom when a document opens', 'fit-page'),
        effect: async (page) => {
          await openDoc(page, 'web', 0);
          await expect.poll(async () => (await view(page)).asked).toBe('fit-page');
        },
        sign: async (page) => (await embedZoom(page)).toFixed(2),
      },
      {
        name: 'actual',
        stored: 'actual',
        ...pick('Zoom when a document opens', 'actual'),
        effect: async (page) => {
          await openDoc(page, 'web', 0);
          await expect.poll(() => embedZoom(page)).toBe(1);
        },
        sign: async (page) => (await embedZoom(page)).toFixed(2),
      },
      {
        name: 'remember',
        stored: 'remember',
        ...pick('Zoom when a document opens', 'remember'),
        effect: async (page) => {
          await openDoc(page, 'web', 0);
          for (let presses = 0; presses < 3; presses += 1) await page.getByRole('toolbar').getByRole('button', { name: 'Zoom in', exact: true }).click();
          const left = await embedZoom(page);
          await expect.poll(() => page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('zood.zooms') ?? '{}') as object).length)).toBeGreaterThan(0);
          // The same file, opened again after the app was closed: as it was left. Another file: as it comes.
          await page.reload();
          await ready(page);
          await openDoc(page, 'web', 0);
          await expect.poll(() => embedZoom(page), 'the file opens at the zoom it was left at').toBeCloseTo(left, 1);
          await openDoc(page, 'web', 1);
          await expect.poll(async () => (await view(page)).asked, 'a file never read opens fitted').toMatch(/fit-(width|page)/);
        },
      },
      {
        name: 'fit-width',
        stored: 'fit-width',
        ...pick('Zoom when a document opens', 'fit-width'),
        effect: async (page) => {
          await openDoc(page, 'web', 0);
          await expect.poll(async () => (await view(page)).asked).toBe('fit-width');
        },
        sign: async (page) => (await embedZoom(page)).toFixed(2),
      },
    ],
  },
  openIn: {
    section: 'viewing',
    host: 'desktop',
    proven: 'stub',
    values: [
      {
        name: 'windows',
        stored: 'windows',
        ...choice('Open documents in', 'New windows'),
        effect: async (page) => {
          await openDoc(page, 'desktop', 0);
          await page.evaluate((path) => (window as unknown as { __arrive: (paths: string[]) => void }).__arrive([path]), pathOf(1));
          await expect.poll(async () => (await callsOf(page, 'open_document_window')).map((call) => call.args.path), 'the second file is handed to a window of its own').toEqual([pathOf(1)]);
          await expect(tabs(page)).toHaveCount(1);
        },
      },
      {
        name: 'tabs',
        stored: 'tabs',
        ...choice('Open documents in', 'Tabs'),
        effect: async (page) => {
          await openDoc(page, 'desktop', 0);
          await openDoc(page, 'desktop', 1);
          await expect(tabs(page)).toHaveCount(2);
          expect(await callsOf(page, 'open_document_window')).toEqual([]);
        },
      },
    ],
  },
  tabBar: {
    section: 'viewing',
    host: 'web',
    proven: 'app',
    values: [
      {
        name: 'several',
        stored: 'several',
        ...choice('Show the tab bar', 'With two or more'),
        effect: async (page) => {
          await openDoc(page, 'web', 0);
          await expect(page.locator('.tab-bar')).toHaveCount(0);
          await openDoc(page, 'web', 1);
          await expect(page.locator('.tab-bar')).toBeVisible();
          await expect(tabs(page)).toHaveCount(2);
        },
      },
      {
        name: 'always',
        stored: 'always',
        ...choice('Show the tab bar', 'Always'),
        effect: async (page) => {
          await openDoc(page, 'web', 0);
          await expect(page.locator('.tab-bar')).toBeVisible();
          await expect(tabs(page)).toHaveCount(1);
        },
      },
    ],
  },
  tabPosition: {
    section: 'viewing',
    host: 'web',
    proven: 'app',
    values: (
      [
        ['toolbar', 'Under the toolbar'],
        ['side', 'Down the side'],
        ['auto', 'Auto'],
        ['top', 'Above the toolbar'],
      ] as const
    ).map(([value, label]) => {
      const place = (page: Page) => page.locator('.prefs-page .tp-window').getByRole('radio', { name: label, exact: true });
      const boxes = async (page: Page) => ({ bar: (await page.locator('.tab-bar').boundingBox())!, toolbar: (await page.locator('.toolbar').boundingBox())! });
      return {
        name: value,
        stored: value,
        choose: (page: Page) => place(page).click(),
        shown: (page: Page) => expect(place(page)).toHaveAttribute('aria-checked', 'true'),
        effect: async (page: Page) => {
          await openDoc(page, 'web', 0);
          if (value === 'top' || value === 'auto') {
            await expect(page.locator('.shell')).toHaveAttribute('data-tabs', 'top');
            const { bar, toolbar } = await boxes(page);
            expect(bar.y + bar.height, 'the tabs are above the toolbar').toBeLessThanOrEqual(toolbar.y + 1);
          }
          if (value === 'toolbar') {
            await expect(page.locator('.shell')).toHaveAttribute('data-tabs', 'toolbar');
            const { bar, toolbar } = await boxes(page);
            expect(bar.y, 'the tabs are under the toolbar').toBeGreaterThanOrEqual(toolbar.y + toolbar.height - 1);
          }
          if (value === 'side') {
            await expect(page.locator('.shell')).toHaveAttribute('data-tabs', 'side');
            const { bar, toolbar } = await boxes(page);
            expect(bar.height, 'the tabs run down the side').toBeGreaterThan(bar.width);
            expect(bar.y, 'beside the document, under the toolbar').toBeGreaterThanOrEqual(toolbar.y + toolbar.height - 1);
          }
          if (value === 'auto') {
            // Along the top while they fit; down the side from seven, in a window with the room; back on top in a narrow one.
            for (let n = 1; n < DOCS.length; n += 1) await openDoc(page, 'web', n);
            await expect(tabs(page)).toHaveCount(DOCS.length);
            await expect(page.locator('.shell')).toHaveAttribute('data-tabs', 'side');
            const size = page.viewportSize()!;
            await page.setViewportSize({ width: 900, height: size.height });
            await expect(page.locator('.shell')).toHaveAttribute('data-tabs', 'top');
            await page.setViewportSize(size);
          }
        },
      };
    }),
  },
  pagePanel: {
    section: 'viewing',
    host: 'web',
    proven: 'app',
    values: [
      {
        name: 'off',
        stored: false,
        ...toggle('Show page thumbnails when a file opens', false),
        effect: async (page) => {
          await openDoc(page, 'web', 0);
          await expect.poll(async () => (await view(page)).pages.length).toBeGreaterThan(0);
          expect((await view(page)).thumbnails).toBe(0);
          // And it is one press away.
          await page.getByRole('toolbar').getByRole('button', { name: 'Pages panel', exact: true }).click();
          await expect.poll(async () => (await view(page)).thumbnails).toBeGreaterThan(0);
        },
      },
      {
        name: 'on',
        stored: true,
        ...toggle('Show page thumbnails when a file opens', true),
        effect: async (page) => {
          await openDoc(page, 'web', 0);
          await expect.poll(async () => (await view(page)).thumbnails).toBeGreaterThan(0);
        },
      },
    ],
  },
  toolsPanel: {
    section: 'viewing',
    host: 'web',
    proven: 'app',
    values: [
      {
        name: 'off',
        stored: false,
        ...toggle('Show the tools panel when a file opens', false),
        effect: async (page) => {
          await openDoc(page, 'web', 0);
          await expect(page.locator('.pane-end.inspector')).toHaveCount(0);
          // The way back is on screen: the toolbar's Tools panel button, inside the window.
          const button = page.getByRole('toolbar').getByRole('button', { name: 'Tools panel', exact: true });
          await expect(button).toBeInViewport();
          await button.click();
          await expect(page.locator('.pane-end.inspector')).toBeVisible();
        },
      },
      {
        name: 'on',
        stored: true,
        ...toggle('Show the tools panel when a file opens', true),
        effect: async (page) => {
          await openDoc(page, 'web', 0);
          await expect(page.locator('.pane-end.inspector')).toBeVisible();
        },
      },
    ],
  },
  readingDirection: {
    section: 'viewing',
    host: 'web',
    proven: 'app',
    seed: { pageLayout: 'two' },
    values: (
      [
        ['rtl', true],
        ['ltr', false],
        // This file does not say it reads right to left.
        ['document', false],
      ] as const
    ).map(([value, reversed]) => ({
      name: value,
      stored: value,
      ...pick('Page order in two-page view', value),
      effect: async (page: Page) => {
        await openDoc(page, 'web', 0);
        await expect.poll(async () => sideBySide((await view(page)).pages)).toBe(true);
        await expect.poll(async () => (await view(page)).spreadReversed, reversed ? 'page 1 is on the right' : 'page 1 is on the left').toBe(reversed);
      },
    })),
  },
  nightReading: {
    section: 'viewing',
    host: 'web',
    proven: 'app',
    values: [
      {
        name: 'on',
        stored: 'on',
        ...choice('Night reading', 'On'),
        effect: async (page) => {
          await openDoc(page, 'web', 0);
          await expect.poll(async () => (await view(page)).filter).toContain('invert');
        },
      },
      {
        name: 'dark',
        stored: 'dark',
        ...choice('Night reading', 'With dark mode'),
        effect: async (page) => {
          await openDoc(page, 'web', 0);
          await expect.poll(async () => (await view(page)).pages.length).toBeGreaterThan(0);
          expect((await view(page)).filter, 'in the light the pages are as they are').toBe('none');
          await page.emulateMedia({ colorScheme: 'dark' });
          await expect.poll(async () => (await view(page)).filter, 'in the dark they turn').toContain('invert');
          await page.emulateMedia({ colorScheme: 'light' });
          await expect.poll(async () => (await view(page)).filter).toBe('none');
        },
      },
      {
        name: 'off',
        stored: 'off',
        ...choice('Night reading', 'Off'),
        effect: async (page) => {
          await openDoc(page, 'web', 0);
          await expect.poll(async () => (await view(page)).pages.length).toBeGreaterThan(0);
          await page.emulateMedia({ colorScheme: 'dark' });
          expect((await view(page)).filter).toBe('none');
          await page.emulateMedia({ colorScheme: 'light' });
        },
      },
    ],
  },

  /* ------------------------------------------------------------ Home screen */
  greeting: {
    section: 'home',
    host: 'web',
    proven: 'app',
    values: [
      {
        name: 'off',
        stored: false,
        ...toggle('Greeting', false),
        effect: async (page) => {
          await expect(page.locator('.home-content')).toBeVisible();
          await expect(page.locator('.home-hero')).toHaveCount(0);
          await expect(page.locator('.home')).not.toContainText(/Good (morning|afternoon|evening)/);
        },
      },
      {
        name: 'on',
        stored: true,
        ...toggle('Greeting', true),
        effect: (page) => expect(page.locator('.home-hero')).toContainText(/Good (morning|afternoon|evening)/),
      },
    ],
  },
  userName: {
    section: 'home',
    host: 'web',
    proven: 'app',
    values: [
      { name: 'a name', stored: 'Sami Al-Harbi', ...typed('Your name', 'Sami Al-Harbi'), effect: (page) => expect(page.locator('.home-hero')).toContainText(/Good \w+, Sami/) },
      { name: 'an Arabic name', stored: 'محمد الزهراني', ...typed('Your name', 'محمد الزهراني'), effect: (page) => expect(page.locator('.home-hero')).toContainText('محمد') },
      {
        // Sixty letters are kept. A longer name once emptied the field at the sixty-first letter.
        name: 'a name longer than the field keeps',
        stored: 'Abdulrahman '.repeat(5),
        choose: async (page) => {
          const field = row(page, 'Your name').locator('input.prefs-text');
          await field.fill('');
          await field.pressSequentially('Abdulrahman '.repeat(7), { delay: 0 });
        },
        shown: (page) => expect(row(page, 'Your name').locator('input.prefs-text')).toHaveValue('Abdulrahman '.repeat(5)),
        effect: (page) => expect(page.locator('.home-hero')).toContainText(/Good \w+, Abdulrahman/),
      },
      { name: 'none', stored: '', ...typed('Your name', ''), effect: (page) => expect(page.locator('.home-hero')).toContainText(/Good (morning|afternoon|evening)(?!,)/) },
    ],
  },
  homeSections: {
    section: 'home',
    host: 'web',
    proven: 'app',
    seed: { hiddenHomeSections: [] },
    values: (
      [
        ['tools first', ['tools', 'recent', 'actions', 'starred', 'assistant']],
        ['recent first', ['recent', 'assistant', 'tools', 'actions', 'starred']],
        ['as it comes', ['actions', 'recent', 'starred', 'tools', 'assistant']],
      ] as const
    ).map(([name, order]) => ({
      name,
      stored: [...order, 'clouds'],
      ...laid(BOARD.home, { home: [...order] }),
      effect: async (page: Page) => {
        await expect.poll(() => homeOrder(page), 'Home shows its sections in the order laid out').toEqual(order.filter((one) => ['actions', 'recent', 'tools'].includes(one)));
      },
    })),
  },
  hiddenHomeSections: {
    section: 'home',
    host: 'web',
    proven: 'app',
    values: (
      [
        ['nothing hidden', []],
        ['quick actions hidden', ['actions']],
        ['recent hidden', ['recent']],
        ['the assistant hidden', ['assistant']],
        ['starred and tools hidden', ['starred', 'tools']],
        ['as it comes', ['tools']],
      ] as const
    ).map(([name, hidden]) => {
      const all = ['actions', 'recent', 'starred', 'tools', 'assistant'];
      return {
        name,
        stored: [...hidden],
        ...laid(BOARD.home, { home: all.filter((one) => !(hidden as readonly string[]).includes(one)), tray: [...hidden] }),
        effect: async (page: Page) => {
          await expect.poll(() => homeOrder(page)).toEqual(['actions', 'recent', 'tools'].filter((one) => !(hidden as readonly string[]).includes(one)));
          await expect(page.locator('.home-ai')).toHaveCount((hidden as readonly string[]).includes('assistant') ? 0 : 1);
        },
      };
    }),
  },
  recentLimit: {
    section: 'home',
    host: 'web',
    proven: 'app',
    storage: { 'warraq.recent': RECENT_60 },
    values: ([10, 50, 20] as const).map((limit) => ({
      name: String(limit),
      stored: limit,
      ...choice('How many to keep', String(limit)),
      effect: async (page: Page) => {
        // The whole list (Recents, in the sidebar) is no longer than was asked for, at once.
        await page.locator('.home-sidebar .home-nav-item', { hasText: 'Recents' }).click();
        await expect(page.locator('.home-content .recent-item')).toHaveCount(limit);
        // And a file opened now joins a list of that length.
        await openDoc(page, 'web', 0);
        const list = await page.evaluate(() => JSON.parse(localStorage.getItem('warraq.recent') ?? '[]') as string[]);
        expect(list.length).toBeLessThanOrEqual(Math.max(limit, 60));
        expect(list[0]).toContain('chrome-notonaskh');
      },
    })),
  },
  sidebarTools: {
    section: 'home',
    host: 'web',
    proven: 'app',
    values: [
      {
        name: 'grouped',
        stored: 'grouped',
        ...choice('Tools in the sidebar', 'Grouped'),
        effect: async (page) => {
          const rows = await page.locator('.home-sidebar .home-nav-tools > li').count();
          expect(rows, 'eight headings, not twenty tools').toBeLessThan(12);
          expect(rows).toBeGreaterThan(3);
        },
        sign: async (page) => String(await page.locator('.home-sidebar .home-nav-tools > li').count()),
      },
      {
        name: 'all',
        stored: 'all',
        ...choice('Tools in the sidebar', 'All tools'),
        effect: (page) => expect(page.locator('.home-sidebar .home-nav-tools > li')).toHaveCount(20),
        sign: async (page) => String(await page.locator('.home-sidebar .home-nav-tools > li').count()),
      },
    ],
  },

  /* ------------------------------------------------- Quick tools (desktop) */
  shellMenuTools: {
    section: 'quick',
    host: 'desktop',
    proven: 'stub',
    values: (
      [
        ['three tools', ['rotate', 'compress', 'word']],
        ['one tool', ['ocr']],
      ] as const
    ).map(([name, tools]) => ({
      name,
      stored: [...tools],
      ...laid(BOARD.menu, { menu: [...tools] }),
      effect: async (page: Page) => {
        // The host writes the right-click menu: it was asked for exactly these, in this order, when they were chosen.
        await openSettings(page, 'quick');
        await expect.poll(async () => (await rowsOf(page.locator(`.prefs-page ${BOARD.menu}`))).menu).toEqual([...tools]);
        await closeSettings(page);
      },
    })),
  },
  ringTools: {
    section: 'quick',
    host: 'desktop',
    proven: 'app',
    values: (
      [
        ['three tools', ['rotate', 'compress', 'ocr']],
        ['Convert and Sign', ['sign', 'convert']],
        ['one tool', ['protect']],
      ] as const
    ).map(([name, tools]) => ({
      name,
      stored: [...tools],
      ...laid(BOARD.ring, { ring: [...tools] }),
      effect: async (page: Page) => {
        await openSettings(page, 'quick');
        const words = await page.locator(`.prefs-page ${BOARD.ring} [data-board-zone="ring"] [data-board-item]`).evaluateAll((tiles) => tiles.map((tile) => (tile.textContent ?? '').trim()));
        await closeSettings(page);
        const round = await ringShows(page);
        // The real ring: the tools chosen, in order, then its own last place (All tools).
        expect(round.slice(0, tools.length), 'the ring shows the tools laid out, in order').toEqual(words);
        expect(round.length).toBe(tools.length + 1);
      },
    })),
  },
  dropBig: dropRowsProof('dropBig', [
    { name: 'formats up top', rows: { big: ['format:pdf', 'tile:print', 'format:jpg'], small: ['tile:web', 'format:png', 'format:docx'], pills: ['more:tools', 'more:ask'] } },
    { name: 'one big tile', rows: { big: ['more:tools'], small: ['format:pdf', 'format:jpg'], pills: ['more:ask', 'more:organize'] } },
    { name: 'as it comes', rows: FIRST_PANEL },
  ]),
  dropSmall: dropRowsProof('dropSmall', [
    { name: 'three formats, turned round', rows: { big: ['tile:web', 'tile:send'], small: ['format:docx', 'format:png', 'format:jpg'], pills: ['more:tools'] } },
    { name: 'tiles in the small row', rows: { big: ['format:pdf'], small: ['tile:print', 'more:ask', 'tile:web'], pills: ['more:tools'] } },
    { name: 'as it comes', rows: FIRST_PANEL },
  ]),
  dropPills: dropRowsProof('dropPills', [
    // To phone dragged back down beside the first three tiles: once moved up again at every read.
    { name: 'To phone back in the bottom row', rows: { big: ['tile:web', 'tile:send', 'tile:print'], small: ['format:pdf', 'format:jpg'], pills: ['more:ask', 'more:phone', 'more:tools'] } },
    { name: 'formats as pills', rows: { big: ['tile:web'], small: ['format:pdf'], pills: ['format:jpg', 'format:png', 'more:organize'] } },
    { name: 'as it comes', rows: FIRST_PANEL },
  ]),
  dropAuto: {
    section: 'quick',
    host: 'desktop',
    proven: 'app',
    // One big tile and room for more; PNG is by far the most used.
    seed: { dropBig: ['tile:web', 'tile:print'], dropSmall: ['format:jpg', 'format:png', 'format:pdf'], dropPills: ['more:tools'] },
    storage: { 'zood.dropUse': { 'format:png': 40, 'format:jpg': 2 } },
    values: [
      {
        name: 'off',
        stored: false,
        ...toggle('Auto', false),
        effect: async (page) => {
          const shown = await panelShows(page);
          expect(shown.big, 'the big row is exactly as laid out').toEqual(['tile:web', 'tile:print']);
          expect(shown.small.slice(0, 2)).toEqual(['format:jpg', 'format:png']);
        },
      },
      {
        name: 'on',
        stored: true,
        ...toggle('Auto', true),
        effect: async (page) => {
          const shown = await panelShows(page);
          const all = [...shown.big, ...shown.small, ...shown.pills];
          expect(new Set(all).size, 'each target once').toBe(all.length);
          expect(shown.big.indexOf('format:png'), 'the most used is first among the big tiles').toBe(0);
        },
      },
    ],
  },
  ringShortcut: {
    section: 'quick',
    host: 'desktop',
    proven: 'stub',
    values: [
      {
        name: 'Ctrl+Alt+Shift+F9',
        stored: 'Mod+Alt+Shift+F9',
        ...keys('Keyboard shortcut', 'Control+Alt+Shift+F9', 'Ctrl+Alt+Shift+F9'),
        effect: async (page) => {
          const host = await page.evaluate(() => (JSON.parse(localStorage.getItem('e2e.host') ?? '{}') as { ring?: { shortcut?: string } }).ring?.shortcut);
          expect(host, 'the host was asked to listen for the new keys').toBe('CommandOrControl+Alt+Shift+F9');
        },
      },
      {
        name: 'back to Ctrl+Alt+Z',
        stored: 'Mod+Alt+Z',
        choose: (page) => row(page, 'Keyboard shortcut').locator('.prefs-link').click(),
        shown: (page) => expect(row(page, 'Keyboard shortcut').locator('kbd')).toHaveText('Ctrl+Alt+Z'),
        effect: async (page) => {
          const host = await page.evaluate(() => (JSON.parse(localStorage.getItem('e2e.host') ?? '{}') as { ring?: { shortcut?: string } }).ring?.shortcut);
          expect(host).toBe('CommandOrControl+Alt+Z');
        },
      },
    ],
  },
  ringSize: {
    section: 'quick',
    host: 'desktop',
    proven: 'stub',
    values: (
      [
        ['small', 'Small', 0.85],
        ['large', 'Large', 1.2],
        ['medium', 'Medium', 1],
      ] as const
    ).map(([value, label, scale]) => ({
      name: value,
      stored: value,
      ...choice('Ring size', label),
      effect: async (page: Page) => {
        const host = await page.evaluate(() => (JSON.parse(localStorage.getItem('e2e.host') ?? '{}') as { ring?: { scale?: number } }).ring?.scale);
        expect(host, 'the host was asked to draw the ring at this size').toBe(scale);
      },
    })),
  },
  output: {
    section: 'quick',
    host: 'desktop',
    proven: 'stub',
    values: [
      {
        name: 'folder',
        stored: 'folder',
        choose: async (page) => {
          await page.evaluate(() => ((window as unknown as { __pick: string }).__pick = 'C:\\Users\\Sami\\Results'));
          await row(page, 'Save results').locator('select').selectOption('folder');
        },
        shown: async (page) => {
          await expect(row(page, 'Save results').locator('select')).toHaveValue('folder');
          await expect(page.locator('.prefs-page .prefs-row', { hasText: 'C:\\Users\\Sami\\Results' })).toBeVisible();
        },
        effect: async (page) => expect((await kept(page)).outputFolder).toBe('C:\\Users\\Sami\\Results'),
      },
      { name: 'ask', stored: 'ask', ...pick('Save results', 'ask'), effect: async () => undefined },
      { name: 'beside', stored: 'beside', ...pick('Save results', 'beside'), effect: async () => undefined },
    ],
  },
  outputFolder: {
    section: 'quick',
    host: 'desktop',
    proven: 'stub',
    seed: { output: 'folder', outputFolder: 'C:\\Users\\Sami\\First' },
    values: ['C:\\Users\\Sami\\مستندات جاهزة', 'D:\\Out'].map((folder) => ({
      name: folder,
      stored: folder,
      choose: async (page: Page) => {
        await page.evaluate((chosen) => ((window as unknown as { __pick: string }).__pick = chosen), folder);
        await page.locator('.prefs-page .prefs-row', { has: page.locator('.prefs-row-label').getByText('Folder', { exact: true }) }).getByRole('button').click();
      },
      shown: (page: Page) => expect(page.locator('.prefs-page .prefs-row-hint bdi', { hasText: folder })).toBeVisible(),
      effect: async () => undefined,
    })),
  },
  outputPattern: {
    section: 'quick',
    host: 'desktop',
    proven: 'stub',
    values: [
      {
        name: 'a pattern of the person’s own',
        stored: '{tool} - {name}',
        ...typed('File names', '{tool} - {name}'),
        effect: async (page) => {
          await openSettings(page, 'quick');
          await expect(row(page, 'File names').locator('.prefs-row-hint')).toContainText('Compress - ');
          await closeSettings(page);
        },
      },
      {
        // Typed a letter at a time, the name's place is missing on the way: what is typed stays, and the kept pattern does not change until it is usable.
        name: 'typed a letter at a time',
        stored: 'done {name}',
        choose: async (page) => {
          const field = row(page, 'File names').locator('input.prefs-text');
          await field.fill('');
          await field.pressSequentially('done {nam', { delay: 0 });
          await expect(field).toHaveValue('done {nam');
          await expect(field).toHaveAttribute('aria-invalid', 'true');
          expect((await kept(page)).outputPattern, 'not kept while it has no place for the name').toBe('{tool} - {name}');
          await field.pressSequentially('e}', { delay: 0 });
          await expect(field).not.toHaveAttribute('aria-invalid', 'true');
        },
        shown: (page) => expect(row(page, 'File names').locator('input.prefs-text')).toHaveValue('done {name}'),
        effect: async () => undefined,
      },
      { name: 'as it comes', stored: '{name} ({tool})', ...typed('File names', '{name} ({tool})'), effect: async () => undefined },
    ],
  },

  /* --------------------------------------------------------------------- AI */
  aiScope: {
    section: 'ai',
    host: 'web',
    proven: 'app',
    values: (
      [
        ['open', 'Open documents'],
        ['library', 'My Library'],
        ['document', 'This document'],
      ] as const
    ).map(([value, label]) => ({
      name: value,
      stored: value,
      ...choice('What the AI reads', label),
      effect: async (page: Page) => {
        await openDoc(page, 'web', 0);
        const pane = page.locator('.pane-end.inspector');
        await pane.locator('.tool-card', { hasText: /^AI/ }).first().click();
        await expect(pane.locator('.ai-scope').getByRole('radio', { name: label, exact: true })).toHaveAttribute('aria-checked', 'true');
      },
    })),
  },
  keepChats: {
    section: 'ai',
    host: 'web',
    proven: 'stub',
    values: [
      { name: 'on', stored: true, ...toggle('Keep chat history', true), effect: async () => undefined },
      { name: 'off', stored: false, ...toggle('Keep chat history', false), effect: async () => undefined },
    ],
  },
  answerLanguage: {
    section: 'ai',
    host: 'web',
    proven: 'stub',
    values: [
      { name: 'ar', stored: 'ar', ...choice('Answer in', 'العربية'), effect: async () => undefined },
      { name: 'en', stored: 'en', ...choice('Answer in', 'English'), effect: async () => undefined },
      { name: 'question', stored: 'question', ...choice('Answer in', "The question's language"), effect: async () => undefined },
    ],
  },
  aiPrompts: {
    section: 'ai',
    host: 'web',
    proven: 'app',
    values: (
      [
        ['quiz first', ['quiz', 'email', 'summarize', 'keyPoints', 'explain', 'translate']],
        ['as it comes', ['summarize', 'keyPoints', 'explain', 'translate', 'email', 'quiz']],
      ] as const
    ).map(([name, order]) => ({
      name,
      stored: [...order],
      ...laid(BOARD.chat, { chips: [...order] }),
      effect: async (page: Page) => expect.poll(() => chips(page), 'Home’s assistant offers the prompts in this order').toEqual(order.map((id) => CHIP[id])),
    })),
  },
  hiddenAiPrompts: {
    section: 'ai',
    host: 'web',
    proven: 'app',
    values: (
      [
        ['two hidden', ['email', 'quiz']],
        ['all but one hidden', ['keyPoints', 'explain', 'translate', 'email', 'quiz']],
        ['none hidden', []],
      ] as const
    ).map(([name, hidden]) => {
      const all = ['summarize', 'keyPoints', 'explain', 'translate', 'email', 'quiz'];
      const shown = all.filter((id) => !(hidden as readonly string[]).includes(id));
      return {
        name,
        stored: [...hidden],
        ...laid(BOARD.chat, { chips: shown, tray: [...hidden] }),
        effect: async (page: Page) => expect.poll(() => chips(page)).toEqual(shown.map((id) => CHIP[id])),
      };
    }),
  },

  /* ---------------------------------------------------- History and privacy */
  keepRecent: {
    section: 'history',
    host: 'web',
    proven: 'app',
    values: [
      {
        name: 'off',
        stored: false,
        ...toggle('Keep a list of recent files', false),
        effect: async (page) => {
          const before = await page.evaluate(() => localStorage.getItem('warraq.recent'));
          await openDoc(page, 'web', 2);
          await page.reload();
          await ready(page);
          expect(await page.evaluate(() => localStorage.getItem('warraq.recent')), 'nothing is remembered about the file opened').toBe(before);
          await expect(page.locator('.home')).not.toContainText('coretext-sfarabic-mixed-invoice');
        },
      },
      {
        name: 'on',
        stored: true,
        ...toggle('Keep a list of recent files', true),
        effect: async (page) => {
          await openDoc(page, 'web', 3);
          await page.reload();
          await ready(page);
          await expect(page.locator('.home .recent-item').first()).toHaveAttribute('title', /chrome-amiri-tashkeel-ligatures/);
        },
      },
    ],
  },
  undoSteps: {
    section: 'history',
    host: 'web',
    // The length of the undo list itself is proven in packages/ui/src/settings/behaviour.test.ts.
    proven: 'stub',
    values: ([50, 200, 100] as const).map((steps) => ({ name: String(steps), stored: steps, ...choice('Undo steps', String(steps)), effect: async () => undefined })),
  },
  versions: {
    section: 'history',
    host: 'web',
    proven: 'app',
    values: (
      [
        [0, 'Off', 3, 0],
        [20, 'Last 20', 22, 20],
        [5, 'Last 5', 7, 20],
      ] as const
    ).map(([limit, label, saves, most]) => ({
      name: String(limit),
      stored: limit,
      ...choice('Earlier versions', label),
      effect: async (page: Page) => {
        // Copies kept so far are not thrown away by the choice; each save from now keeps one, up to the number chosen.
        const before = await copiesIn(page, 'zood-versions');
        await openDoc(page, 'web', 0);
        for (let n = 0; n < saves; n += 1) {
          await save(page);
          // Each copy is keyed by the moment it was kept.
          await page.waitForTimeout(15);
        }
        if (limit === 0) {
          await page.waitForTimeout(500);
          expect(await copiesIn(page, 'zood-versions'), 'Off: a save keeps no copy').toBe(before);
          await page.locator('.menubar .menu-button', { hasText: 'File' }).click();
          await page.getByRole('menuitem', { name: /Versions/ }).click();
          await expect(page.locator('dialog.versions-dialog')).toContainText(/off/i);
          await page.keyboard.press('Escape');
        } else {
          await expect.poll(() => copiesIn(page, 'zood-versions'), `no more than ${limit} copies of a file are kept`).toBe(Math.min(limit, most));
        }
      },
    })),
  },
  autosave: {
    section: 'history',
    host: 'web',
    proven: 'app',
    clock: true,
    values: [
      {
        name: 'off',
        stored: false,
        ...toggle('Autosave and recovery', false),
        effect: async (page) => {
          await openDoc(page, 'web', 0);
          await edit(page);
          await page.clock.fastForward(11 * 60_000);
          await page.waitForTimeout(700);
          expect(await copiesIn(page, 'zood-recovery'), 'no copy of unsaved work is kept').toBe(0);
          await page.reload();
          await ready(page);
          await expect(page.locator('.banner-recovery')).toHaveCount(0);
        },
      },
      {
        name: 'on',
        stored: true,
        ...toggle('Autosave and recovery', true),
        effect: async (page) => {
          await openDoc(page, 'web', 0);
          await edit(page);
          await page.clock.fastForward(65_000);
          await expect.poll(() => copiesIn(page, 'zood-recovery')).toBe(1);
          await page.reload();
          await ready(page);
          await expect(page.locator('.banner-recovery')).toBeVisible();
          // Left as found for the next value.
          await page.locator('.banner-recovery').getByRole('button', { name: 'Discard', exact: true }).first().click();
          await expect(page.locator('.banner-recovery')).toHaveCount(0);
        },
      },
    ],
  },
  autosaveMinutes: {
    section: 'history',
    host: 'web',
    proven: 'app',
    clock: true,
    values: (
      [
        [5, '5 min'],
        [1, '1 min'],
      ] as const
    ).map(([minutes, label]) => ({
      name: String(minutes),
      stored: minutes,
      ...choice('Every', label),
      effect: async (page: Page) => {
        await openDoc(page, 'web', 0);
        await edit(page);
        if (minutes === 5) {
          await page.clock.fastForward(4 * 60_000 + 30_000);
          await page.waitForTimeout(700);
          expect(await copiesIn(page, 'zood-recovery'), 'nothing before the five minutes are up').toBe(0);
          await page.clock.fastForward(40_000);
        } else {
          await page.clock.fastForward(65_000);
        }
        await expect.poll(() => copiesIn(page, 'zood-recovery')).toBe(1);
        await page.reload();
        await ready(page);
        await page.locator('.banner-recovery').getByRole('button', { name: 'Discard', exact: true }).first().click();
        await expect.poll(() => copiesIn(page, 'zood-recovery')).toBe(0);
      },
    })),
  },
  shortcuts: {
    section: 'shortcuts',
    host: 'web',
    proven: 'app',
    values: [
      {
        name: 'Go to page on new keys',
        stored: { goto: 'Mod+Alt+G' },
        ...keys('Go to page…', 'Control+Alt+g', 'Ctrl+Alt+G'),
        effect: async (page) => {
          await openDoc(page, 'web', 0);
          await page.keyboard.press('Control+Alt+g');
          await expect(page.getByRole('dialog', { name: /Go to page/ }), 'the new keys run the command').toBeVisible();
          await page.keyboard.press('Escape');
          await expect(page.getByRole('dialog', { name: /Go to page/ })).toHaveCount(0);
          // Its old keys no longer do.
          await page.keyboard.press('Control+Shift+n');
          await page.waitForTimeout(300);
          await expect(page.getByRole('dialog', { name: /Go to page/ })).toHaveCount(0);
        },
      },
      {
        name: 'Settings on new keys too',
        stored: { goto: 'Mod+Alt+G', settings: 'Mod+Alt+S' },
        ...keys('Settings…', 'Control+Alt+s', 'Ctrl+Alt+S'),
        effect: async (page) => {
          await page.keyboard.press('Control+Alt+s');
          await expect(page.locator('dialog.prefs-dialog'), 'Settings opens on its new keys').toHaveJSProperty('open', true);
          await page.keyboard.press('Escape');
          // And is still in the menu, for a person who forgets the keys.
          await page.locator('.menubar .menu-button').first().click();
          await expect(page.getByRole('menuitem', { name: /Settings/ })).toBeVisible();
          await page.keyboard.press('Escape');
        },
      },
      {
        name: 'all back as they came',
        stored: {},
        choose: (page) => row(page, 'Put every shortcut back').getByRole('button').click(),
        shown: (page) => expect(page.locator('.prefs-page .prefs-link')).toHaveCount(0),
        effect: async (page) => {
          await openDoc(page, 'web', 0);
          await page.keyboard.press('Control+Shift+n');
          await expect(page.getByRole('dialog', { name: /Go to page/ })).toBeVisible();
          await page.keyboard.press('Escape');
        },
      },
    ],
  },
  checkUpdates: {
    section: 'general',
    host: 'desktop',
    proven: 'stub',
    clock: true,
    values: [
      {
        name: 'off',
        stored: false,
        ...toggle('Check for updates automatically', false),
        effect: async (page) => {
          await page.clock.fastForward(20_000);
          await page.waitForTimeout(300);
          expect(await callsOf(page, 'update_check'), 'the app does not ask for a newer version at launch').toEqual([]);
        },
      },
      {
        name: 'on',
        stored: true,
        ...toggle('Check for updates automatically', true),
        effect: async (page) => {
          await page.clock.fastForward(20_000);
          await expect.poll(async () => (await callsOf(page, 'update_check')).length, 'the app asks once, a little after launch').toBe(1);
        },
      },
    ],
  },
};

/* ---------------------------------------------------------------------------- */

test('every setting has its proof (a new setting in settings.ts needs an entry in this table)', async ({ page, stayLocal: _ }) => {
  expect(Object.keys(PROOFS).sort()).toEqual(Object.keys(DEFAULT_SETTINGS).sort());
  for (const [key, proof] of Object.entries(PROOFS)) expect(proof.values.length, `${key} has more than one value proven`).toBeGreaterThan(1);
  // And the app that was built keeps exactly these settings: the table is of this build, not of another.
  await boot(page, { host: 'web' });
  await openSettings(page, 'appearance');
  await toggle('Reduce motion', true).choose(page);
  await expect.poll(async () => Object.keys(await kept(page)).sort()).toEqual(Object.keys(DEFAULT_SETTINGS).sort());
  expect({ ...(await kept(page)), reduceMotion: 'system' }, 'untouched, every setting is as it comes').toEqual(DEFAULT_SETTINGS);
});

for (const key of Object.keys(PROOFS) as Key[]) {
  const proof = PROOFS[key];
  test(`${key}: each value does what it says, is kept, and leaves the app usable (${proof.host}${proof.proven === 'stub' ? ', as far as the stand-in host' : ''})`, async ({ page, context, stayLocal: _ }) => {
    test.setTimeout(PROOF_TIMEOUT);
    const start: Boot = { host: proof.host, seed: proof.seed, storage: proof.storage, session: proof.session };
    if (proof.viewport) await page.setViewportSize(proof.viewport);
    if (proof.clock) await page.clock.install();
    const errors = watch(page);
    await boot(page, start);
    // A second window of the same app, on the same page of Settings, left alone.
    const second = await context.newPage();
    const secondErrors = watch(second);
    await boot(second, start);
    await openSettings(second, proof.section);
    const signs = new Map<string, string>();

    for (const value of proof.values) {
      await test.step(`${key} = ${value.name}`, async () => {
        const where = `${key} = ${value.name}`;
        await openSettings(page, proof.section);
        await value.choose(page);
        await expect.poll(async () => (await kept(page))[key], `${where}: kept`).toEqual(value.stored);
        await value.shown(page);
        // (b) the second window shows it without being told.
        await value.shown(second);
        await closeSettings(page);

        // (b) the app closed and opened again.
        await page.reload();
        await ready(page);
        expect((await kept(page))[key], `${where}: still kept after a restart`).toEqual(value.stored);
        // (a) what the setting says, in the app.
        await value.effect(page);
        if (value.sign) signs.set(value.name, await value.sign(page));
        // (c) usable, and nothing reported.
        await usable(page, proof.host);
        await openSettings(page, proof.section);
        await value.shown(page);
        await closeSettings(page);
        expect(errors, `${where}: errors in the window`).toEqual([]);
        expect(secondErrors, `${where}: errors in the second window`).toEqual([]);
      });
    }
    if (signs.size > 1) expect(new Set(signs.values()).size, `each value of ${key} looks different: ${JSON.stringify([...signs])}`).toBe(signs.size);
  });
}

/* ------------------------------------- the settings kept beside the others */

const LOOKS = ['concept', 'glass', 'zood', 'workbench', 'mono', 'lantern', 'garden', 'silver', 'amethyst', 'walnut', 'latte', 'terra', 'atlas'] as const;
const PREMIUM = LOOKS.slice(5);

/** Luminance contrast between a text colour and the ground behind it, as WCAG counts it. */
const contrastOf = (page: Page, selector: string) =>
  page.evaluate((sel) => {
    const element = document.querySelector<HTMLElement>(sel);
    if (!element) return -1;
    const parse = (colour: string) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const context = canvas.getContext('2d', { willReadFrequently: true })!;
      context.fillStyle = colour;
      context.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
      return { r: r!, g: g!, b: b!, a: a! / 255 };
    };
    const light = ({ r, g, b }: { r: number; g: number; b: number }) => {
      const part = (v: number) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
      return 0.2126 * part(r) + 0.7152 * part(g) + 0.0722 * part(b);
    };
    // The ground: the nearest thing behind the words that is not see-through, over the window's own.
    let ground = { r: 255, g: 255, b: 255 };
    const layers: { r: number; g: number; b: number; a: number }[] = [];
    for (let up: HTMLElement | null = element; up; up = up.parentElement) {
      const colour = parse(getComputedStyle(up).backgroundColor);
      if (colour.a > 0) layers.push(colour);
      if (colour.a >= 0.99) break;
    }
    for (const layer of layers.reverse()) ground = { r: layer.r * layer.a + ground.r * (1 - layer.a), g: layer.g * layer.a + ground.g * (1 - layer.a), b: layer.b * layer.a + ground.b * (1 - layer.a) };
    const text = parse(getComputedStyle(element).color);
    const [hi, lo] = [light(text), light(ground)].sort((a, b) => b - a) as [number, number];
    return (hi + 0.05) / (lo + 0.05);
  }, selector);

test('language: Arabic and English each turn the whole window, are kept, and reach a second window', async ({ page, context, stayLocal: _ }) => {
  const errors = watch(page);
  await boot(page, { host: 'web' });
  const second = await context.newPage();
  await boot(second, { host: 'web' });
  for (const [lang, dir, label, word] of [
    ['ar', 'rtl', 'العربية', 'الإعدادات'],
    ['en', 'ltr', 'English', 'Settings'],
  ] as const) {
    await openSettings(page, 'general');
    await page.locator('.prefs-page .prefs-row').first().getByRole('radio', { name: label, exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('lang', lang);
    await expect(page.locator('html')).toHaveAttribute('dir', dir);
    await expect(page.locator('dialog.prefs-dialog')).toContainText(word);
    // The sidebar is on the side the language reads from.
    await closeSettings(page);
    const side = (await page.locator('.home-sidebar').boundingBox())!;
    expect(side.x < 200, `${lang}: the sidebar starts the line`).toBe(lang === 'en');
    await page.reload();
    await ready(page);
    await expect(page.locator('html')).toHaveAttribute('lang', lang);
    await expect(page.locator('html')).toHaveAttribute('dir', dir);
    await second.reload();
    await ready(second);
    await expect(second.locator('html'), 'the second window starts in the language chosen').toHaveAttribute('lang', lang);
    await usable(page, 'web');
    expect(errors, lang).toEqual([]);
    await page.reload();
    await ready(page);
  }
});

test('appearance: System, Light and Dark each colour the window, and are kept', async ({ page, stayLocal: _ }) => {
  const errors = watch(page);
  await boot(page, { host: 'web' });
  const grounds = new Map<string, string>();
  for (const [theme, label] of [
    ['dark', 'Dark'],
    ['light', 'Light'],
    ['system', 'System'],
  ] as const) {
    await openSettings(page, 'appearance');
    await row(page, 'Appearance').getByRole('radio', { name: label, exact: true }).click();
    await closeSettings(page);
    await page.reload();
    await ready(page);
    expect(await onHtml(page, 'theme'), theme).toBe(theme === 'system' ? null : theme);
    grounds.set(theme, await styleOf(page, 'html', '--window-background'));
    if (theme === 'system') {
      // System follows the computer.
      await page.emulateMedia({ colorScheme: 'dark' });
      await expect.poll(() => styleOf(page, 'html', '--window-background')).toBe(grounds.get('dark'));
      await page.emulateMedia({ colorScheme: 'light' });
      await expect.poll(() => styleOf(page, 'html', '--window-background')).toBe(grounds.get('light'));
    }
    expect(await contrastOf(page, '.home-nav-item'), `${theme}: the sidebar's words can be read`).toBeGreaterThan(3);
    await usable(page, 'web');
    expect(errors, theme).toEqual([]);
    await page.reload();
    await ready(page);
  }
  expect(grounds.get('dark')).not.toBe(grounds.get('light'));
});

test('look: each of the thirteen is put on, looks like no other, is kept, and can be read in light and in dark', async ({ page, context, stayLocal: _ }) => {
  test.setTimeout(420_000);
  const errors = watch(page);
  await boot(page, { host: 'web' });
  const second = await context.newPage();
  await boot(second, { host: 'web' });
  await openSettings(second, 'appearance');
  const seen = new Map<string, string>();
  for (const look of [...LOOKS.filter((one) => one !== 'zood'), 'zood'] as const) {
    await openSettings(page, 'appearance');
    const card = (on: Page) => on.locator('.prefs-page .look-card').nth(LOOKS.indexOf(look));
    await card(page).click();
    await expect(card(page)).toHaveAttribute('aria-checked', 'true');
    await closeSettings(page);
    await page.reload();
    await ready(page);
    // Liquid Glass is the look with no name on <html>.
    expect(await onHtml(page, 'look'), look).toBe(look === 'glass' ? null : look);
    await openSettings(page, 'appearance');
    await expect(card(page), `${look}: kept`).toHaveAttribute('aria-checked', 'true');
    await closeSettings(page);
    const sign = [await styleOf(page, 'html', '--window-background'), await styleOf(page, 'html', '--accent'), await styleOf(page, 'html', '--label'), await styleOf(page, '.home-sidebar', 'background-color'), await styleOf(page, 'body', 'font-family'), await styleOf(page, '.home-add', 'border-radius')].join(' | ');
    for (const [other, its] of seen) expect(sign, `${look} does not look like ${other}`).not.toBe(its);
    seen.set(look, sign);
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      for (const selector of ['.home-nav-item', '.home-hero h1, .home-hero', '.home-cards button, .home-cards a']) {
        expect(await contrastOf(page, selector), `${look}, ${scheme}: ${selector} can be read`).toBeGreaterThan(3);
      }
    }
    await page.emulateMedia({ colorScheme: 'light' });
    expect(errors, look).toEqual([]);
  }
  // The second window follows without a restart.
  await expect(second.locator('.prefs-page .look-card').nth(LOOKS.indexOf('zood'))).toHaveAttribute('aria-checked', 'true');
  await usable(page, 'web');
  expect(errors).toEqual([]);
});

/* ------------------------------------------------------- combination hazards */

/** What is wrong with the window as it stands, in words; empty when a person can use it. */
async function hazards(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const found: string[] = [];
    const wide = window.innerWidth;
    const high = window.innerHeight;
    if (document.documentElement.scrollWidth > wide + 1) found.push(`the window scrolls sideways (${document.documentElement.scrollWidth} in ${wide})`);
    const inside = (element: Element) => {
      const box = element.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && box.left >= -1 && box.right <= wide + 1 && box.top >= -1 && box.bottom <= high + 1;
    };
    const seen = (element: Element) => {
      const style = getComputedStyle(element);
      return style.display !== 'none' && style.visibility !== 'hidden' && (element as HTMLElement).offsetParent !== null;
    };
    for (const selector of ['.menubar', '.toolbar', '.tab-bar']) {
      const element = document.querySelector(selector);
      if (!element || !seen(element)) continue;
      const box = element.getBoundingClientRect();
      if (box.left < -1 || box.right > wide + 1 || box.top < -1) found.push(`${selector} runs out of the window`);
    }
    // Every control the bars show is inside the window, or inside a bar that scrolls to it.
    for (const control of document.querySelectorAll('.menubar button, .toolbar button, .tab-bar button')) {
      if (!seen(control) || inside(control)) continue;
      let scrolls = false;
      for (let up = control.parentElement; up && !up.matches('.shell'); up = up.parentElement) {
        const style = getComputedStyle(up);
        if (/(auto|scroll|hidden|clip)/.test(`${style.overflowX}${style.overflowY}`)) scrolls = true;
      }
      if (!scrolls) found.push(`a control outside the window: ${control.getAttribute('aria-label') ?? control.textContent?.slice(0, 20)}`);
    }
    // The document has room to be read.
    const viewer = document.querySelector('.embed-viewer, embedpdf-container');
    if (viewer) {
      const box = viewer.getBoundingClientRect();
      if (box.width < 200 || box.height < 150) found.push(`the document is left ${Math.round(box.width)} by ${Math.round(box.height)}`);
    }
    return found;
  });
}

/** Settings and the tools can still be reached with what is on screen. */
async function waysBack(page: Page, where: string) {
  // Settings: by its keys, and by the menu.
  await page.keyboard.press('Control+,');
  const dialog = page.locator('dialog.prefs-dialog');
  await expect(dialog, `${where}: Settings opens`).toHaveJSProperty('open', true);
  const box = (await dialog.boundingBox())!;
  const size = page.viewportSize()!;
  expect(box.x >= -1 && box.y >= -1 && box.x + box.width <= size.width + 1 && box.y + box.height <= size.height + 1, `${where}: Settings is whole inside the window`).toBe(true);
  await expect(page.locator('.prefs-nav-item').first(), `${where}: its pages can be chosen`).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveJSProperty('open', false);
}

for (const tabPosition of ['top', 'toolbar', 'side', 'auto'] as const) {
  for (const menuBar of ['menus', 'all', 'custom'] as const) {
    test(`Arabic, tabs ${tabPosition}, menu ${menuBar}, in the smallest window: nothing is out of reach`, async ({ page, stayLocal: _ }) => {
      const errors = watch(page);
      await page.setViewportSize({ width: 720, height: 520 });
      await boot(page, { host: 'web', lang: 'ar', seed: { tabPosition, menuBar, iconSize: 'large' } });
      const where = `ar, ${tabPosition}, ${menuBar}, 720x520`;
      expect(await hazards(page), `${where}: Home`).toEqual([]);
      await waysBack(page, `${where}: Home`);
      for (const n of [0, 1, 2]) await openDoc(page, 'web', n);
      await expect(tabs(page)).toHaveCount(3);
      await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
      expect(await hazards(page), `${where}: three documents`).toEqual([]);
      await waysBack(page, `${where}: three documents`);
      // The tabs can be used: the first one comes to the front.
      await tabs(page).first().click();
      await expect(tabs(page).first()).toHaveAttribute('aria-selected', 'true');
      // A narrow window raises the tools as a sheet: it opens, and a tool opens in it.
      await usable(page, 'web');
      expect(await hazards(page), `${where}: a tool open`).toEqual([]);
      await waysBack(page, `${where}: a tool open`);
      expect(errors, where).toEqual([]);
    });
  }
}

test('large icons with tabs down the side, in both languages and three window sizes: the document keeps its room', async ({ page, stayLocal: _ }) => {
  const errors = watch(page);
  await boot(page, { host: 'web', seed: { tabPosition: 'side', iconSize: 'large', menuBar: 'all' } });
  for (const lang of ['ar', 'en'] as const) {
    await page.evaluate((chosen) => localStorage.setItem('warraq.preferences', JSON.stringify({ lang: chosen })), lang);
    for (const size of [{ width: 720, height: 520 }, { width: 1000, height: 640 }, { width: 1400, height: 1000 }]) {
      await page.setViewportSize(size);
      await page.reload();
      await ready(page);
      for (const n of [0, 1, 2, 3]) await openDoc(page, 'web', n);
      const where = `${lang}, ${size.width}x${size.height}`;
      await expect(page.locator('.shell'), where).toHaveAttribute('data-tabs', 'side');
      expect(await hazards(page), where).toEqual([]);
      await waysBack(page, where);
      await usable(page, 'web');
      expect(await hazards(page), `${where}: a tool open`).toEqual([]);
    }
  }
  expect(errors).toEqual([]);
});

for (const look of PREMIUM) {
  test(`dark with ${look}: the window, the document view and Settings can be read and used`, async ({ page, stayLocal: _ }) => {
    const errors = watch(page);
    await boot(page, { host: 'web', theme: 'dark', look, seed: { accent: 'orange', nightReading: 'dark' } });
    expect(await onHtml(page, 'look')).toBe(look);
    expect(await onHtml(page, 'theme')).toBe('dark');
    for (const selector of ['.home-nav-item', '.home-hero', '.home-cards button, .home-cards a']) expect(await contrastOf(page, selector), `${look}, dark: ${selector}`).toBeGreaterThan(3);
    await openDoc(page, 'web', 0);
    for (const selector of ['.toolbar-title', '.tab.is-live .tab-name', '.pane-end .tool-card']) expect(await contrastOf(page, selector), `${look}, dark: ${selector}`).toBeGreaterThan(3);
    await expect.poll(async () => (await view(page)).filter, 'night reading follows the dark').toContain('invert');
    await openSettings(page, 'appearance');
    for (const selector of ['.prefs-nav-item', '.prefs-row-label', '.prefs-row-hint', '.segmented-item[aria-checked="true"]', '.segmented-item[aria-checked="false"]']) {
      expect(await contrastOf(page, `dialog.prefs-dialog ${selector}`), `${look}, dark, Settings: ${selector}`).toBeGreaterThan(3);
    }
    await closeSettings(page);
    expect(await hazards(page), look).toEqual([]);
    await usable(page, 'web');
    expect(errors, look).toEqual([]);
  });
}

/* ---------------------------------------------------------------------- reset */

/** A person's own choice for every setting, and things of theirs that are not settings. */
const MINE: Record<string, unknown> = {
  startWith: 'home', icons: 'plain', iconSize: 'large', accent: 'green', reduceTransparency: 'on', reduceMotion: 'on', pageLayout: 'book', openZoom: 'actual', openIn: 'windows',
  tabBar: 'several', tabPosition: 'side', pagePanel: false, menuBar: 'custom', menuBarItems: ['open', 'find'], toolsPanel: false, readingDirection: 'rtl', nightReading: 'dark', greeting: false,
  userName: 'سامي', homeSections: ['recent', 'actions', 'starred', 'tools', 'assistant', 'clouds'], hiddenHomeSections: ['starred'], recentLimit: 50, sidebarTools: 'grouped',
  shellMenuTools: ['compress', 'rotate'], ringTools: ['rotate', 'compress'], dropBig: ['tile:print', 'format:pdf'], dropSmall: ['format:jpg', 'tile:web'], dropPills: ['more:phone', 'more:ask'],
  dropAuto: false, ringShortcut: 'Mod+Alt+R', ringSize: 'large', output: 'folder', outputFolder: 'C:\\Users\\Sami\\Out', outputPattern: '{name} - {tool}', aiScope: 'library', keepChats: true,
  answerLanguage: 'ar', aiPrompts: ['quiz', 'email', 'summarize', 'keyPoints', 'explain', 'translate'], hiddenAiPrompts: ['email'], keepRecent: false, undoSteps: 200, versions: 20,
  autosave: false, autosaveMinutes: 5, shortcuts: { open: 'Mod+Alt+O' }, checkUpdates: false,
};

const THEIRS = {
  'warraq.recent': ['عقد الإيجار.pdf', 'invoice 12.pdf', 'report.pdf'],
  'warraq.recentDates': { 'عقد الإيجار.pdf': 1766300000000, 'invoice 12.pdf': 1766200000000, 'report.pdf': 1766100000000 },
  'warraq.starred': ['report.pdf'],
  'warraq.ai.profile': { version: 1, fields: { name: 'Sami Test', phone: '0500000000' } },
  'warraq.signatures.saved': [{ id: 'made-up-1', kind: 'typed', text: 'Sami' }],
  'zood.dropUse': { 'format:png': 12 },
  'zood.zooms': { 'report.pdf': 1.25 },
  'e2e.unrelated': { keep: 'me' },
};

test('Reset all settings puts every setting back exactly as it comes, and touches nothing else the person has', async ({ page, context, stayLocal: _ }) => {
  expect(Object.keys(MINE).sort(), 'a choice of the person’s own for every setting').toEqual(Object.keys(DEFAULT_SETTINGS).sort());
  const errors = watch(page);
  await boot(page, { host: 'desktop', theme: 'dark', look: 'garden', lang: 'ar', seed: MINE, storage: THEIRS });
  // The mark of the one-time move to Last documents is there from the first start, so Home stays chosen.
  await page.reload();
  await ready(page);
  expect(await kept(page), 'what the person chose is what the app starts with').toEqual(MINE);
  // A version kept, and a second window open.
  const second = await context.newPage();
  await boot(second, { host: 'desktop' });
  await openDoc(page, 'desktop', 0);
  await openSettings(page, 'general');
  const before = await everythingKept(page);

  await page.locator('.prefs-page .prefs-row').filter({ hasText: 'إعادة كل الإعدادات' }).getByRole('button').click();
  // It asks first; No changes nothing.
  const ask = page.locator('dialog[open]').last();
  await ask.getByRole('button').first().click();
  if ((await kept(page)).icons !== 'plain') throw new Error('the first button of the question reset the settings: expected it to be Cancel');
  await page.locator('.prefs-page .prefs-row').filter({ hasText: 'إعادة كل الإعدادات' }).getByRole('button').click();
  await page.locator('dialog[open]').last().getByRole('button').last().click();

  await expect.poll(() => kept(page), 'every setting is as it comes').toEqual(DEFAULT_SETTINGS);
  // The look and the appearance are settings on these pages too; the language stays, so the words do not change under the person.
  await expect.poll(() => onHtml(page, 'look')).toBe('zood');
  await expect.poll(() => onHtml(page, 'theme')).toBeNull();
  await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
  // At once, without a restart: what the settings put on the window is gone.
  for (const name of ['icons', 'iconSize', 'accent', 'reduceTransparency', 'reduceMotion']) expect(await onHtml(page, name), name).toBeNull();
  await expect(page.locator('.shell')).toHaveAttribute('data-tabs', 'top');
  // The ring's own settings, which the host keeps, were asked to go back too.
  await expect.poll(async () => (await callsOf(page, 'ring_reset')).length).toBe(1);

  const after = await everythingKept(page);
  const untouched = (all: Record<string, string>) => Object.fromEntries(Object.entries(all).filter(([key]) => !['zood.settings', 'warraq.preferences', 'e2e.host'].includes(key)));
  expect(untouched(after.storage), 'nothing else kept in the app was changed: recent files, starred, My details, signatures, counts').toEqual(untouched(before.storage));
  expect(after.databases, 'versions, recovery copies, chats and the Library are as they were').toEqual(before.databases);
  for (const [key, value] of Object.entries(THEIRS)) expect(JSON.parse(after.storage[key] ?? 'null'), key).toEqual(value);

  // The second window is reset with it, and a restart starts as it comes.
  await expect.poll(() => second.evaluate(() => document.documentElement.dataset.icons ?? null)).toBeNull();
  await closeSettings(page);
  await page.reload();
  await ready(page);
  expect(await kept(page)).toEqual(DEFAULT_SETTINGS);
  await usable(page, 'desktop');
  expect(errors).toEqual([]);
});

test('the resets of one part (the drop panel, the shortcuts) put back that part only', async ({ page, stayLocal: _ }) => {
  const errors = watch(page);
  await boot(page, { host: 'desktop', seed: MINE, storage: THEIRS });
  await page.reload();
  await ready(page);
  const before = await everythingKept(page);

  await openSettings(page, 'quick');
  await row(page, 'Start the panel again').getByRole('button').click();
  const panel = { dropBig: DEFAULT_SETTINGS.dropBig, dropSmall: DEFAULT_SETTINGS.dropSmall, dropPills: DEFAULT_SETTINGS.dropPills, dropAuto: DEFAULT_SETTINGS.dropAuto };
  await expect.poll(() => kept(page), 'the panel is as it came; every other setting is as chosen').toEqual({ ...MINE, ...panel });

  await openSettings(page, 'shortcuts');
  await row(page, 'Put every shortcut back').getByRole('button').click();
  await expect.poll(() => kept(page)).toEqual({ ...MINE, ...panel, shortcuts: {} });

  const after = await everythingKept(page);
  // Starting the panel again clears its counts, as it says; nothing else.
  const untouched = (all: Record<string, string>) => Object.fromEntries(Object.entries(all).filter(([key]) => !['zood.settings', 'zood.dropUse', 'e2e.host'].includes(key)));
  expect(untouched(after.storage)).toEqual(untouched(before.storage));
  expect(after.databases).toEqual(before.databases);
  expect(errors).toEqual([]);
});

/* -------------------------------------------------- damaged settings, in the app */

for (const [shape, value, expected] of [
  ['broken JSON', '{"iconSize":"large",', {}],
  ['wrong kinds everywhere', JSON.stringify(Object.fromEntries(Object.keys(DEFAULT_SETTINGS).map((key, n) => [key, [null, 7, 'nonsense', [], {}, true][n % 6]]))), null],
  ['a newer version’s object', JSON.stringify({ ...MINE, tabPosition: 'floating', pageLayout: 'grid', futureSetting: { a: 1 }, recentLimit: 500 }), { ...MINE, tabPosition: 'top', pageLayout: 'continuous', recentLimit: 20 }],
  ['an older version’s object', JSON.stringify({ icons: 'plain', pageLayout: 'two', dropBig: ['tile:web', 'tile:send', 'tile:print'], dropSmall: ['format:pdf'], dropPills: ['more:ask', 'more:phone'] }), { icons: 'plain', pageLayout: 'two', dropBig: ['tile:web', 'tile:send', 'tile:print', 'more:phone'], dropPills: ['more:ask'] }],
  ['a five-megabyte name and layouts with doubles and strangers', 'BIG', { iconSize: 'large', homeSections: ['recent', 'actions', 'starred', 'tools', 'assistant', 'clouds'] }],
] as const) {
  test(`the app starts on kept settings that are ${shape}: sound values stay, the rest come as they come`, async ({ page, stayLocal: _ }) => {
    const errors = watch(page);
    await page.addInitScript(
      ([kind, text]) => {
        if (localStorage.getItem('e2e.seeded')) return;
        localStorage.setItem('e2e.seeded', '1');
        localStorage.setItem('warraq.preferences', JSON.stringify({ lang: 'en' }));
        localStorage.setItem('warraq.fontLibrary', JSON.stringify({ allowed: false }));
        if (kind.startsWith('a newer')) localStorage.setItem('zood.settings.reopen', 'true');
        localStorage.setItem(
          'zood.settings',
          text === 'BIG'
            ? JSON.stringify({ iconSize: 'large', userName: 'x'.repeat(4_800_000), homeSections: ['recent', 'recent', 'gone', 3, 'actions'], hiddenHomeSections: ['nope', 'nope'], aiPrompts: ['quiz', 'quiz', 'x'], dropBig: ['tile:web', 'tile:web', 'ghost'], shortcuts: { open: 'Mod+Alt+K', save: 'Mod+Alt+K' } })
            : text,
        );
      },
      [shape, value] as const,
    );
    await page.goto('/');
    await ready(page);
    await expect(page.locator('.home')).toBeVisible();
    // A change is written: the whole object is sound from then on.
    await openSettings(page, 'history');
    await choice('Undo steps', '200').choose(page);
    await closeSettings(page);
    const now = await kept(page);
    if (expected === null) expect({ ...now, undoSteps: 100 }, 'nothing was usable: everything as it comes').toEqual(DEFAULT_SETTINGS);
    else expect(now).toMatchObject({ ...expected, undoSteps: 200 });
    expect(Object.keys(now).filter((key) => !(key in DEFAULT_SETTINGS)), 'only a newer version’s own settings are carried').toEqual(shape.startsWith('a newer') ? ['futureSetting'] : []);
    if (value === 'BIG') {
      expect(String(now.userName).length).toBe(60);
      expect(now.shortcuts).toEqual({ open: 'Mod+Alt+K' });
      expect((now.dropBig as string[])[0]).toBe('tile:web');
      expect(new Set(now.aiPrompts as string[]).size).toBe(6);
    }
    await usable(page, 'web');
    // Every Settings page opens on it.
    for (const section of ['general', 'appearance', 'viewing', 'home', 'ai', 'history', 'shortcuts']) await openSettings(page, section);
    await closeSettings(page);
    expect(errors, shape).toEqual([]);
  });
}
