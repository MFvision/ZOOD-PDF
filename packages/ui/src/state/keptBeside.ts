import { onlyLogged } from '../core/failures';
import { invokeHost, isTauriHost } from '../core/host-tauri';

/**
 * What the page has just stored, kept by the host as well until the page's
 * own storage is on the disk.
 *
 * WebView2 and WKWebView write `localStorage` to the disk some seconds later,
 * longer when much was stored. A setting changed a second before ZOOD was
 * ended from Task Manager, or crashed, was the old one again at the next
 * start, and a file opened then was missing from the recent files (L178,
 * measured on Windows 2027-01-02). The host writes its copy at once
 * (`kept_page.rs`) and hands it to every page before the page's own code
 * runs; what the storage turns out not to have is put back here.
 *
 * Every write carries a number that only grows, in the storage and with the
 * host. The storage is written to the disk as a whole, so it has every write
 * up to the number found in it: only what is newer is put back, and nothing
 * older ever comes over a later choice.
 */
const STAMP_KEY = 'zood.keptAt';
/** Longer ones (the recent files' pictures) are left to the storage alone: each is a write to the disk. */
const MAX_LENGTH = 64 * 1024;
/** Several things stored together (a file opened: its name, its date, its size) go to the host as one. */
const TOGETHER_MS = 60;
/** A cloud drive's sign-in in a browser is never in the host's plain file. */
const NEVER = /\.session\./;
const OURS = /^(?:warraq|zood)\.[\w.-]{1,100}$/;

/** `value`: as it is in the storage; null for one that is not kept here, so that no older one is put back. */
interface KeptEntry {
  key: string;
  at: number;
  value: string | null;
}

const stamp = (storage: Storage): number => {
  const at = Number(storage.getItem(STAMP_KEY));
  return Number.isSafeInteger(at) && at > 0 ? at : 0;
};

const waiting = new Map<string, KeptEntry>();
let soon: ReturnType<typeof setTimeout> | undefined;

/** `text` has just been stored under `key`: the host keeps it too. Nothing in a browser. */
export function keepBeside(key: string, text: string): void {
  if (!isTauriHost() || NEVER.test(key) || !OURS.test(key)) return;
  try {
    const at = Math.max(Date.now(), stamp(localStorage) + 1);
    localStorage.setItem(STAMP_KEY, String(at));
    waiting.set(key, { key, at, value: text.length <= MAX_LENGTH ? text : null });
  } catch (error) {
    // Without its number it could be put back over something newer.
    onlyLogged(`numbering the stored ${key}`)(error);
    return;
  }
  soon ??= setTimeout(send, TOGETHER_MS);
}

function send(): void {
  soon = undefined;
  const entries = [...waiting.values()];
  waiting.clear();
  // Not said to the person: the storage has it, and has it on the disk in a while.
  void invokeHost('page_keep', { entries }).catch(onlyLogged('keeping what the page stored with the host'));
}

/** What the host kept, as it was when ZOOD started (`kept_page.rs` sets it before any script of the page). */
declare global {
  interface Window {
    __zoodKept?: unknown;
  }
}

/** Puts back what the storage lost when ZOOD was ended. Called once, before anything is read. */
export function putBackKept(): void {
  const kept = typeof window === 'undefined' ? undefined : window.__zoodKept;
  if (!Array.isArray(kept)) return;
  try {
    const had = stamp(localStorage);
    let newest = had;
    for (const entry of kept as Partial<KeptEntry>[]) {
      const { key, at, value } = entry ?? {};
      if (typeof key !== 'string' || !OURS.test(key) || typeof at !== 'number' || !Number.isSafeInteger(at) || at <= had) continue;
      if (typeof value === 'string' && value.length <= MAX_LENGTH) localStorage.setItem(key, value);
      newest = Math.max(newest, at);
    }
    if (newest > had) localStorage.setItem(STAMP_KEY, String(newest));
  } catch (error) {
    onlyLogged('putting back what the page had stored')(error);
  }
}
