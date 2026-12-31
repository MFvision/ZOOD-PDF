import { onlyLogged, orReport } from '../core/failures';
import { invokeHost, isTauriHost } from '../core/host-tauri';

/**
 * ZOOD within reach without its window (`src-tauri/src/presence.rs`): the
 * tray icon, which a click turns into Ask ZOOD, and the ZOOD bubble.
 */
export interface Presence {
  bubble: boolean;
  lang: string;
}

/** The bubble and the tray's language; null outside the desktop. */
export async function presenceSettings(): Promise<Presence | null> {
  if (!isTauriHost()) return null;
  return ((await invokeHost('presence_settings').catch(() => null)) as Presence | null) ?? null;
}

/**
 * Turns the bubble on or off, or tells the tray the app's language. A bubble
 * that could not be kept for the next start is said in words; the language is
 * the app's own to keep, and the tray is told it again at the next start.
 */
export async function configurePresence(change: { bubble?: boolean; lang?: string }): Promise<Presence | null> {
  if (!isTauriHost()) return null;
  const work = () => invokeHost('presence_configure', change);
  const answer = change.bubble === undefined ? await work().catch(onlyLogged('telling the tray the language')) : await orReport('settingKept', work);
  return (answer as Presence | null | undefined) ?? null;
}
