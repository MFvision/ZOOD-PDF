import { useSyncExternalStore } from 'react';
import type { OcrOutcome } from '../state/AppContext';
import type { OcrProgress } from './run';

/**
 * The reading Scan & OCR has under way, or the last one's outcome, kept
 * outside its panel: choosing another tool takes the panel away. That used to
 * end the reading after the page it was on, and coming back showed an empty
 * panel, with one page of six read and nothing said (2026-12-31).
 */
export interface Reading {
  /**
   * The tab of the document it reads: what is said about it is shown there
   * only. Not the document's id, which is a new one each time Organize pages
   * or Edit text hands the file back.
   */
  tab: number;
  progress: OcrProgress | null;
  outcome: OcrOutcome | null;
  /** Stop pressed: the page being read is finished first. */
  stopping: boolean;
  /** The file it was reading went away (closed, or another tab chosen). */
  gone: boolean;
}

let current: Reading | null = null;
let stopper: AbortController | null = null;
const listeners = new Set<() => void>();

function set(next: Reading | null): void {
  current = next;
  for (const listener of listeners) listener();
}

/**
 * Starts a reading of the document in `tab` and keeps what comes of it. One at a
 * time: one of another document, on its way out, is stopped. Rejects when
 * the reading failed; a document that was closed is no failure.
 */
export async function startReading(tab: number, read: (onProgress: (progress: OcrProgress) => void, signal: AbortSignal) => Promise<OcrOutcome>): Promise<void> {
  stopper?.abort();
  const mine = new AbortController();
  stopper = mine;
  const live = () => stopper === mine;
  set({ tab, progress: { page: 0, of: 0 }, outcome: null, stopping: false, gone: false });
  const end = (how: Partial<Reading>) => {
    if (!live()) return;
    stopper = null;
    set({ tab, progress: null, outcome: null, stopping: false, gone: false, ...how });
  };
  try {
    const outcome = await read((progress) => {
      if (live() && current) set({ ...current, progress });
    }, mine.signal);
    end({ outcome });
  } catch (error) {
    const gone = String(error instanceof Error ? error.message : error).startsWith('E_DOCUMENT_GONE');
    end({ gone });
    if (!gone) throw error;
  }
}

/** Ends the reading after the page it is on; the pages read are kept. */
export function stopReading(): void {
  if (!stopper || !current) return;
  set({ ...current, stopping: true });
  stopper.abort();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** What there is to say with `tab` on screen: its own reading, or that another's file went away. */
export function readingOf(tab: number): Reading | null {
  return current && (current.tab === tab || current.gone) ? current : null;
}

export function useReading(tab: number): Reading | null {
  return useSyncExternalStore(subscribe, () => readingOf(tab));
}
