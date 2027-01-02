import { clearFailure, onlyLogged, reportFailure } from '../core/failures';
import type { Lang } from '../i18n/messages';
import type { PremiumLook } from '../styles/premiumThemes';
import { keepBeside, putBackKept } from './keptBeside';

// Before the first read, which is as the settings' own module loads.
putBackKept();

/** Everything remembered between sessions (names only, no document bytes). */
export type ThemeMode = 'system' | 'light' | 'dark';
/** The look over the light/dark appearance (`styles/looks.css`). */
export type BaseLook = 'concept' | 'glass' | 'zood' | 'workbench' | 'mono';
/** The premium colour themes (`styles/looks/premium.css`): Liquid Glass's layout in a palette's colours. */
export type UiLook = BaseLook | PremiumLook;
export const BASE_LOOK_IDS: readonly BaseLook[] = ['concept', 'glass', 'zood', 'workbench', 'mono'];
export const PREMIUM_LOOK_IDS: readonly PremiumLook[] = ['lantern', 'garden', 'silver', 'amethyst', 'walnut', 'latte', 'terra', 'atlas'];
export const LOOK_IDS: readonly UiLook[] = [...BASE_LOOK_IDS, ...PREMIUM_LOOK_IDS];
export type LeftTab = 'thumbnails' | 'bookmarks' | 'attachments' | 'layers' | 'comments';

export interface Preferences {
  lang?: Lang;
  theme?: ThemeMode;
  look?: UiLook;
  leftPaneOpen?: boolean;
  leftPaneWidth?: number;
  leftTab?: LeftTab;
  rightPaneOpen?: boolean;
  rightPaneWidth?: number;
}

const PREFERENCES_KEY = 'warraq.preferences';

/** `null`, `array`, or `typeof` — the shape of a stored value, for `readJson`. */
function kindOf(value: unknown): string {
  return value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
}

/**
 * Storage can throw (private mode, disabled, quota); every access is guarded.
 * A stored value of another shape than `fallback` (a `null`, a list where an
 * object was kept, another app's or an old version's entry) gives `fallback`,
 * so `readJson(key, {}).field` can never throw. A `null` fallback takes any
 * stored value, and its caller checks the value itself.
 */
export function readJson<T>(key: string, fallback: T): T {
  let raw: string | null | undefined;
  try {
    raw = globalThis.localStorage?.getItem(key);
    if (!raw) return fallback;
    const value: unknown = JSON.parse(raw);
    if (fallback === null || kindOf(value) === kindOf(fallback)) return value as T;
  } catch {
    /* set aside below */
  }
  // Stored, and not what was written (cut short, another shape): the
  // fallback is used, and what was there is kept beside it before the next
  // write replaces it. One damaged entry used to put every setting back to
  // its default for good, with nothing left to recover from.
  if (raw) setAside(key, raw);
  return fallback;
}

/** Where a stored value that could not be read is kept (the latest one). */
export const damagedKey = (key: string) => `${key}.damaged`;

function setAside(key: string, raw: string): void {
  try {
    if (globalThis.localStorage?.getItem(damagedKey(key)) !== raw) globalThis.localStorage?.setItem(damagedKey(key), raw);
  } catch (error) {
    onlyLogged(`setting aside the stored ${key}`)(error);
  }
}

/** A write has failed and was said; said again only after one has worked. */
let writeFailed = false;

/**
 * Stores `value`. When storage refuses (full, or blocked for this window)
 * the choice holds for now and is said to be forgotten at the next start
 * (`failure.settingKept`), once, not at every change.
 */
export function writeJson(key: string, value: unknown): void {
  try {
    const text = JSON.stringify(value);
    globalThis.localStorage?.setItem(key, text);
    keepBeside(key, text);
    if (writeFailed) {
      writeFailed = false;
      clearFailure('settingKept');
    }
  } catch (error) {
    if (writeFailed) return;
    writeFailed = true;
    reportFailure('settingKept', error);
  }
}

const LANGS = new Set<string>(['ar', 'en']);
const THEMES = new Set<string>(['system', 'light', 'dark']);
const LOOKS = new Set<string>(LOOK_IDS);

/** The look before the person chooses one: ZOOD's own, on every system, from the first launch. */
export function defaultLook(): UiLook {
  return 'zood';
}
const TABS = new Set<string>(['thumbnails', 'bookmarks', 'attachments', 'layers', 'comments']);

function pickBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function pickWidth(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 120 && value <= 800
    ? value
    : undefined;
}

/** Validates stored values so a corrupted entry can never break the UI. */
export function sanitizePreferences(raw: unknown): Preferences {
  if (!raw || typeof raw !== 'object') return {};
  const p = raw as Record<string, unknown>;
  return {
    lang: typeof p.lang === 'string' && LANGS.has(p.lang) ? (p.lang as Lang) : undefined,
    theme: typeof p.theme === 'string' && THEMES.has(p.theme) ? (p.theme as ThemeMode) : undefined,
    look: typeof p.look === 'string' && LOOKS.has(p.look) ? (p.look as UiLook) : undefined,
    leftPaneOpen: pickBoolean(p.leftPaneOpen),
    leftPaneWidth: pickWidth(p.leftPaneWidth),
    leftTab: typeof p.leftTab === 'string' && TABS.has(p.leftTab) ? (p.leftTab as LeftTab) : undefined,
    rightPaneOpen: pickBoolean(p.rightPaneOpen),
    rightPaneWidth: pickWidth(p.rightPaneWidth),
  };
}

export function readPreferences(): Preferences {
  return sanitizePreferences(readJson<unknown>(PREFERENCES_KEY, {}));
}

/**
 * What a newer version of the app keeps here under names this one does not
 * know, carried along with every change: going back to an older version (a
 * rolled-back update) and forward again loses nothing chosen there. Small
 * values only, and not many: a damaged entry is not carried for ever. (The
 * settings do the same: `unknownOf` in `settings.ts`.)
 */
function carried(raw: unknown, known: Preferences): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, unknown> = {};
  let room = 40;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (key in known || !/^[\w.-]{1,60}$/.test(key) || value === undefined) continue;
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

export function writePreferences(patch: Partial<Preferences>): void {
  const stored = readJson<unknown>(PREFERENCES_KEY, {});
  const known = sanitizePreferences(stored);
  writeJson(PREFERENCES_KEY, { ...carried(stored, known), ...known, ...patch });
}
