/**
 * The ZOOD iPhone app around this page (`apps/ios/PDFEditor/Remote/`), when
 * the page runs inside it rather than in Safari. A browser page on the local
 * network cannot read or write the phone's clipboard by itself; the app can,
 * so inside the app:
 *
 * - what the PC copies is put on the iPhone's clipboard at once (`copy`);
 * - "Paste on the computer" takes what the iPhone copied in one tap (`paste`);
 * - the pairing is handed to the app (`paired`), so it can bring it back when
 *   the PC's address changes and the page comes from a new place;
 * - the app hears when the PC can't be reached (`lost`), so it can look for
 *   the PC on the Wi-Fi by its name and open it at its new address.
 *
 * Outside the app every call here is a quiet no.
 */

interface Handler {
  postMessage: (message: unknown) => void;
}

type Pasted = { text: string } | { png: string } | null;

declare global {
  interface Window {
    webkit?: { messageHandlers?: { zood?: Handler } };
    /** Set by the app before the page runs; the app answers through `answer`. */
    zoodApp?: { version: number; answer?: (id: number, value: unknown) => void };
  }
}

function handler(): Handler | null {
  return typeof window !== 'undefined' && window.zoodApp && window.webkit?.messageHandlers?.zood ? window.webkit.messageHandlers.zood : null;
}

/** Inside the ZOOD iPhone app. */
export function inApp(): boolean {
  return handler() !== null;
}

let nextAsk = 1;
const waiting = new Map<number, (value: unknown) => void>();

if (typeof window !== 'undefined' && window.zoodApp) {
  window.zoodApp.answer = (id, value) => {
    waiting.get(id)?.(value);
    waiting.delete(id);
  };
}

function ask(kind: string, body: Record<string, unknown> = {}, wait = 8000): Promise<unknown> {
  const app = handler();
  if (!app) return Promise.resolve(null);
  const id = nextAsk++;
  return new Promise((resolve) => {
    waiting.set(id, resolve);
    window.setTimeout(() => {
      if (waiting.delete(id)) resolve(null);
    }, wait);
    app.postMessage({ ...body, kind, id });
  });
}

/** Puts the PC's copy on the iPhone's clipboard; true when the app did. */
export async function copyToPhone(clip: { text: string } | { png: string }): Promise<boolean> {
  return (await ask('copy', clip)) === true;
}

/** What the iPhone copied: text, a picture as PNG base64, or nothing. */
export async function pasteFromPhone(): Promise<Pasted> {
  const value = (await ask('paste', {}, 20_000)) as Pasted | { none: true };
  if (!value || typeof value !== 'object') return null;
  if ('text' in value && typeof value.text === 'string' && value.text) return { text: value.text };
  if ('png' in value && typeof value.png === 'string' && value.png) return { png: value.png };
  return null;
}

/** The app keeps this phone's pairing with the PC, by the PC's name. */
export function tellPaired(pairing: { device: string; key: string }, pc: string): void {
  handler()?.postMessage({ kind: 'paired', device: pairing.device, key: pairing.key, pc });
}

/** The PC has not answered for a while: the app may find it somewhere new. */
export function tellLost(): void {
  handler()?.postMessage({ kind: 'lost' });
}

/*
 * Files the app hands to the page ("Send to computer" on a document in the
 * app's library): they arrive in base64 parts and wait on the Send tab's
 * stage, to be swiped up like any file chosen here. The app first asks
 * `canTake()`, so an older page that lacks this is told apart.
 */
type Incoming = { name: string; type: string; parts: Uint8Array<ArrayBuffer>[]; size: number };
/** The most the app may hand over in one go. */
const MOST_FROM_APP = 2 * 1024 * 1024 * 1024;
const incoming = new Map<string, Incoming>();
let filesHandler: ((files: File[]) => void) | null = null;
let heldFiles: File[] = [];

function decode(b64: string): Uint8Array<ArrayBuffer> {
  const text = atob(b64);
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) bytes[i] = text.charCodeAt(i);
  return bytes;
}

if (typeof window !== 'undefined' && window.zoodApp) {
  const app = window.zoodApp as NonNullable<Window['zoodApp']> & Record<string, unknown>;
  app.canTake = () => filesHandler !== null;
  app.filePart = (id: unknown, name: unknown, type: unknown, b64: unknown) => {
    if (typeof id !== 'string' || typeof b64 !== 'string') return false;
    let file = incoming.get(id);
    if (!file) {
      if (incoming.size > 50) return false;
      file = { name: typeof name === 'string' && name ? name.slice(0, 200) : 'file', type: typeof type === 'string' ? type : '', parts: [], size: 0 };
      incoming.set(id, file);
    }
    const bytes = decode(b64);
    if (file.size + bytes.length > MOST_FROM_APP) {
      incoming.delete(id);
      return false;
    }
    file.parts.push(bytes);
    file.size += bytes.length;
    return true;
  };
  app.fileEnd = (ids: unknown) => {
    if (!Array.isArray(ids)) return false;
    const files: File[] = [];
    for (const id of ids) {
      const file = typeof id === 'string' ? incoming.get(id) : undefined;
      if (!file) continue;
      incoming.delete(id as string);
      files.push(new File(file.parts, file.name, { type: file.type }));
    }
    if (files.length === 0) return false;
    if (filesHandler) filesHandler(files);
    else heldFiles = [...heldFiles, ...files];
    return true;
  };
}

/** Files the app hands over arrive here (and any that came before). */
export function onFilesFromApp(handler: (files: File[]) => void): () => void {
  filesHandler = handler;
  if (heldFiles.length > 0) {
    const files = heldFiles;
    heldFiles = [];
    handler(files);
  }
  return () => {
    if (filesHandler === handler) filesHandler = null;
  };
}
