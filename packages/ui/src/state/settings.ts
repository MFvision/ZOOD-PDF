import { useSyncExternalStore } from 'react';
import { readJson, writeJson } from './preferences';

/**
 * The settings of the Settings window that are not the language, the
 * appearance (light/dark) or the look, which `preferences.ts` keeps for the
 * app state. One object, kept under one key, validated on every read so a
 * damaged entry can never break the interface; a value it does not know falls
 * back to its default. Readable outside React (`getSettings`) for the viewer
 * and the AI, and from React with `useSettings`, which re-renders on a change.
 */

export type IconStyle = 'color' | 'plain';
export type IconSize = 'small' | 'medium' | 'large';
export type Accent = 'look' | 'blue' | 'purple' | 'pink' | 'red' | 'orange' | 'green' | 'graphite';
export type Follow = 'system' | 'on';
export type StartWith = 'home' | 'reopen';
export type PageLayout = 'single' | 'continuous' | 'two' | 'book';
export type OpenZoom = 'fit-width' | 'fit-page' | 'actual' | 'remember';
export type OpenIn = 'tabs' | 'windows';
/** The menu bar in the window: drop-down menus, every command as a button, or chosen ones as buttons beside the menus. */
export type MenuBarStyle = 'menus' | 'all' | 'custom';
export type TabBar = 'always' | 'several';
/**
 * Where the document tabs are: above the toolbar, under it, down the side
 * (as a browser's vertical tabs), or Auto: along the top while they fit,
 * down the side once there are many (`shell/tabPlace.ts`).
 */
export type TabPosition = 'top' | 'toolbar' | 'side' | 'auto';
export type ReadingDirection = 'document' | 'rtl' | 'ltr';
export type NightReading = 'off' | 'on' | 'dark';
/** The home sidebar's tools: every tool in one long list (as Acrobat's All tools), or under eight headings with a short menu each. */
export type SidebarTools = 'all' | 'grouped';
export type HomeSection = 'actions' | 'recent' | 'starred' | 'tools' | 'assistant' | 'clouds';
export type OutputPlace = 'beside' | 'folder' | 'ask';
export type RingSize = 'small' | 'medium' | 'large';
export type AiScope = 'document' | 'open' | 'library';
export type AnswerLanguage = 'question' | 'ar' | 'en';
export type AiPrompt = 'summarize' | 'keyPoints' | 'explain' | 'translate' | 'email' | 'quiz';
export type Versions = 0 | 5 | 20;

export interface AppSettings {
  /** General. */
  startWith: StartWith;
  /** Appearance. */
  icons: IconStyle;
  iconSize: IconSize;
  accent: Accent;
  reduceTransparency: Follow;
  reduceMotion: Follow;
  /** Viewing. */
  pageLayout: PageLayout;
  openZoom: OpenZoom;
  openIn: OpenIn;
  tabBar: TabBar;
  tabPosition: TabPosition;
  pagePanel: boolean;
  menuBar: MenuBarStyle;
  /** The commands shown as buttons when the menu is Custom, by their menu ids. */
  menuBarItems: string[];
  toolsPanel: boolean;
  readingDirection: ReadingDirection;
  nightReading: NightReading;
  /** Home screen: every section in the person's order, and the ones turned off. */
  greeting: boolean;
  userName: string;
  homeSections: HomeSection[];
  hiddenHomeSections: HomeSection[];
  recentLimit: 10 | 20 | 50;
  sidebarTools: SidebarTools;
  /** Quick tools outside the app (the switches themselves live with the host). */
  shellMenuTools: string[];
  ringTools: string[];
  /**
   * The drop zone's panel (`sort/StowPanel.tsx`) as the person laid it out
   * in Settings: what sits in the big row, the small row and the bottom row,
   * in order (anything in none is not shown), and Auto, where ZOOD moves the
   * most used up into the big row.
   */
  dropBig: DropItem[];
  dropSmall: DropItem[];
  dropPills: DropItem[];
  dropAuto: boolean;
  ringShortcut: string;
  ringSize: RingSize;
  output: OutputPlace;
  outputFolder: string;
  outputPattern: string;
  /** AI (the provider and model stay in `ai/store.ts`). */
  aiScope: AiScope;
  keepChats: boolean;
  answerLanguage: AnswerLanguage;
  aiPrompts: AiPrompt[];
  hiddenAiPrompts: AiPrompt[];
  /** History and privacy. */
  keepRecent: boolean;
  undoSteps: 50 | 100 | 200;
  versions: Versions;
  autosave: boolean;
  autosaveMinutes: 1 | 5;
  /** Keyboard shortcuts the person changed, by menu item id. */
  shortcuts: Record<string, string>;
  /** Desktop: ask GitHub for a newer version at launch (updates/updates.ts). */
  checkUpdates: boolean;
}

export const HOME_SECTIONS: readonly HomeSection[] = ['actions', 'recent', 'starred', 'tools', 'assistant', 'clouds'];
export const AI_PROMPTS: readonly AiPrompt[] = ['summarize', 'keyPoints', 'explain', 'translate', 'email', 'quiz'];
export const ACCENTS: readonly Accent[] = ['look', 'blue', 'purple', 'pink', 'red', 'orange', 'green', 'graphite'];

/** Every target the drop zone's panel can show; each can sit in any of its rows. */
export const DROP_ITEMS = [
  'tile:web',
  'tile:send',
  'tile:print',
  'format:jpg',
  'format:png',
  'format:webp',
  'format:pdf',
  'format:docx',
  'format:xlsx',
  'format:pptx',
  'format:txt',
  'format:merge',
  'more:ask',
  'more:organize',
  'more:phone',
  'more:tools',
] as const;
export type DropItem = (typeof DROP_ITEMS)[number];

/** How many fit in the panel's big row and bottom row (the small row wraps). */
export const DROP_ROW_MAX = { big: 4, small: DROP_ITEMS.length, pills: 5 } as const;

export const DEFAULT_SETTINGS: AppSettings = {
  startWith: 'reopen',
  icons: 'color',
  iconSize: 'medium',
  accent: 'look',
  reduceTransparency: 'system',
  reduceMotion: 'system',
  pageLayout: 'continuous',
  openZoom: 'fit-width',
  openIn: 'tabs',
  tabBar: 'always',
  tabPosition: 'top',
  pagePanel: true,
  menuBar: 'menus',
  menuBarItems: ['open', 'save', 'print', 'undo', 'redo', 'find', 'settings'],
  toolsPanel: true,
  readingDirection: 'document',
  nightReading: 'off',
  greeting: true,
  userName: '',
  homeSections: [...HOME_SECTIONS],
  // The tools are in the sidebar and behind More (part 5 of the plan): the grid is there to turn back on.
  hiddenHomeSections: ['tools'],
  recentLimit: 20,
  sidebarTools: 'all',
  shellMenuTools: [],
  ringTools: [],
  // To phone sits with the big tiles: sending to the phone is one of the panel's main jobs.
  dropBig: [...DROP_ITEMS.filter((item) => item.startsWith('tile:')), 'more:phone'],
  dropSmall: DROP_ITEMS.filter((item) => item.startsWith('format:')),
  dropPills: DROP_ITEMS.filter((item) => item.startsWith('more:') && item !== 'more:phone'),
  dropAuto: true,
  ringShortcut: 'Mod+Alt+Z',
  ringSize: 'medium',
  output: 'beside',
  outputFolder: '',
  outputPattern: '{name} ({tool})',
  aiScope: 'document',
  keepChats: false,
  answerLanguage: 'question',
  aiPrompts: [...AI_PROMPTS],
  hiddenAiPrompts: [],
  keepRecent: true,
  undoSteps: 100,
  versions: 5,
  autosave: true,
  autosaveMinutes: 1,
  shortcuts: {},
  checkUpdates: true,
};

const KEY = 'zood.settings';

function oneOf<T>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function text(value: unknown, fallback: string, max = 200): string {
  return typeof value === 'string' && value.length <= max ? value : fallback;
}

/** Words a person typed: one too long is cut to the room there is, never thrown away. */
function typed(value: unknown, fallback: string, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : fallback;
}

/** The longest a name and a naming pattern may be (the fields in Settings stop there). */
export const USER_NAME_MAX = 60;
/** More than the menus will ever hold; a bound all the same, for a damaged entry. */
export const MENU_ITEMS_MAX = 200;
export const OUTPUT_PATTERN_MAX = 120;

/** Every entry once, in the person's order, then any the list lacks in the default order. */
function ordered<T extends string>(value: unknown, all: readonly T[]): T[] {
  const seen = Array.isArray(value) ? value.filter((one): one is T => all.includes(one as T)) : [];
  const unique = [...new Set(seen)];
  for (const one of all) if (!unique.includes(one)) unique.push(one);
  return unique;
}

function subset<T extends string>(value: unknown, all: readonly T[], fallback: readonly T[] = []): T[] {
  return Array.isArray(value) ? [...new Set(value.filter((one): one is T => all.includes(one as T)))] : [...fallback];
}

function names(value: unknown, max = 32): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((one): one is string => typeof one === 'string' && one.length <= 40))].slice(0, max) : [];
}

/**
 * The keys the person chose, by command. The same keys kept for two commands
 * (a damaged entry: Settings refuses it) stay with the first; the other goes
 * back to its own keys, so no command is left that its shown keys do not run.
 */
function shortcuts(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  const taken = new Set<string>();
  for (const [id, keys] of Object.entries(value as Record<string, unknown>)) {
    if (typeof keys !== 'string' || keys.length === 0 || keys.length > 40 || !/^[\w-]{1,40}$/.test(id)) continue;
    const same = keys.toLowerCase();
    if (taken.has(same)) continue;
    taken.add(same);
    out[id] = keys;
  }
  return out;
}

/**
 * The panel's three rows: each target in one row at most. A row kept with
 * more than it has room for (a damaged entry, or one from a version whose
 * rows were longer) passes the rest down to the small row, which wraps, so
 * nothing the person put on the panel leaves it. A row that is not a list
 * at all, beside others that are, comes as it first came, less what the
 * other rows hold.
 */
function dropRows(s: Record<string, unknown> | AppSettings): Pick<AppSettings, 'dropBig' | 'dropSmall' | 'dropPills'> {
  const d = DEFAULT_SETTINGS;
  if (!Array.isArray(s.dropBig) && !Array.isArray(s.dropSmall) && !Array.isArray(s.dropPills)) return { dropBig: [...d.dropBig], dropSmall: [...d.dropSmall], dropPills: [...d.dropPills] };
  const kept = (value: unknown) => (Array.isArray(value) ? subset(value, DROP_ITEMS) : null);
  const lists = { big: kept(s.dropBig), small: kept(s.dropSmall), pills: kept(s.dropPills) };
  const named = new Set<DropItem>([...(lists.big ?? []), ...(lists.small ?? []), ...(lists.pills ?? [])]);
  const firstLeft = (row: readonly DropItem[]) => row.filter((one) => !named.has(one));
  const taken = new Set<DropItem>();
  const over: DropItem[] = [];
  const row = (value: readonly DropItem[], max: number) => {
    const free = value.filter((one) => !taken.has(one));
    const out = free.slice(0, max);
    for (const one of free) taken.add(one);
    over.push(...free.slice(max));
    return out;
  };
  const dropBig = row(lists.big ?? firstLeft(d.dropBig), DROP_ROW_MAX.big);
  const dropPills = row((lists.pills ?? firstLeft(d.dropPills)).filter((one) => !(lists.small ?? []).includes(one)), DROP_ROW_MAX.pills);
  const dropSmall = [...(lists.small ?? firstLeft(d.dropSmall)).filter((one) => !taken.has(one)), ...over];
  return { dropBig, dropSmall: [...new Set(dropSmall)], dropPills };
}

export function sanitizeSettings(raw: unknown): AppSettings {
  const d = DEFAULT_SETTINGS;
  if (!raw || typeof raw !== 'object') return { ...d, homeSections: [...d.homeSections], aiPrompts: [...d.aiPrompts], ...dropRows(d) };
  const s = raw as Record<string, unknown>;
  return {
    startWith: oneOf(s.startWith, ['home', 'reopen'] as const, d.startWith),
    icons: oneOf(s.icons, ['color', 'plain'] as const, d.icons),
    iconSize: oneOf(s.iconSize, ['small', 'medium', 'large'] as const, d.iconSize),
    accent: oneOf(s.accent, ACCENTS, d.accent),
    reduceTransparency: oneOf(s.reduceTransparency, ['system', 'on'] as const, d.reduceTransparency),
    reduceMotion: oneOf(s.reduceMotion, ['system', 'on'] as const, d.reduceMotion),
    pageLayout: oneOf(s.pageLayout, ['single', 'continuous', 'two', 'book'] as const, d.pageLayout),
    openZoom: oneOf(s.openZoom, ['fit-width', 'fit-page', 'actual', 'remember'] as const, d.openZoom),
    openIn: oneOf(s.openIn, ['tabs', 'windows'] as const, d.openIn),
    tabBar: oneOf(s.tabBar, ['always', 'several'] as const, d.tabBar),
    tabPosition: oneOf(s.tabPosition, ['top', 'toolbar', 'side', 'auto'] as const, d.tabPosition),
    pagePanel: bool(s.pagePanel, d.pagePanel),
    menuBar: oneOf(s.menuBar, ['menus', 'all', 'custom'] as const, d.menuBar),
    // Every command there is can be ticked: the menus hold more than forty, and the forty-first once would not tick.
    menuBarItems: Array.isArray(s.menuBarItems) ? names(s.menuBarItems, MENU_ITEMS_MAX) : d.menuBarItems,
    toolsPanel: bool(s.toolsPanel, d.toolsPanel),
    readingDirection: oneOf(s.readingDirection, ['document', 'rtl', 'ltr'] as const, d.readingDirection),
    nightReading: oneOf(s.nightReading, ['off', 'on', 'dark'] as const, d.nightReading),
    greeting: bool(s.greeting, d.greeting),
    userName: typed(s.userName, d.userName, USER_NAME_MAX),
    homeSections: ordered(s.homeSections, HOME_SECTIONS),
    hiddenHomeSections: subset(s.hiddenHomeSections, HOME_SECTIONS, d.hiddenHomeSections),
    recentLimit: oneOf(s.recentLimit, [10, 20, 50] as const, d.recentLimit),
    sidebarTools: oneOf(s.sidebarTools, ['all', 'grouped'] as const, d.sidebarTools),
    shellMenuTools: names(s.shellMenuTools),
    ringTools: names(s.ringTools, 9),
    ...dropRows(s),
    dropAuto: bool(s.dropAuto, d.dropAuto),
    ringShortcut: text(s.ringShortcut, d.ringShortcut, 40) || d.ringShortcut,
    ringSize: oneOf(s.ringSize, ['small', 'medium', 'large'] as const, d.ringSize),
    output: oneOf(s.output, ['beside', 'folder', 'ask'] as const, d.output),
    outputFolder: text(s.outputFolder, d.outputFolder, 1000),
    outputPattern: typed(s.outputPattern, d.outputPattern, OUTPUT_PATTERN_MAX).includes('{name}') ? typed(s.outputPattern, d.outputPattern, OUTPUT_PATTERN_MAX) : d.outputPattern,
    aiScope: oneOf(s.aiScope, ['document', 'open', 'library'] as const, d.aiScope),
    keepChats: bool(s.keepChats, d.keepChats),
    answerLanguage: oneOf(s.answerLanguage, ['question', 'ar', 'en'] as const, d.answerLanguage),
    aiPrompts: ordered(s.aiPrompts, AI_PROMPTS),
    hiddenAiPrompts: subset(s.hiddenAiPrompts, AI_PROMPTS),
    keepRecent: bool(s.keepRecent, d.keepRecent),
    undoSteps: oneOf(s.undoSteps, [50, 100, 200] as const, d.undoSteps),
    versions: oneOf(s.versions, [0, 5, 20] as const, d.versions),
    autosave: bool(s.autosave, d.autosave),
    autosaveMinutes: oneOf(s.autosaveMinutes, [1, 5] as const, d.autosaveMinutes),
    shortcuts: shortcuts(s.shortcuts),
    checkUpdates: bool(s.checkUpdates, d.checkUpdates),
  };
}

/**
 * What a newer version of the app keeps under names this one does not know.
 * Carried along untouched and written back with every change, so going back
 * to an older version (a rolled-back update) and forward again loses nothing
 * the person chose there. Small values only: a damaged entry is not carried.
 */
function unknownOf(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, unknown> = {};
  let room = 40;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (key in DEFAULT_SETTINGS || !/^[\w.-]{1,60}$/.test(key) || value === undefined) continue;
    let size = Infinity;
    try {
      size = JSON.stringify(value)?.length ?? Infinity;
    } catch {
      /* not something that can be kept */
    }
    if (size > 4000 || room-- <= 0) continue;
    out[key] = value;
  }
  return out;
}

/**
 * A change made to everyone's kept settings exactly once, when a version
 * changes what the app comes with. Each has a mark of its own in storage;
 * once the mark is there (whatever it holds) the change is never made again,
 * so what the person chooses afterwards stays chosen. Kept here in one list
 * so that nothing else alters a kept choice at start.
 */
export const ONE_TIME_CHANGES: ReadonlyArray<{ mark: string; change: (kept: AppSettings, raw: Record<string, unknown>) => Partial<AppSettings> | null }> = [
  {
    // With the tabs that come back (0.4.36), "When ZOOD opens" moved to Last
    // documents for everyone, as the owner asked ("even if you leave the
    // application and come back to it, you will open the same files"). Until
    // then Home was the default, and every settings object written kept it,
    // so a stored Home could not tell a choice from the default.
    mark: 'zood.settings.reopen',
    change: (kept) => (kept.startWith !== 'reopen' ? { startWith: 'reopen' } : null),
  },
  {
    // The panel as it first came (To phone a pill) moves To phone up to the
    // big tiles, as it now comes. This once ran at every read, so a person
    // who dragged To phone back down to the bottom row found it up again.
    mark: 'zood.settings.phoneUp',
    change: (kept) => {
      const firstBig: readonly DropItem[] = ['tile:web', 'tile:send', 'tile:print'];
      const laidAsFirst = kept.dropBig.length === firstBig.length && firstBig.every((one, at) => kept.dropBig[at] === one);
      if (!laidAsFirst || !kept.dropPills.includes('more:phone')) return null;
      return { dropBig: [...firstBig, 'more:phone'], dropPills: kept.dropPills.filter((one) => one !== 'more:phone') };
    },
  },
];

function marked(mark: string): boolean | null {
  try {
    return globalThis.localStorage ? globalThis.localStorage.getItem(mark) !== null : null;
  } catch {
    return null;
  }
}

/**
 * The kept settings as this version reads them, with the one-time changes
 * that have not been made yet. Storage that cannot be read or written makes
 * none of them: a change that cannot be marked as made would be made again
 * at every start.
 */
export function loadSettings(): { settings: AppSettings; unknown: Record<string, unknown> } {
  const raw = readJson<Record<string, unknown>>(KEY, {});
  const unknown = unknownOf(raw);
  let settings = sanitizeSettings(raw);
  for (const { mark, change } of ONE_TIME_CHANGES) {
    if (marked(mark) !== false) continue;
    writeJson(mark, true);
    if (marked(mark) !== true) continue;
    const patch = change(settings, raw);
    if (!patch) continue;
    settings = sanitizeSettings({ ...settings, ...patch });
    writeJson(KEY, { ...unknown, ...settings });
  }
  return { settings, unknown };
}

const loaded = loadSettings();
let current: AppSettings = loaded.settings;
let carried: Record<string, unknown> = loaded.unknown;
const listeners = new Set<() => void>();

export function getSettings(): AppSettings {
  return current;
}

export function updateSettings(patch: Partial<AppSettings>): void {
  current = sanitizeSettings({ ...current, ...patch });
  writeJson(KEY, { ...carried, ...current });
  for (const listener of listeners) listener();
}

/** Back to the defaults, all of them or only the named ones. */
export function resetSettings(keys?: ReadonlyArray<keyof AppSettings>): void {
  if (!keys) updateSettings(sanitizeSettings({}));
  else updateSettings(Object.fromEntries(keys.map((key) => [key, DEFAULT_SETTINGS[key]])) as Partial<AppSettings>);
}

export function subscribeSettings(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Reads storage again: another window changed it, or a test did. */
export function reloadSettings(): void {
  const raw = readJson<Record<string, unknown>>(KEY, {});
  carried = unknownOf(raw);
  current = sanitizeSettings(raw);
  for (const listener of listeners) listener();
}

// The ring and the quick windows are other windows of the same app: a change
// made in Settings reaches them as a storage event.
globalThis.addEventListener?.('storage', (event: StorageEvent) => {
  if (event.key === KEY || event.key === null) reloadSettings();
});

export function useSettings(): AppSettings {
  return useSyncExternalStore(subscribeSettings, getSettings, getSettings);
}
