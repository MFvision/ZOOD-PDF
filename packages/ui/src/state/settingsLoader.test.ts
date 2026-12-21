import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSettings } from './settings';

/**
 * What the app finds kept under `zood.settings` can be anything: an older
 * version's object, a newer one's, one half-written or edited by hand. The
 * app must start on every one of them, keep every value that is sound, put
 * right only the ones that are not, and never take a tile off a layout.
 * And a choice the person made is never changed back at a later start.
 */

const KEY = 'zood.settings';
let items: Map<string, string>;

function storage(refuseWrites = false) {
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => items.get(k) ?? null,
      setItem: (k: string, v: string) => {
        if (refuseWrites) throw new Error('QuotaExceededError');
        items.set(k, v);
      },
      removeItem: (k: string) => items.delete(k),
    },
  });
}

/** The app started again: the module read from storage afresh. */
async function start() {
  vi.resetModules();
  return import('./settings');
}

const kept = () => JSON.parse(items.get(KEY) ?? '{}') as Record<string, unknown>;

/** A person's own choices, every one different from how the app comes. */
const MINE: Partial<AppSettings> = {
  startWith: 'home',
  icons: 'plain',
  iconSize: 'large',
  accent: 'green',
  reduceTransparency: 'on',
  reduceMotion: 'on',
  pageLayout: 'book',
  openZoom: 'actual',
  openIn: 'windows',
  tabBar: 'several',
  tabPosition: 'side',
  pagePanel: false,
  menuBar: 'custom',
  menuBarItems: ['open', 'find'],
  toolsPanel: false,
  readingDirection: 'rtl',
  nightReading: 'dark',
  greeting: false,
  userName: 'سامي',
  homeSections: ['recent', 'actions', 'starred', 'tools', 'assistant', 'clouds'],
  hiddenHomeSections: ['starred'],
  recentLimit: 50,
  sidebarTools: 'grouped',
  shellMenuTools: ['compress', 'rotate'],
  ringTools: ['rotate', 'compress'],
  dropBig: ['tile:print', 'format:pdf'],
  dropSmall: ['format:jpg', 'tile:web'],
  dropPills: ['more:phone', 'more:ask'],
  dropAuto: false,
  ringShortcut: 'Mod+Alt+R',
  ringSize: 'large',
  output: 'folder',
  outputFolder: 'C:\\Users\\Sami\\Out',
  outputPattern: '{name} - {tool}',
  aiScope: 'library',
  keepChats: true,
  answerLanguage: 'ar',
  aiPrompts: ['quiz', 'email', 'summarize', 'keyPoints', 'explain', 'translate'],
  hiddenAiPrompts: ['email'],
  keepRecent: false,
  undoSteps: 200,
  versions: 20,
  autosave: false,
  autosaveMinutes: 5,
  shortcuts: { open: 'Mod+Alt+O' },
  checkUpdates: false,
};

beforeEach(() => {
  items = new Map();
  storage();
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, 'localStorage');
});

describe('the settings loader', () => {
  it('has a choice of the person’s own for every setting in this test (a new setting needs one here)', async () => {
    const { DEFAULT_SETTINGS } = await start();
    expect(Object.keys(MINE).sort()).toEqual(Object.keys(DEFAULT_SETTINGS).sort());
    for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof AppSettings)[]) {
      expect(MINE[key], `${key} differs from how it comes`).not.toEqual(DEFAULT_SETTINGS[key]);
    }
  });

  it('keeps every sound value exactly, through a start and a write', async () => {
    const { sanitizeSettings, DEFAULT_SETTINGS } = await start();
    expect(sanitizeSettings(MINE)).toEqual(MINE);
    expect(sanitizeSettings(sanitizeSettings(MINE))).toEqual(MINE);
    expect(sanitizeSettings(DEFAULT_SETTINGS)).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings({})).toEqual(DEFAULT_SETTINGS);
  });

  for (const [shape, value] of [
    ['broken JSON', '{"startWith":"home",'],
    ['null', 'null'],
    ['a list', '[1,2,3]'],
    ['a number', '42'],
    ['a word', '"settings"'],
    ['nothing', ''],
  ] as const) {
    it(`starts as it comes when what is kept is ${shape}`, async () => {
      items.set(KEY, value);
      const { getSettings, DEFAULT_SETTINGS, updateSettings } = await start();
      expect(getSettings()).toEqual(DEFAULT_SETTINGS);
      updateSettings({ iconSize: 'large' });
      expect(kept().iconSize).toBe('large');
    });
  }

  it('puts right one damaged value at a time and leaves all the others as chosen', async () => {
    const { sanitizeSettings, DEFAULT_SETTINGS } = await start();
    const wrong: unknown[] = [null, 12345, -1, 3.7, 1e99, 'no-such-choice', '', [], {}, [[]], { a: 1 }, true, 'x'.repeat(5 * 1024 * 1024)];
    for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof AppSettings)[]) {
      for (const bad of wrong) {
        const after = sanitizeSettings({ ...MINE, [key]: bad });
        // Nothing else moved.
        for (const other of Object.keys(DEFAULT_SETTINGS) as (keyof AppSettings)[]) {
          if (other === key) continue;
          // The three rows of the panel are one layout: a tile is in one row at most.
          if (key.startsWith('drop') && other.startsWith('drop') && key !== 'dropAuto' && other !== 'dropAuto') continue;
          // The order of the home sections and the chips holds every one of them, whatever is hidden.
          expect(after[other], `${other} with ${key} damaged`).toEqual(MINE[other]);
        }
        // The damaged one is something the app can use: reading it again changes nothing.
        expect(sanitizeSettings(after), `${key} put right`).toEqual(after);
        expect(typeof after[key], `${key} keeps its kind`).toBe(typeof DEFAULT_SETTINGS[key]);
        expect(Array.isArray(after[key])).toBe(Array.isArray(DEFAULT_SETTINGS[key]));
      }
    }
  });

  it('reads an older version’s object: what it lacks comes as it comes, what it has stays', async () => {
    items.set(KEY, JSON.stringify({ icons: 'plain', pageLayout: 'two', recentLimit: 10 }));
    items.set('zood.settings.reopen', 'true');
    const { getSettings, DEFAULT_SETTINGS } = await start();
    expect(getSettings()).toEqual({ ...DEFAULT_SETTINGS, icons: 'plain', pageLayout: 'two', recentLimit: 10 });
  });

  it('carries a newer version’s settings along untouched, through changes and a reset', async () => {
    items.set(KEY, JSON.stringify({ ...MINE, tabPosition: 'floating', futureToggle: true, futureList: ['a', 'b'], 'future.name': { deep: 1 } }));
    items.set('zood.settings.reopen', 'true');
    const { getSettings, updateSettings, resetSettings, DEFAULT_SETTINGS } = await start();
    // A choice this version does not have falls back; the rest is as chosen.
    expect(getSettings()).toEqual({ ...MINE, tabPosition: DEFAULT_SETTINGS.tabPosition });
    updateSettings({ iconSize: 'small' });
    expect(kept()).toMatchObject({ futureToggle: true, futureList: ['a', 'b'], 'future.name': { deep: 1 }, iconSize: 'small', pageLayout: 'book' });
    resetSettings();
    expect(kept()).toMatchObject({ futureToggle: true, futureList: ['a', 'b'] });
    expect(getSettings()).toEqual(DEFAULT_SETTINGS);
  });

  it('does not carry a huge or hostile unknown value', async () => {
    items.set(KEY, JSON.stringify({ icons: 'plain', junk: 'x'.repeat(100_000), __proto__x: 1, 'bad key!': 1 }));
    const { updateSettings } = await start();
    updateSettings({ iconSize: 'small' });
    expect(kept().junk).toBeUndefined();
    expect(kept()['bad key!']).toBeUndefined();
    expect(kept().icons).toBe('plain');
  });

  it('cuts a name typed too long to the room there is, and does not throw it away', async () => {
    const { sanitizeSettings, USER_NAME_MAX, OUTPUT_PATTERN_MAX, DEFAULT_SETTINGS } = await start();
    const long = 'محمد '.repeat(40);
    expect(sanitizeSettings({ userName: long }).userName).toBe(long.slice(0, USER_NAME_MAX));
    const pattern = `{name} ${'y'.repeat(300)}`;
    expect(sanitizeSettings({ outputPattern: pattern }).outputPattern).toBe(pattern.slice(0, OUTPUT_PATTERN_MAX));
    // A pattern without the file's name would name every result the same: as it comes.
    expect(sanitizeSettings({ outputPattern: 'result' }).outputPattern).toBe(DEFAULT_SETTINGS.outputPattern);
    expect(sanitizeSettings({ ringShortcut: '' }).ringShortcut).toBe(DEFAULT_SETTINGS.ringShortcut);
  });

  describe('layouts never lose a tile', () => {
    it('the home sections and the chat’s chips: doubles, strangers and missing ones', async () => {
      const { sanitizeSettings, HOME_SECTIONS, AI_PROMPTS } = await start();
      const after = sanitizeSettings({
        homeSections: ['recent', 'recent', 'no-such', 7, null, 'tools'],
        hiddenHomeSections: ['tools', 'tools', 'nope'],
        aiPrompts: ['quiz', 'quiz', 'new-chip'],
        hiddenAiPrompts: ['quiz', 'ghost', 'quiz'],
      });
      expect(after.homeSections.slice(0, 2)).toEqual(['recent', 'tools']);
      expect([...after.homeSections].sort()).toEqual([...HOME_SECTIONS].sort());
      expect(after.hiddenHomeSections).toEqual(['tools']);
      expect(after.aiPrompts[0]).toBe('quiz');
      expect([...after.aiPrompts].sort()).toEqual([...AI_PROMPTS].sort());
      expect(after.hiddenAiPrompts).toEqual(['quiz']);
    });

    it('the drop panel: a tile kept twice is in one row, and one over a row’s room goes down to the small row', async () => {
      const { sanitizeSettings, DROP_ITEMS, DROP_ROW_MAX } = await start();
      const after = sanitizeSettings({
        dropBig: ['tile:web', 'tile:web', 'tile:send', 'tile:print', 'more:phone', 'format:pdf', 'format:jpg', 'stranger', 4],
        dropSmall: ['format:pdf', 'format:png', 'tile:web'],
        dropPills: ['more:ask', 'more:organize', 'more:tools', 'format:docx', 'format:xlsx', 'format:pptx', 'format:png'],
      });
      const all = [...after.dropBig, ...after.dropSmall, ...after.dropPills];
      expect(new Set(all).size, 'each tile once').toBe(all.length);
      expect(after.dropBig).toEqual(['tile:web', 'tile:send', 'tile:print', 'more:phone']);
      expect(after.dropBig.length).toBeLessThanOrEqual(DROP_ROW_MAX.big);
      expect(after.dropPills.length).toBeLessThanOrEqual(DROP_ROW_MAX.pills);
      // Every tile that was named in a row is still on the panel.
      for (const named of ['tile:web', 'tile:send', 'tile:print', 'more:phone', 'format:pdf', 'format:jpg', 'format:png', 'more:ask', 'more:organize', 'more:tools', 'format:docx', 'format:xlsx', 'format:pptx']) {
        expect(all, named).toContain(named);
      }
      for (const one of all) expect(DROP_ITEMS).toContain(one);
      expect(sanitizeSettings(after)).toEqual(after);
    });

    it('the drop panel: a row that is not a list comes as it came, beside the rows that are', async () => {
      const { sanitizeSettings, DEFAULT_SETTINGS } = await start();
      const after = sanitizeSettings({ dropBig: ['tile:print', 'format:pdf'], dropSmall: 'oops', dropPills: null });
      expect(after.dropBig).toEqual(['tile:print', 'format:pdf']);
      expect(after.dropSmall).toEqual(DEFAULT_SETTINGS.dropSmall.filter((one) => one !== 'format:pdf'));
      expect(after.dropPills).toEqual(DEFAULT_SETTINGS.dropPills);
    });

    it('the drop panel: what the person took off the panel stays off', async () => {
      const { sanitizeSettings } = await start();
      const mine = { dropBig: ['tile:print'], dropSmall: [], dropPills: ['more:ask'] };
      expect(sanitizeSettings(mine)).toMatchObject(mine);
    });
  });

  it('the same keys kept for two commands stay with the first one only', async () => {
    const { sanitizeSettings } = await start();
    const after = sanitizeSettings({ shortcuts: { open: 'Mod+Alt+K', save: 'Mod+Alt+K', find: 'mod+alt+k', print: 'Mod+Alt+P', 'bad id!': 'Mod+J', undo: 9, redo: '' } });
    expect(after.shortcuts).toEqual({ open: 'Mod+Alt+K', print: 'Mod+Alt+P' });
  });

  describe('a change made once is never made again', () => {
    it('Home chosen for "When the app opens" stays Home at every later start', async () => {
      // Before 0.4.36: Home was the default, kept in every object.
      items.set(KEY, JSON.stringify({ startWith: 'home', icons: 'plain' }));
      let app = await start();
      expect(app.getSettings().startWith, 'moved once, for everyone').toBe('reopen');
      expect(app.getSettings().icons).toBe('plain');
      app.updateSettings({ startWith: 'home' });
      for (let run = 0; run < 3; run += 1) {
        app = await start();
        expect(app.getSettings().startWith, `start ${run + 2}`).toBe('home');
      }
      // The mark damaged (it is only ever looked for, never read): still made once.
      items.set('zood.settings.reopen', '{"oops":');
      app = await start();
      expect(app.getSettings().startWith).toBe('home');
      // And a reset of every setting, then Home again.
      app.resetSettings();
      app.updateSettings({ startWith: 'home' });
      expect((await start()).getSettings().startWith).toBe('home');
    });

    it('To phone dragged back down to the bottom row stays there', async () => {
      // The panel as it first came.
      const first = { dropBig: ['tile:web', 'tile:send', 'tile:print'], dropSmall: ['format:pdf'], dropPills: ['more:ask', 'more:phone', 'more:tools'] };
      items.set(KEY, JSON.stringify(first));
      let app = await start();
      expect(app.getSettings().dropBig, 'moved up once').toEqual(['tile:web', 'tile:send', 'tile:print', 'more:phone']);
      // The person puts it back as it was.
      app.updateSettings(first as Partial<AppSettings>);
      expect(app.getSettings().dropPills, 'at once').toEqual(first.dropPills);
      app.updateSettings({ iconSize: 'large' });
      expect(app.getSettings().dropPills, 'after another change').toEqual(first.dropPills);
      app = await start();
      expect(app.getSettings().dropBig, 'after a start').toEqual(first.dropBig);
      expect(app.getSettings().dropPills).toEqual(first.dropPills);
      app.reloadSettings();
      expect(app.getSettings().dropPills, 'after another window wrote').toEqual(first.dropPills);
    });

    it('every one-time change has its own mark, and reading alone changes nothing', async () => {
      const { ONE_TIME_CHANGES, sanitizeSettings } = await start();
      expect(new Set(ONE_TIME_CHANGES.map((one) => one.mark)).size).toBe(ONE_TIME_CHANGES.length);
      for (const { mark } of ONE_TIME_CHANGES) expect(items.has(mark), mark).toBe(true);
      // The reader itself never changes a sound choice: only the list above does.
      expect(sanitizeSettings(MINE)).toEqual(MINE);
      expect(sanitizeSettings({ startWith: 'home' }).startWith).toBe('home');
    });

    it('with storage that refuses writes, nothing is changed at a start (it could not be marked as done)', async () => {
      items.set(KEY, JSON.stringify({ startWith: 'home' }));
      storage(true);
      const app = await start();
      expect(app.getSettings().startWith).toBe('home');
    });

    it('with no storage at all, the app starts as it comes', async () => {
      Reflect.deleteProperty(globalThis, 'localStorage');
      const app = await start();
      expect(app.getSettings()).toEqual(app.DEFAULT_SETTINGS);
      app.updateSettings({ iconSize: 'large' });
      expect(app.getSettings().iconSize).toBe('large');
    });
  });

  it('a second window’s change is read, and its newer-version values are kept', async () => {
    const app = await start();
    let told = 0;
    app.subscribeSettings(() => (told += 1));
    items.set(KEY, JSON.stringify({ ...MINE, later: 1 }));
    app.reloadSettings();
    expect(told).toBe(1);
    expect(app.getSettings()).toEqual(MINE);
    app.updateSettings({ greeting: true });
    expect(kept().later).toBe(1);
  });

  it('reset of named settings touches only those', async () => {
    items.set(KEY, JSON.stringify(MINE));
    items.set('zood.settings.reopen', 'true');
    const app = await start();
    app.resetSettings(['iconSize', 'dropBig']);
    expect(app.getSettings().iconSize).toBe(app.DEFAULT_SETTINGS.iconSize);
    expect(app.getSettings().pageLayout).toBe('book');
    expect(app.getSettings().shortcuts).toEqual({ open: 'Mod+Alt+O' });
  });
});
