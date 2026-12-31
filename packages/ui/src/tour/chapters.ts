import { BellRing, Clapperboard, FolderInput, FolderOpen, FolderTree, Hand, Keyboard, Layers, LifeBuoy, MousePointerClick, Palette, PartyPopper, Smartphone, Sparkles } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { TKey } from '../i18n/messages';

/**
 * The welcome tour's chapters, in order. The quick tools and the phone
 * remote live in the desktop app only, so the web shows the rest; Ask ZOOD
 * only where it is in the build (the desktop on Windows or a Mac). Each
 * chapter has a hue of its own for its scene, so the tour is not one colour
 * from start to end (Monochrome turns the hues grey).
 */

export type ChapterId = 'welcome' | 'look' | 'film' | 'basics' | 'tabs' | 'folders' | 'quick' | 'ask' | 'quickask' | 'reach' | 'sort' | 'remote' | 'ai' | 'support' | 'done';

export interface Chapter {
  id: ChapterId;
  icon: LucideIcon | null;
  label: TKey;
  title: TKey;
  body: TKey;
  hue: string;
  desktopOnly?: boolean;
  askOnly?: boolean;
  /** The tour version that last brought something new to this chapter. */
  since?: number;
  /** The same, for what came to Windows only (Quick View: a Mac has its own). */
  sinceWindows?: number;
  /** The same, for what came to the desktop app only (talking in the chat). */
  sinceDesktop?: number;
}

const ALL: readonly Chapter[] = [
  { id: 'welcome', icon: null, label: 'tour.ch.welcome', title: 'tour.welcome.title', body: 'tour.welcome.body', hue: '#ae8b66' },
  { id: 'look', icon: Palette, label: 'tour.ch.look', title: 'tour.look.title', body: 'tour.look.body', hue: '#8e5bd8' },
  { id: 'film', icon: Clapperboard, label: 'tour.ch.film', title: 'tour.film.title', body: 'tour.film.body', hue: '#e0603d' },
  { id: 'basics', icon: Hand, label: 'tour.ch.basics', title: 'tour.basics.title', body: 'tour.basics.body', hue: '#2f7de1' },
  { id: 'tabs', icon: Layers, label: 'tour.ch.tabs', title: 'tour.tabs.title', body: 'tour.tabs.body', hue: '#2f6fe0', desktopOnly: true, since: 17 },
  { id: 'folders', icon: FolderOpen, label: 'tour.ch.folders', title: 'tour.folders.title', body: 'tour.folders.body', hue: '#3c6db0', since: 11 },
  { id: 'quick', icon: MousePointerClick, label: 'tour.ch.quick', title: 'tour.quick.title', body: 'tour.quick.body', hue: '#e09a1a', desktopOnly: true, sinceWindows: 19 },
  { id: 'ask', icon: Keyboard, label: 'tour.ch.ask', title: 'tour.ask.title', body: 'tour.ask.body', hue: '#d4467e', desktopOnly: true, askOnly: true, since: 18 },
  { id: 'quickask', icon: FolderInput, label: 'tour.ch.quickask', title: 'tour.quickask.title', body: 'tour.quickask.body', hue: '#1f9bb4', desktopOnly: true, askOnly: true, since: 6 },
  { id: 'reach', icon: BellRing, label: 'tour.ch.reach', title: 'tour.reach.title', body: 'tour.reach.body', hue: '#c0663a', desktopOnly: true, since: 12 },
  { id: 'sort', icon: FolderTree, label: 'tour.ch.sort', title: 'tour.sort.title', body: 'tour.sort.body', hue: '#9a6b3f', desktopOnly: true, since: 15 },
  { id: 'remote', icon: Smartphone, label: 'tour.ch.remote', title: 'tour.remote.title', body: 'tour.remote.body', hue: '#2f9e75', desktopOnly: true, since: 16 },
  { id: 'ai', icon: Sparkles, label: 'tour.ch.ai', title: 'tour.ai.title', body: 'tour.ai.body', hue: '#7b61ff', since: 8, sinceDesktop: 19 },
  { id: 'support', icon: LifeBuoy, label: 'tour.ch.support', title: 'tour.support.title', body: 'tour.support.body', hue: '#4f8a10', since: 7 },
  { id: 'done', icon: PartyPopper, label: 'tour.ch.done', title: 'tour.done.title', body: 'tour.done.body', hue: '#ae8b66' },
];

export function tourChapters(desktop: boolean, ask = false, windows = false): Chapter[] {
  return ALL.filter((chapter) => (desktop || !chapter.desktopOnly) && (ask || !chapter.askOnly)).map((chapter) =>
    ({ ...chapter, since: Math.max(chapter.since ?? 0, (desktop && chapter.sinceDesktop) || 0, (windows && chapter.sinceWindows) || 0) }),
  );
}

/** The tour as it was last seen: a newer tour opens once more on its own, at what is new. */
export const TOUR_VERSION = 19;
/**
 * Where a tour seen before opens, by the version it was seen at: Ask ZOOD
 * came in version 3, one tap to talk (with its setup) in version 4,
 * Show me, Explain this and Do it for me in version 5, quick asks with
 * tidying in version 6, Help & Support in version 7, the AI's chat about
 * anything, with its commands, in version 8, Always ready (the tray icon,
 * the bubble, and Do it for me by ZOOD's own commands) in version 9, the
 * phone app's code in version 10, Folders in version 11, Always ready
 * again in version 12, with shortcuts in other apps and presentations, and
 * Sort with ZOOD (files dropped on ZOOD) in version 13, and in version 14
 * the shelf those files now stay on, and in version 15 its tiles (Web,
 * Send, Print) and Put away, and in version 16 the phone chapter again:
 * the shared clipboard, files to the phone from the drop panel, and one
 * mouse for two computers, and in version 17 tabs as a browser has them
 * (groups, top or side, back after a restart), and in version 18 the
 * Ask ZOOD chapter again: several things in one request, shown as a list
 * that ticks itself with a timer and Stop on every step, what it remembers
 * from earlier conversations, and the request history, and in version 19
 * the quick tools chapter again: Quick View, Space on a file in File
 * Explorer to see it (Windows), and the AI chapter: talking with it, and a
 * form filled in by its questions (the desktop). Folders comes
 * right after the basics, before every later chapter, on every platform.
 */
export function newSince(version: number, ask: boolean, desktop = true): ChapterId {
  if (version >= 12 && desktop) return 'sort';
  if (version >= 8) return 'folders';
  if (version >= 6) return 'ai';
  if (!ask || version < 2) return 'welcome';
  return version >= 5 ? 'quickask' : 'ask';
}

/**
 * What a tour seen at `version` has not shown yet, for this build: after an
 * update only these open, not the whole tour again. Empty when nothing is
 * new here. A tour never seen (or seen before Ask ZOOD, version 2) is all new,
 * and opens whole: `null`.
 */
export function newChapters(version: number, ask: boolean, desktop: boolean, windows = false): ChapterId[] | null {
  if (version < 2) return null;
  return tourChapters(desktop, ask, windows)
    .filter((chapter) => (chapter.since ?? 0) > version)
    .map((chapter) => chapter.id);
}

/** What the latest update brought, for Help › What's new: the chapters of the newest tour version here. */
export function latestChapters(ask: boolean, desktop: boolean, windows = false): ChapterId[] {
  const chapters = tourChapters(desktop, ask, windows);
  const newest = Math.max(0, ...chapters.map((chapter) => chapter.since ?? 0));
  return chapters.filter((chapter) => (chapter.since ?? 0) === newest && newest > 0).map((chapter) => chapter.id);
}
