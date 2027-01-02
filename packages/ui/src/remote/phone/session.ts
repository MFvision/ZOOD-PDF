import type { HostMessage, PcMessage } from '../protocol';
import { MAX_STREAM_BYTES, fromBase64 } from '../protocol';
import { RemoteLink, readPairing, takeCodeFromAddress } from './link';
import type { LinkState } from './link';
import { copyToPhone, inApp, tellPaired } from './native';
import { Download, Upload, transferId } from './streams';
import type { Progress, SendResult } from './streams';
import { TypingQueue } from './typing';
import type { TypingState } from './typing';

type StateMessage = Extract<PcMessage, { t: 'state' }>;
type FileMessage = Extract<PcMessage, { t: 'file' }>;
type DoneMessage = Extract<PcMessage, { t: 'done' }>;
type LandedMessage = Extract<HostMessage, { t: 'landed' }>;

/** What the PC last copied: text, or a picture's address; `onPhone` once the ZOOD app put it on the phone's clipboard too. */
export type PcClip = ({ text: string } | { picture: string }) & { onPhone?: boolean };

/** A file the PC sent to this phone. */
export interface Received {
  id: number;
  name: string;
  mime: string;
  url: string;
  size: number;
}

/** `off`: the PC does not share its clipboard. `long`: more text than it takes. */
export type ClipResult = 'sent' | 'off' | 'long' | 'lost';
/** How long the PC has to answer that. A picture takes a moment on a slow Wi-Fi. */
const CLIP_WAIT = 15_000;

/** The most files from the PC kept on the page at once; older ones go. */
const KEEP_RECEIVED = 12;

export interface PhoneSnapshot {
  link: LinkState;
  pcName: string;
  pcControl: boolean;
  state: StateMessage | null;
  /** Pictures of pages that came, by `page:width`. */
  pictures: ReadonlyMap<string, string>;
  /** What the PC copied last, while the clipboard is shared. */
  clip: PcClip | null;
  /** Files the PC sent, newest first. */
  received: readonly Received[];
  /** Files from the PC just come, shown full screen until put away: the newest, and how many came with it. */
  catching: { file: Received; count: number } | null;
  /** A file on its way from the PC: its name and how much has come (0–1). */
  coming: { name: string; done: number } | null;
  /** The PC's system (`windows`, `macos`), for what its keys are called. */
  pcOs: string;
  /** Connected at least once: from then on the page stays while the link comes back. */
  joined: boolean;
  /** How many times the link's state changed, to tell one wait from the next. */
  changes: number;
  /** When the PC last said typing lands in ZOOD PDF's own window (ms), or 0. */
  typingHere: number;
  /** Typing on its way to the PC: waiting for the link, or given up on. */
  typing: TypingState;
}

/**
 * The phone remote's session, outside React: the link, what the PC last
 * said, the page pictures that came, and who listens for a file or an answer.
 * The page reads it with `useSyncExternalStore`.
 */
export class PhoneSession {
  private snapshot: PhoneSnapshot = { link: 'connecting', pcName: '', pcControl: false, state: null, pictures: new Map(), clip: null, received: [], catching: null, coming: null, pcOs: '', joined: false, changes: 0, typingHere: 0, typing: { waiting: false, lost: null, missed: false } };
  private landedHandler: ((message: LandedMessage) => void) | null = null;
  private nextReceived = 1;
  private readonly listeners = new Set<() => void>();
  private readonly asked = new Set<string>();
  private docKey = '';
  private fileHandler: ((message: FileMessage) => void) | null = null;
  private doneHandler: ((message: DoneMessage) => void) | null = null;
  private readonly uploads = new Map<string, Upload>();
  private readonly downloads = new Map<string, Download>();
  readonly link: RemoteLink;
  readonly typing: TypingQueue;
  /** The page this PC served, as its first `ready` named it: this one. */
  private servedPage: string | undefined;
  private clipAnswer: ((result: ClipResult) => void) | null = null;
  private outdated = false;

  constructor() {
    this.typing = new TypingQueue(
      (message) => this.link.send(message),
      (typing) => {
        this.update({ typing });
        this.reloadIfOutdated();
      },
      () => this.link.wake(),
    );
    this.link = new RemoteLink(
      takeCodeFromAddress(),
      (link) => {
        // Open again only once the PC has said `ready` (below): it takes no typing before.
        if (link !== 'open') {
          this.typing.closed();
          this.cut();
        }
        // A retry while already connecting is the same wait, not a new one.
        if (link === this.snapshot.link) return;
        this.update({ link, joined: this.snapshot.joined || link === 'open', changes: this.snapshot.changes + 1 });
      },
      (message) => {
        switch (message.t) {
          case 'ready': {
            this.asked.clear();
            this.update({ pcName: message.pc, pcControl: message.pcControl, pcOs: message.os ?? '' });
            const pairing = readPairing();
            if (pairing) tellPaired(pairing, message.pc);
            if (!message.pcControl) this.typing.drop();
            this.typing.opened();
            // ZOOD PDF on the PC was updated while this page stayed open: the
            // two may no longer mean the same by a message. The PC serves the
            // page that fits it, and this phone is remembered.
            this.servedPage ??= message.page;
            this.outdated = message.page !== undefined && message.page !== this.servedPage;
            this.reloadIfOutdated();
            return;
          }
          case 'pcControl':
            if (!message.on) this.typing.drop();
            this.update({ pcControl: message.on });
            return;
          case 'typed':
            this.typing.answered(message.from, message.n);
            this.reloadIfOutdated();
            return;
          case 'typingHere': {
            // Shown while the typing keeps going there; gone a while after.
            const at = Date.now();
            this.update({ typingHere: at });
            window.setTimeout(() => {
              if (this.snapshot.typingHere === at) this.update({ typingHere: 0 });
            }, 12_000);
            return;
          }
          case 'state': {
            const key = message.doc ? `${message.doc.id}:${message.doc.version}` : '';
            if (key === this.docKey) {
              this.update({ state: message });
              return;
            }
            // The same file changed: its pages are asked for again, and the
            // old pictures stay until the new ones come. Another file's go now.
            const sameFile = message.doc !== null && message.doc.id === this.snapshot.state?.doc?.id;
            this.docKey = key;
            this.asked.clear();
            this.update({ state: message, pictures: sameFile ? new Map(this.snapshot.pictures) : new Map() });
            return;
          }
          case 'picture':
            if (message.of !== undefined && message.of !== this.docKey) return;
            this.update({ pictures: new Map(this.snapshot.pictures).set(`${message.page}:${message.width}`, message.url) });
            return;
          case 'file':
            this.fileHandler?.(message);
            return;
          case 'done':
            this.doneHandler?.(message);
            return;
          case 'clip':
            this.takeClip(message);
            return;
          case 'clipGot':
            this.clipAnswer?.(message.ok ? 'sent' : message.off ? 'off' : message.long ? 'long' : 'lost');
            return;
          case 'give': {
            const bytes = fromBase64(message.data);
            if (bytes) this.keepFile(message.name, message.mime, new Blob([bytes], { type: message.mime || 'application/octet-stream' }));
            return;
          }
          case 'giveStart':
          case 'givePart':
          case 'giveEnd':
          case 'giveStop':
            this.takePart(message);
            return;
          case 'putOk':
          case 'putNo':
          case 'putGot':
            this.uploads.get(message.id)?.hear(message);
            return;
          case 'landed':
            if (message.id && this.uploads.has(message.id)) {
              this.uploads.get(message.id)?.hear(message);
              return;
            }
            this.landedHandler?.(message);
            return;
          default:
            return;
        }
      },
    );
  }

  /** What waited for an answer on a link that is gone will not get one: it is said now, not after a long wait. */
  private cut(): void {
    for (const upload of this.uploads.values()) upload.cut();
    this.downloads.clear();
    if (this.snapshot.coming) this.update({ coming: null });
    this.clipAnswer?.('lost');
  }

  /** Puts what was copied here on the PC's clipboard, and tells what the PC answered. */
  readonly copyToPc = (copied: { text: string } | { png: string }): Promise<ClipResult> => {
    this.clipAnswer?.('lost');
    return new Promise((resolve) => {
      const answer = (result: ClipResult) => {
        window.clearTimeout(timer);
        this.clipAnswer = null;
        resolve(result);
      };
      const timer = window.setTimeout(() => answer('lost'), CLIP_WAIT);
      this.clipAnswer = answer;
      if (!this.link.send({ t: 'clip', ...copied })) answer('lost');
    });
  };

  /** Letters still on their way go first. */
  private reloadIfOutdated(): void {
    if (this.outdated && this.typing.idle) location.reload();
  }

  private update(change: Partial<PhoneSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...change };
    this.listeners.forEach((listener) => listener());
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly read = (): PhoneSnapshot => this.snapshot;

  readonly onFile = (handle: ((message: FileMessage) => void) | null): void => {
    this.fileHandler = handle;
  };

  readonly onLanded = (handle: ((message: LandedMessage) => void) | null): void => {
    this.landedHandler = handle;
  };

  private takeClip(message: Extract<HostMessage, { t: 'clip' }>): void {
    const old = this.snapshot.clip;
    if (old && 'picture' in old) URL.revokeObjectURL(old.picture);
    let clip: PcClip | null = null;
    if (typeof message.text === 'string') clip = { text: message.text };
    else if (typeof message.png === 'string') {
      const bytes = fromBase64(message.png);
      clip = bytes ? { picture: URL.createObjectURL(new Blob([bytes], { type: 'image/png' })) } : null;
    }
    this.update({ clip });
    // In the ZOOD app, the copy is on the phone's clipboard too, ready to paste anywhere.
    if (clip && inApp()) {
      const payload = typeof message.text === 'string' ? { text: message.text } : { png: message.png ?? '' };
      void copyToPhone(payload).then((ok) => {
        if (ok && this.snapshot.clip === clip) this.update({ clip: { ...clip, onPhone: true } });
      });
    }
  }

  /** A file from the PC, part by part; each part answered so the PC sends the next. */
  private takePart(message: Extract<HostMessage, { t: 'giveStart' | 'givePart' | 'giveEnd' | 'giveStop' }>): void {
    switch (message.t) {
      case 'giveStart':
        if (this.downloads.size >= 4 || message.size > MAX_STREAM_BYTES) return;
        this.downloads.set(message.id, new Download(message.id, message.name, message.mime || 'application/octet-stream', message.size));
        this.update({ coming: { name: message.name, done: 0 } });
        return;
      case 'givePart': {
        const download = this.downloads.get(message.id);
        if (!download) return;
        if (!download.take(message.n, message.data)) {
          this.downloads.delete(message.id);
          this.update({ coming: null });
          return;
        }
        this.link.send({ t: 'giveGot', id: message.id, n: message.n });
        this.update({ coming: { name: download.name, done: download.done } });
        return;
      }
      case 'giveEnd': {
        const download = this.downloads.get(message.id);
        this.downloads.delete(message.id);
        const blob = download?.finish();
        this.update({ coming: null });
        if (download && blob) this.keepFile(download.name, download.mime, blob);
        return;
      }
      case 'giveStop':
        this.downloads.delete(message.id);
        this.update({ coming: null });
        return;
    }
  }

  private keepFile(name: string, mime: string, blob: Blob): void {
    const file: Received = {
      id: this.nextReceived++,
      name,
      mime: mime || 'application/octet-stream',
      url: URL.createObjectURL(blob),
      size: blob.size,
    };
    const kept = [file, ...this.snapshot.received];
    for (const old of kept.slice(KEEP_RECEIVED)) URL.revokeObjectURL(old.url);
    const count = Math.min(KEEP_RECEIVED, (this.snapshot.catching?.count ?? 0) + 1);
    this.update({ received: kept.slice(0, KEEP_RECEIVED), catching: { file, count } });
  }

  /** Sends a file of any size to the PC's Desktop, in parts, telling how far it got. */
  readonly sendFile = async (file: File, onProgress: (progress: Progress) => void): Promise<SendResult> => {
    const upload = new Upload(transferId(), file, (message) => this.link.send(message), onProgress);
    this.uploads.set(upload.id, upload);
    try {
      return await upload.run();
    } finally {
      this.uploads.delete(upload.id);
    }
  };

  /** The full-screen catch is put away; the files stay under "From the computer". */
  readonly putAway = (): void => {
    this.update({ catching: null });
  };

  readonly onDone = (handle: ((message: DoneMessage) => void) | null): void => {
    this.doneHandler = handle;
  };

  readonly send: RemoteLink['send'] = (message) => this.link.send(message);

  /** A page's picture if it came; asked for once if not. */
  readonly picture = (page: number, width: number): string | undefined => {
    const key = `${page}:${width}`;
    const have = this.snapshot.pictures.get(key);
    if (!this.asked.has(key) && this.link.state === 'open') {
      this.asked.add(key);
      // After this render: asking is a side effect.
      const of = this.docKey;
      queueMicrotask(() => this.link.send({ t: 'picture', page, width, of }));
    }
    return have;
  };
}
