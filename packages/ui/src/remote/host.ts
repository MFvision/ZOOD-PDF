import { clearFailure, onlyLogged, reportFailure } from '../core/failures';
import { invokeHost, isTauriHost, onHostEvent } from '../core/host-tauri';
import type { PcMessage } from './protocol';

/**
 * The desktop host's side of the phone remote
 * (`apps/desktop/src-tauri/src/remote/mod.rs`). Only the desktop has it: a
 * browser cannot listen for a phone.
 */

export interface RemoteStatus {
  running: boolean;
  /** The QR code's address, its key included, while a code pairs. */
  url: string | null;
  qr: string | null;
  codeUntil: number | null;
  address: string | null;
  phones: { peer: number; device: string; name: string; pc?: boolean }[];
  /** Paired phones, and computers that use their mouse here (`pc`). */
  remembered: { id: string; name: string; pc?: boolean }[];
  pcControl: boolean;
  pcControlAvailable: boolean;
  /** The clipboard is shared with the phones (`remote/clip.rs`). */
  clipboard: boolean;
  clipboardAvailable: boolean;
  /** The remote comes on by itself at launch for phones paired before. */
  keepReady: boolean;
  /** Files let go on "To phone" with no phone there, waiting for one to join. */
  waiting: number;
  /** Another computer may pair now ("Let a computer pair", `remote/twin.ts`). */
  pcPairing: boolean;
  /** A phone paired with the last code; without, none was made yet (at launch, or for a computer). */
  codeUsed: boolean;
  /** The last change (a pairing, a switch) could not be written to disk: it will be as before after a restart. */
  notKept?: boolean;
}

/**
 * Says so when the host could not store the last change, and takes the
 * notice back once one is stored: the switch used to show as on and be off
 * again after a restart, and a phone had to be paired again, with no word.
 */
export function noteKept<S extends { notKept?: boolean }>(status: S): S {
  if (status?.notKept) reportFailure('remoteKept');
  else clearFailure('remoteKept');
  return status;
}

export const STATUS_EVENT = 'warraq://remote-status';
export const MESSAGE_EVENT = 'warraq://remote-message';

export function remoteAvailable(): boolean {
  return isTauriHost();
}

export const startRemote = () => invokeHost('remote_start') as Promise<RemoteStatus>;
export const stopRemote = () => invokeHost('remote_stop') as Promise<RemoteStatus>;
export const remoteStatus = () => invokeHost('remote_status') as Promise<RemoteStatus>;
export const setPcControl = (on: boolean) => invokeHost('remote_pc_control', { on }) as Promise<RemoteStatus>;
export const setClipboardSharing = (on: boolean) => (invokeHost('remote_clipboard', { on }) as Promise<RemoteStatus>).then(noteKept);
export const setKeepReady = (on: boolean) => (invokeHost('remote_keep_ready', { on }) as Promise<RemoteStatus>).then(noteKept);
/** A file for every connected phone: it shows under "From the computer". */
export const giveToPhone = (name: string, mime: string, data: string) => invokeHost('remote_give', { name, mime, data }) as Promise<boolean>;
export const forgetPhone = (device: string) => (invokeHost('remote_forget', { device }) as Promise<RemoteStatus>).then(noteKept);
/** The window full screen, for Present mode: the desktop's own window, or a browser's page. */
export function setFullscreen(on: boolean): Promise<unknown> {
  if (isTauriHost()) return invokeHost('remote_fullscreen', { on }).catch(() => false);
  if (typeof document === 'undefined') return Promise.resolve(false);
  if (on && !document.fullscreenElement) return document.documentElement.requestFullscreen?.().catch(() => false) ?? Promise.resolve(false);
  if (!on && document.fullscreenElement) return document.exitFullscreen().catch(() => false);
  return Promise.resolve(true);
}

/** Sends to one phone, or every connected one. Quietly nothing when none is. */
export function sendToPhone(message: PcMessage, peer?: number): void {
  if (!isTauriHost()) return;
  // Page turns and pointer moves, many a second, to a phone that may have just left: the next one carries the state.
  invokeHost('remote_send', { message, peer: peer ?? null }).catch(onlyLogged('sending to a paired phone'));
}

export function onRemoteStatus(handle: (status: RemoteStatus) => void): () => void {
  // A phone pairs on its own connection, not in a command: its status is where "not stored" arrives.
  return onHostEvent<RemoteStatus>(STATUS_EVENT, (status) => handle(noteKept(status)));
}

export function onPhoneMessage(handle: (peer: number, message: unknown) => void): () => void {
  return onHostEvent<{ peer: number; message: unknown }>(MESSAGE_EVENT, (payload) => handle(payload.peer, payload.message));
}

export const PAIR_ASK_EVENT = 'warraq://remote-pair-ask';
export const PAIR_DONE_EVENT = 'warraq://remote-pair-done';

/** A phone that scanned the code, waiting for the person to allow it. */
export interface PairAsk {
  id: string;
  name: string;
  /** A computer asking (`remote/twin.rs`): the six digits its screen shows too. */
  digits?: string;
}

export function onPairAsk(handle: (ask: PairAsk) => void): () => void {
  if (!isTauriHost()) return () => {};
  return onHostEvent<PairAsk>(PAIR_ASK_EVENT, (ask) => {
    if (ask && typeof ask.id === 'string') {
      const digits = typeof ask.digits === 'string' && /^\d{6}$/.test(ask.digits) ? ask.digits : undefined;
      handle({ id: ask.id, name: typeof ask.name === 'string' ? ask.name : '', ...(digits ? { digits } : {}) });
    }
  });
}

export function onPairDone(handle: (id: string) => void): () => void {
  if (!isTauriHost()) return () => {};
  return onHostEvent<{ id: string }>(PAIR_DONE_EVENT, (done) => {
    if (done && typeof done.id === 'string') handle(done.id);
  });
}

export function answerPairing(id: string, allow: boolean): Promise<unknown> {
  return invokeHost('remote_pair_answer', { id, allow }).catch(() => false);
}

