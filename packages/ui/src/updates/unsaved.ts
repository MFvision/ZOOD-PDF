import { clearFailure, onlyLogged, quietly, reportFailure } from '../core/failures';
import { invokeHost, isTauriHost } from '../core/host-tauri';
import type { DocTab } from '../state/tabs';

/**
 * Unsaved work, for "Update now": the update restarts the app, which closes
 * every window. Each window tells the host how many of its documents have
 * unsaved changes (`updates.rs`, `unsaved_report`), so the window where the
 * person presses the button can count them all before anything restarts.
 */

/** This window's documents with unsaved changes: edited parked tabs, and the live one. */
export function unsavedHere(tabs: readonly DocTab[], activeTab: number | null, liveEdited: boolean): number {
  return tabs.filter((tab) => (tab.key === activeTab ? liveEdited || tab.edited : tab.edited)).length;
}

let reported = 0;

/** Tells the host this window's number; only when it changes. */
export function reportUnsaved(count: number): void {
  if (!isTauriHost() || count === reported) return;
  reported = count;
  // The host's "you have unsaved work" question on quit and on "Update now"
  // counts on this number. Not delivered, it is sent again at the next
  // change, and while work is unsaved the person is told to save first.
  void quietly(() => invokeHost('unsaved_report', { count })).then(
    () => clearFailure('quitGuard'),
    (error: unknown) => {
      if (reported === count) reported = -1;
      if (count > 0) reportFailure('quitGuard', error);
    },
  );
}

/** Documents with unsaved changes in every open window; 0 when the host cannot say. */
export async function unsavedEverywhere(): Promise<number> {
  if (!isTauriHost()) return 0;
  try {
    const total = await invokeHost('unsaved_total');
    return typeof total === 'number' && total > 0 ? total : 0;
  } catch {
    return 0;
  }
}

let reportedOpen = 0;

/** Tells the host how many documents this window has open (Quit asks while there are any). */
export function reportOpen(count: number): void {
  if (!isTauriHost() || count === reportedOpen) return;
  reportedOpen = count;
  // Only whether Quit asks "close N documents?": nothing is lost without it. Sent again at the next change.
  void quietly(() => invokeHost('open_report', { count })).catch((error: unknown) => {
    if (reportedOpen === count) reportedOpen = -1;
    onlyLogged('telling the host how many documents are open')(error);
  });
}

/** The words the host asks in when a window with unsaved changes is about to close (`src-tauri/src/quit.rs`). */
export interface CloseWords {
  title: string;
  one: string;
  /** With `{count}`. */
  many: string;
  close: string;
  cancel: string;
}

let saidWords = '';

/** Hands the host its close question in the language on screen; only when it changes. */
export function reportCloseWords(words: CloseWords): void {
  const text = JSON.stringify(words);
  if (!isTauriHost() || text === saidWords) return;
  saidWords = text;
  void invokeHost('close_words', { words }).catch(() => {
    // An older host has no such command: it asks in English.
  });
}
