import { clearFailure, onlyLogged, quietly, reportFailure } from '../core/failures';
import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { invokeHost, isTauriHost } from '../core/host-tauri';
import { keyValueStore } from '../state/idb';
import { capability } from './embedControl';

/**
 * The person's own signatures and initials for Fill & sign, remembered.
 *
 * EmbedPDF's signature plugin keeps what the person draws, types or
 * photographs in the memory of the viewer that made it, and nowhere else:
 * closing the app, reloading the page or opening the file in another window
 * lost every one of them (the owner, 2026-12-21: "it doesn't remember my
 * signature", after three months of drawing it again each time). The plugin
 * leaves keeping them to the app (`loadEntries`, `onEntriesChange`), and
 * this is that part:
 *
 * - On the desktop the host keeps them (`src-tauri/src/saved_signatures.rs`):
 *   one sealed file in the app's own data folder, its key in the system's
 *   credential store, so every window reads the same ones and an update does
 *   not touch them. If the credential store refuses, they are kept in the
 *   webview's own store instead, as in a browser, rather than lost.
 * - In a browser, in IndexedDB, for this origin.
 *
 * They never leave the device. What is read back is data from a store
 * anything may have written: every field is checked, and whatever does not
 * fit is left out (`fromStored`), never handed to the viewer as it is.
 */

/** The most signatures kept; the oldest are not dropped, a new one past it is just not kept. */
export const MAX_SIGNATURES = 40;
/** The most one picture (a photographed signature) may be, in bytes. */
export const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
/** The most a preview picture's address may be, in characters. */
const MAX_PREVIEW = 3 * 1024 * 1024;
const MAX_STROKES = 2000;
const MAX_POINTS = 20_000;
/** The most everything kept may be, as JSON: under what the host takes (`MAX_BYTES` there). */
export const MAX_STORED_CHARS = 40 * 1024 * 1024;

interface Size {
  width: number;
  height: number;
}

/** A drawn signature, as EmbedPDF holds it (`SignatureInkFieldDefinition`). */
export interface InkField {
  creationType: 'draw';
  label?: string;
  previewDataUrl: string;
  inkData: {
    inkList: { points: { x: number; y: number }[] }[];
    strokeWidth: number;
    strokeColor: string;
    size: Size;
  };
}

/** A typed or pictured signature, as EmbedPDF holds it (`SignatureStampFieldDefinition`). */
export interface StampField {
  creationType: 'type' | 'upload';
  label?: string;
  previewDataUrl: string;
  imageMimeType?: string;
  imageSize?: Size;
  imageData?: ArrayBuffer;
}

export type SignatureField = InkField | StampField;

/** One saved signature, with its initials when it has them (`SignatureEntry`). */
export interface SignatureEntry {
  id: string;
  createdAt: number;
  signature: SignatureField;
  initials?: SignatureField;
}

/** The same, with a picture's bytes as base64 so it can be written as JSON. */
type StoredField = InkField | (Omit<StampField, 'imageData'> & { imageData?: string });
export interface StoredEntry {
  id: string;
  createdAt: number;
  signature: StoredField;
  initials?: StoredField;
}
export interface StoredSignatures {
  version: 1;
  entries: StoredEntry[];
}

/* ---------------------------------------------------------------- as data */

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const CHUNK = 0x8000;
  for (let at = 0; at < bytes.length; at += CHUNK) binary += String.fromCharCode(...bytes.subarray(at, at + CHUNK));
  return btoa(binary);
}

function fromBase64(text: string): ArrayBuffer | null {
  try {
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let at = 0; at < binary.length; at += 1) bytes[at] = binary.charCodeAt(at);
    return bytes.buffer;
  } catch {
    return null;
  }
}

const storedField = (field: SignatureField): StoredField =>
  field.creationType === 'draw' ? field : { ...field, imageData: field.imageData ? toBase64(field.imageData) : undefined };

/** The signatures as they are kept. */
export function toStored(entries: readonly SignatureEntry[]): StoredSignatures {
  return {
    version: 1,
    entries: entries.slice(0, MAX_SIGNATURES).map((entry) => ({
      id: entry.id,
      createdAt: entry.createdAt,
      signature: storedField(entry.signature),
      ...(entry.initials ? { initials: storedField(entry.initials) } : {}),
    })),
  };
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

function readSize(value: unknown): Size | null {
  if (!isObject(value) || !positive(value.width) || !positive(value.height)) return null;
  return { width: value.width, height: value.height };
}

/** A preview is shown as a picture: only a picture's own data, never an address to fetch. */
const readPreview = (value: unknown): string | null =>
  typeof value === 'string' && value.length <= MAX_PREVIEW && /^data:image\/(png|jpeg|webp|svg\+xml)[;,]/.test(value) ? value : null;

const readLabel = (value: unknown): { label?: string } => (typeof value === 'string' && value.length <= 200 ? { label: value } : {});

function readInk(value: Record<string, unknown>, previewDataUrl: string): InkField | null {
  const ink = value.inkData;
  if (!isObject(ink) || !Array.isArray(ink.inkList) || ink.inkList.length === 0 || ink.inkList.length > MAX_STROKES) return null;
  const size = readSize(ink.size);
  if (!size || !positive(ink.strokeWidth) || typeof ink.strokeColor !== 'string' || ink.strokeColor.length > 40) return null;
  const inkList: InkField['inkData']['inkList'] = [];
  let count = 0;
  for (const stroke of ink.inkList) {
    if (!isObject(stroke) || !Array.isArray(stroke.points)) return null;
    count += stroke.points.length;
    if (count > MAX_POINTS) return null;
    const points: { x: number; y: number }[] = [];
    for (const point of stroke.points) {
      if (!isObject(point) || !finite(point.x) || !finite(point.y)) return null;
      points.push({ x: point.x, y: point.y });
    }
    inkList.push({ points });
  }
  return {
    creationType: 'draw',
    ...readLabel(value.label),
    previewDataUrl,
    inkData: { inkList, strokeWidth: ink.strokeWidth, strokeColor: ink.strokeColor, size },
  };
}

function readStamp(value: Record<string, unknown>, previewDataUrl: string, creationType: 'type' | 'upload'): StampField | null {
  // Without its picture a typed or photographed signature cannot be placed.
  if (typeof value.imageData !== 'string' || value.imageData.length > (MAX_IMAGE_BYTES * 4) / 3 + 4) return null;
  const imageData = fromBase64(value.imageData);
  if (!imageData || imageData.byteLength === 0) return null;
  const mime = typeof value.imageMimeType === 'string' && /^image\/(png|jpeg|webp)$/.test(value.imageMimeType) ? value.imageMimeType : undefined;
  const imageSize = readSize(value.imageSize);
  return {
    creationType,
    ...readLabel(value.label),
    previewDataUrl,
    ...(mime ? { imageMimeType: mime } : {}),
    ...(imageSize ? { imageSize } : {}),
    imageData,
  };
}

function readField(value: unknown): SignatureField | null {
  if (!isObject(value)) return null;
  const preview = readPreview(value.previewDataUrl);
  if (!preview) return null;
  if (value.creationType === 'draw') return readInk(value, preview);
  if (value.creationType === 'type' || value.creationType === 'upload') return readStamp(value, preview, value.creationType);
  return null;
}

/**
 * What was kept, as signatures the viewer can take. Anything that is not one
 * (an older shape, a half-written value, something edited by hand) is left
 * out; initials that do not fit are dropped and their signature kept.
 */
export function fromStored(value: unknown): SignatureEntry[] {
  if (!isObject(value) || !Array.isArray(value.entries)) return [];
  const out: SignatureEntry[] = [];
  const seen = new Set<string>();
  for (const entry of value.entries.slice(0, MAX_SIGNATURES * 4)) {
    if (out.length >= MAX_SIGNATURES) break;
    if (!isObject(entry) || typeof entry.id !== 'string' || entry.id.length === 0 || entry.id.length > 100 || seen.has(entry.id)) continue;
    const signature = readField(entry.signature);
    if (!signature) continue;
    const initials = entry.initials === undefined ? null : readField(entry.initials);
    // EmbedPDF places drawn initials only beside a drawn signature.
    const fits = initials && (initials.creationType === 'draw') === (signature.creationType === 'draw');
    seen.add(entry.id);
    out.push({ id: entry.id, createdAt: finite(entry.createdAt) ? entry.createdAt : 0, signature, ...(initials && fits ? { initials } : {}) });
  }
  return out;
}

/* ------------------------------------------------------------ where kept */

/** Where the signatures are kept. `load` gives back whatever is there, unchecked. */
export interface SignatureStore {
  load(): Promise<unknown>;
  save(stored: StoredSignatures): Promise<void>;
}

const ROW = 'saved';

/** This origin's IndexedDB (in the desktop app, the webview's own store). */
export function browserStore(): SignatureStore & { clear(): Promise<void> } {
  const store = keyValueStore<StoredSignatures>('zood-signatures');
  return {
    load: () => store.get(ROW),
    save: (stored) => store.put(ROW, stored),
    clear: () => store.delete(ROW),
  };
}

/** The desktop host's sealed file. Rejects when the credential store refuses. */
export function hostStore(): SignatureStore {
  return {
    load: async () => {
      // Rejects when the credential store refuses or the file is damaged
      // (`saved_signatures.rs`): that is not "no signatures yet".
      const json = await invokeHost('saved_signatures_get');
      if (typeof json !== 'string' || json.length === 0) return null;
      try {
        return JSON.parse(json) as unknown;
      } catch {
        throw new Error('E_SIGNATURES_DAMAGED: what is kept is not a list of signatures');
      }
    },
    save: async (stored) => {
      const json = JSON.stringify(stored);
      if (json.length > MAX_STORED_CHARS) throw new Error('E_ARGS: too many signatures to keep');
      await invokeHost('saved_signatures_set', { json });
    },
  };
}

/**
 * `first`, with `second` behind it: what `first` cannot keep or give back is
 * kept in and read from `second`, and what is found only in `second` moves
 * to `first` at the next save. On the desktop that is the host's file with
 * the webview's store behind it, so a credential store that refuses (or a
 * build whose host has no such command yet) still remembers.
 */
export function withFallback(first: SignatureStore, second: SignatureStore & { clear(): Promise<void> }): SignatureStore {
  return {
    load: async () => {
      let refused: unknown = null;
      try {
        const kept = await first.load();
        if (fromStored(kept).length > 0) return kept;
      } catch (error) {
        // The second store answers, if it has any.
        refused = error ?? new Error('E_SIGNATURES_UNREAD');
      }
      const behind = await second.load().catch((error: unknown) => {
        refused ??= error ?? new Error('E_SIGNATURES_UNREAD');
        return null;
      });
      // Neither could be read and nothing was found: "could not read", for
      // the caller to say, never "none kept".
      if (refused !== null && fromStored(behind).length === 0) throw refused;
      return behind;
    },
    save: async (stored) => {
      try {
        await first.save(stored);
      } catch {
        await second.save(stored);
        return;
      }
      await second.clear().catch(() => undefined);
    },
  };
}

export function defaultSignatureStore(): SignatureStore {
  return isTauriHost() ? withFallback(hostStore(), browserStore()) : browserStore();
}

/* ------------------------------------------------------------ the viewer */

/** The slice of EmbedPDF's signature capability this uses. */
export interface SignatureCapability {
  getEntries(): SignatureEntry[];
  loadEntries(entries: SignatureEntry[]): void;
  removeEntry(id: string): void;
  onEntriesChange(listener: (entries: SignatureEntry[]) => void): () => void;
}

/**
 * The signatures removed in this browser profile that the store may not
 * have heard of yet. A removal is written here at once, synchronously, the
 * moment the viewer drops it: the store's own write takes a moment, and a
 * page reloaded or a window closed in that moment used to lose it, so the
 * removed signature came back. Every window of the app reads the same list.
 */
export interface Removals {
  add(ids: readonly string[]): void;
  list(): string[];
  /** Forgets `ids`: the store is known to be without them. */
  forget(ids: readonly string[]): void;
}

/** The most removals remembered; ids are never reused, so the oldest can go. */
const MAX_REMOVALS = 200;

const fresh = (ids: readonly string[]) => [...new Set(ids)].slice(-MAX_REMOVALS);

export function memoryRemovals(): Removals {
  let ids: string[] = [];
  return {
    add: (more) => {
      ids = fresh([...ids, ...more]);
    },
    list: () => [...ids],
    forget: (gone) => {
      ids = ids.filter((id) => !gone.includes(id));
    },
  };
}

/** In `localStorage`, which is written before the call returns; in memory where there is none. */
export function localRemovals(key = 'zood-signatures-removed'): Removals {
  let storage: Storage | null;
  try {
    storage = globalThis.localStorage ?? null;
  } catch {
    storage = null; // a sandboxed page that refuses it
  }
  if (!storage) return memoryRemovals();
  const held = storage;
  const backup = memoryRemovals();
  const read = (): string[] => {
    try {
      const value = JSON.parse(held.getItem(key) ?? '[]') as unknown;
      return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 100) : [];
    } catch {
      return [];
    }
  };
  const write = (ids: string[]) => {
    try {
      if (ids.length === 0) held.removeItem(key);
      else held.setItem(key, JSON.stringify(fresh(ids)));
    } catch {
      /* full or refused: `backup` still holds them for this window */
    }
  };
  return {
    add: (more) => {
      backup.add(more);
      write([...read(), ...more]);
    },
    list: () => fresh([...read(), ...backup.list()]),
    forget: (gone) => {
      backup.forget(gone);
      write(read().filter((id) => !gone.includes(id)));
    },
  };
}

/**
 * Keeps `signature`'s entries and `store` the same: what was kept is offered
 * as soon as the viewer is ready, every signature made or removed is kept at
 * once, and `refresh()` takes up what another window changed meanwhile.
 * One thing at a time, in order, so a read never crosses a write.
 *
 * Each time, what is kept is read again and the two are put together
 * against what this window last knew the store to hold, so neither side
 * simply overwrites the other: a signature this window removed is not put
 * back by a store that still has it, one made here is not taken away
 * because the store has not got it yet, and one another window removed is
 * not written back by this one. A removal is also noted in `removals` at
 * once (see `Removals`), so it holds even when the page goes before the
 * store has written it.
 */
export function keepSignatures(
  signature: SignatureCapability,
  store: SignatureStore,
  removals: Removals = localRemovals(),
): { refresh(): Promise<void>; stop(): void } {
  let queue: Promise<void> = Promise.resolve();
  let applying = false;
  let stopped = false;
  /** The ids the store held when this window last read or wrote it; null until the first read. */
  let known: Set<string> | null = null;
  /** The ids on screen, as of the last change the viewer told of. */
  let shown = new Set(signature.getEntries().map((entry) => entry.id));
  /** The store could not be read when last tried: nothing is written until it can be. */
  let unread = false;
  const next = (work: () => Promise<void>): Promise<void> => {
    // What fails is said inside `sync`; the next thing still runs.
    queue = queue.then(work).catch(onlyLogged('keeping the saved signatures in step'));
    return queue;
  };
  /** Said once, not at every look, until it has worked again. */
  const said = new Set<'signaturesRead' | 'signaturesSave'>();
  const say = (kind: 'signaturesRead' | 'signaturesSave', error: unknown, retry?: () => void) => {
    if (said.has(kind)) return;
    said.add(kind);
    reportFailure(kind, error, retry ? { retry } : {});
  };
  const worked = (kind: 'signaturesRead' | 'signaturesSave') => {
    said.delete(kind);
    clearFailure(kind);
  };

  const sync = async () => {
    if (stopped) return;
    let read: unknown;
    try {
      // Tried again quietly first: a store that is busy for a moment is not
      // a failure to tell.
      read = await quietly(() => store.load());
    } catch (error) {
      if (stopped) return;
      // Not "none kept" (the sweep of 2026-12-21). Nothing is taken from the
      // screen and nothing is written until a read has worked: written now,
      // what is on screen (at a start, nothing) replaced the kept signatures.
      unread = true;
      say('signaturesRead', error, () => void next(sync));
      // One on screen that the store was never seen to hold is not kept yet.
      if (signature.getEntries().some((entry) => !(known?.has(entry.id) ?? false))) say('signaturesSave', error);
      return;
    }
    if (stopped) return;
    unread = false;
    worked('signaturesRead');
    const removed = new Set(removals.list());
    const have = signature.getEntries();
    const haveIds = new Set(have.map((entry) => entry.id));
    const kept = fromStored(read);
    const keptIds = new Set(kept.map((entry) => entry.id));
    const base = known;
    // On screen, and removed in another window: gone from the store where it
    // was known to be, or noted in `removals` before the store had it.
    const gone = have.filter((entry) => removed.has(entry.id) || (base !== null && !keptIds.has(entry.id) && base.has(entry.id)));
    // In the store, not on screen: another window made it, unless this one removed it.
    const missing = kept.filter((entry) => !haveIds.has(entry.id) && !removed.has(entry.id) && !(base?.has(entry.id) ?? false));
    applying = true;
    try {
      for (const entry of gone) signature.removeEntry(entry.id);
      if (missing.length > 0) signature.loadEntries(missing);
    } finally {
      applying = false;
    }
    const now = signature.getEntries();
    shown = new Set(now.map((entry) => entry.id));
    const result = toStored(now);
    const resultIds = new Set(result.entries.map((entry) => entry.id));
    const same = resultIds.size === keptIds.size && [...resultIds].every((id) => keptIds.has(id));
    if (!same) {
      try {
        await store.save(result);
      } catch (error) {
        // Said, not dropped: the signature is on screen and would be gone
        // after a restart. `known` stays, so the next look tries again.
        say('signaturesSave', error);
        throw error;
      }
    }
    worked('signaturesSave');
    known = resultIds;
    // Forgotten only once the store, read back, is without them: a store's
    // write can answer before it has landed (IndexedDB reports success
    // before its transaction commits), and a reload in that moment loses it.
    const settled = [...removed].filter((id) => !keptIds.has(id));
    if (settled.length > 0) removals.forget(settled);
  };

  const off = signature.onEntriesChange((entries) => {
    if (applying || stopped) return;
    const ids = new Set(entries.map((entry) => entry.id));
    const dropped = [...shown].filter((id) => !ids.has(id));
    shown = ids;
    // Before anything else, and synchronously: see `Removals`.
    if (dropped.length > 0) removals.add(dropped);
    // The first read, already queued, keeps it; unless that read failed:
    // then the store is tried again now, and if it still cannot be read it
    // is said that this signature is not kept.
    if (known === null && !unread) return;
    void next(sync);
  });
  void next(sync);
  return {
    refresh: () => next(sync),
    stop: () => {
      stopped = true;
      off();
    },
  };
}

/**
 * Remembers the viewer's signatures from now on. Another window may have
 * made or removed one: they are read again whenever this one comes to the
 * front. Returns the stop.
 */
export function rememberSignatures(registry: PluginRegistry, store: SignatureStore = defaultSignatureStore()): () => void {
  const signature = capability<SignatureCapability>(registry, 'signature');
  if (!signature) return () => {};
  const kept = keepSignatures(signature, store);
  const again = () => {
    if (globalThis.document?.visibilityState !== 'hidden') void kept.refresh();
  };
  globalThis.addEventListener?.('focus', again);
  globalThis.document?.addEventListener('visibilitychange', again);
  return () => {
    kept.stop();
    globalThis.removeEventListener?.('focus', again);
    globalThis.document?.removeEventListener('visibilitychange', again);
  };
}
