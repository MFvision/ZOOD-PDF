import { useCallback, useEffect, useRef, useState } from 'react';
import type { RemoteDocument } from '../core/client';
import { useI18n } from '../i18n/useT';
import { useAppDispatch, useAppState, useServices } from '../state/AppContext';
import { onPhoneMessage, onRemoteStatus, remoteAvailable, remoteStatus, sendToPhone, setFullscreen } from './host';
import { onlyLogged, reportFailure } from '../core/failures';
import { URGENCY, pageQueue } from './pageQueue';
import { inkPng, jpegUrl, placement } from './pictures';
import { MAX_FILE_BYTES, fromBase64, readPhoneMessage, toBase64 } from './protocol';
import type { PcMessage, PhoneMessage } from './protocol';
import { drawStroke, endPresenting, pageTurned, remoteView, updateRemote, useRemoteView } from './store';

interface Note {
  text: string;
  author: string | null;
}

/**
 * The PC's half of the phone remote: what a phone's message does to the open
 * document, and what the phone is told back. Mounted once, in the shell.
 *
 * The pages the phone and Present mode show are drawn from a copy of the file
 * opened for reading, so neither disturbs the editor's own view; it is opened
 * again when the file changes, and only while something needs it.
 */
/** Picture requests kept while the reading copy opens: a strip's worth and the page, several phones. */
const MAX_WAITING = 64;
/** This window, among all of them: two windows count their tabs from the same number. */
const WINDOW = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, '0')).join('');
/** Another tap within this long counts from the page the last one turned to, which the view may not have reached yet. */
const TURNING_MS = 500;

export function useRemoteController(): { reading: RemoteDocument | null; unreadable: boolean; page: number; pageCount: number; turnTo: (page: number) => void; present: (on: boolean) => void } {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const services = useServices();
  const { lang } = useI18n();
  const view = useRemoteView();
  const [reading, setReading] = useState<RemoteDocument | null>(null);
  const [unreadable, setUnreadable] = useState(false);
  const [notes, setNotes] = useState<Note[][]>([]);
  const pictures = useRef(new Map<string, string>());
  /** Pictures the phone asked for before the reading copy was open. */
  const waiting = useRef<{ peer: number; page: number; width: number; of?: string }[]>([]);

  const phonesConnected = (view.status?.phones.length ?? 0) > 0;
  const needed = state.document !== null && (view.presenting || phonesConnected);
  const fileIdentity = services.documentBytes;
  const { client, documentPassword, readFile, activeTab } = services;
  // The phone keeps pictures of the pages: it asks again when the file changed.
  const [pages, setPages] = useState({ of: fileIdentity, version: 1 });
  if (pages.of !== fileIdentity) setPages({ of: fileIdentity, version: pages.version + 1 });
  const { version } = pages;
  const docId = `${WINDOW}:${activeTab ?? 0}`;

  // The desktop says what the remote is doing; ask once at start, then listen.
  useEffect(() => {
    if (!remoteAvailable()) return;
    remoteStatus()
      .then((status) => updateRemote({ status }))
      .catch(() => undefined);
    return onRemoteStatus((status) => updateRemote({ status }));
  }, []);

  // A reading copy of the file, while Present mode or a phone needs pages.
  useEffect(() => {
    if (!needed) return;
    let cancelled = false;
    let opened: RemoteDocument | null = null;
    pictures.current.clear();
    void (async () => {
      try {
        const bytes = await readFile();
        if (cancelled) return;
        if (!bytes) {
          setUnreadable(true);
          return;
        }
        opened = await client.open(bytes.slice(0), documentPassword);
        if (cancelled) {
          void opened.free();
          return;
        }
        setReading(opened);
        const { result } = await client.callStatic<{ notes: { page: number; text: string; author: string | null }[] }>(
          'comments.list',
          { password: documentPassword ?? null },
          [bytes.slice(0)],
        );
        if (cancelled) return;
        const byPage: Note[][] = [];
        for (const note of result.notes) (byPage[note.page] ??= []).push({ text: note.text, author: note.author });
        setNotes(byPage);
      } catch (error) {
        // No pictures, or no notes; the remote still turns pages. Without the
        // copy there is no page to present, and Present mode says so.
        onlyLogged('reading the file for Present and the phone')(error);
        if (!cancelled && !opened) setUnreadable(true);
      }
    })();
    return () => {
      cancelled = true;
      setReading(null);
      setUnreadable(false);
      setNotes([]);
      if (opened) void opened.free();
    };
    // The file changing (by identity) is what opens it again.
  }, [needed, fileIdentity, client, documentPassword, readFile]);

  const page = view.presenting ? (view.page ?? state.currentPage) : state.currentPage;
  const pageCount = state.document?.pageCount ?? 0;
  const rtl = lang === 'ar';

  const stateMessage = useCallback((): PcMessage => {
    const doc = state.document;
    return {
      t: 'state',
      doc: doc
        ? { id: docId, version, name: doc.name, pages: doc.pageCount, shapes: doc.pageSizes.map(([w, h]) => (h > 0 ? Math.round((w / h) * 1000) / 1000 : 0.75)) }
        : null,
      page,
      presenting: view.presenting,
      black: view.black,
      notes: notes[page - 1] ?? [],
      rtl,
    };
  }, [state.document, docId, version, page, view.presenting, view.black, notes, rtl]);

  // Every phone hears of each change.
  const latest = useRef(stateMessage);
  useEffect(() => {
    latest.current = stateMessage;
  }, [stateMessage]);
  useEffect(() => {
    if (phonesConnected) sendToPhone(stateMessage());
  }, [phonesConnected, stateMessage]);

  const turned = useRef<{ to: number; at: number } | null>(null);
  /** The page shown, or on its way: two taps in one breath are two pages. */
  const pageNow = useCallback(() => {
    if (turned.current && Date.now() - turned.current.at < TURNING_MS) return turned.current.to;
    return page;
  }, [page]);
  const turnTo = useCallback(
    (target: number) => {
      if (pageCount === 0) return;
      const next = Math.min(pageCount, Math.max(1, target));
      if (next !== pageNow()) pageTurned();
      turned.current = { to: next, at: Date.now() };
      if (remoteView().presenting) updateRemote({ page: next });
      services.goToPage(next);
      dispatch({ type: 'SET_CURRENT_PAGE', page: next });
    },
    [pageCount, pageNow, services, dispatch],
  );
  const turnBy = useCallback((step: number) => turnTo(pageNow() + step), [turnTo, pageNow]);

  // Turned at the PC while not presenting: ink belongs to the page it was
  // drawn on, and came up on whichever page Present then began at.
  const inkedPage = useRef(page);
  useEffect(() => {
    if (inkedPage.current !== page && !view.presenting) pageTurned();
    inkedPage.current = page;
  }, [page, view.presenting]);

  const present = useCallback(
    (on: boolean) => {
      if (on && state.document === null) return;
      if (on) {
        updateRemote({ presenting: true, page: state.currentPage, black: false, panelOpen: false, sheetOpen: false });
        void setFullscreen(true);
      } else {
        endPresenting();
        void setFullscreen(false);
      }
    },
    [state.document, state.currentPage],
  );

  /** A picture placed on page `index` (0-based) of the file, as one change. */
  const placePicture = useCallback(
    async (index: number, matrix: number[], png: Uint8Array<ArrayBuffer>): Promise<boolean> => {
      try {
        const bytes = await services.readFile();
        if (!bytes) return false;
        const reply = await services.client.callStatic<{ id: string }>(
          'images.add',
          { password: services.documentPassword ?? null, page: index, matrix },
          // A copy of the file: the core takes its buffers over, and the file
          // as it was is what Undo puts back (`replaceFile`).
          [bytes.slice(0), png.buffer.slice(0)],
        );
        const changed = reply.blobs[0];
        if (!changed) return false;
        // The pages' text is as it was: Edit text's undo history stays, with
        // this as its last step.
        await services.replaceFile(changed, bytes, { textUnchanged: true });
        return true;
      } catch {
        return false;
      }
    },
    [services],
  );

  const pageSize = useCallback(
    (index: number): [number, number] => {
      const size = state.document?.pageSizes[index];
      return size ? [size[0], size[1]] : [612, 792];
    },
    [state.document],
  );

  /** A page drawn for the phone at `width` pixels, from the cache when drawn before. */
  const answerPicture = useCallback(async (from: RemoteDocument, { peer, page: at, width, of }: { peer: number; page: number; width: number; of?: string }) => {
    if (at < 1 || at > from.pageCount) return;
    const key = `${at}:${width}`;
    let url = pictures.current.get(key);
    if (!url) {
      const [pageWidth] = from.pageSizes[at - 1] ?? [612, 792];
      const drawn = await pageQueue(from).draw(at - 1, Math.min(4, width / Math.max(1, pageWidth)), URGENCY.phone);
      if (!drawn) return;
      url = jpegUrl(drawn);
      if (pictures.current.size > 120) pictures.current.clear();
      pictures.current.set(key, url);
    }
    sendToPhone({ t: 'picture', page: at, width, url, ...(of ? { of } : {}) }, peer);
  }, []);

  // Pictures asked for while the reading copy was opening: the page in view first.
  useEffect(() => {
    if (!reading || waiting.current.length === 0) return;
    const asked = waiting.current.splice(0);
    const current = remoteView().page ?? state.currentPage;
    asked.sort((a, b) => Math.abs(a.page - current) - Math.abs(b.page - current) || b.width - a.width);
    void (async () => {
      for (const one of asked) await answerPicture(reading, one).catch(() => undefined);
    })();
    // Only the copy opening drains the queue.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reading, answerPicture]);

  const handle = useCallback(
    async (peer: number, message: PhoneMessage | { t: 'joined' | 'left' | 'yours' | 'oldPage' }) => {
      switch (message.t) {
        case 'joined':
          sendToPhone(latest.current(), peer);
          return;
        case 'yours':
          // The phones look at this window from now on: every one is told what is here.
          sendToPhone(latest.current());
          return;
        case 'left':
          // Its finger can no longer lift.
          updateRemote({ laser: null });
          return;
        case 'oldPage':
          reportFailure('phonePageOld', new Error('the phone page is from an older version'));
          return;
        case 'present':
          present(message.on);
          return;
        case 'next':
          turnBy(1);
          return;
        case 'prev':
          turnBy(-1);
          return;
        case 'go':
          turnTo(message.page);
          return;
        case 'laser':
          updateRemote({ laser: message.at });
          return;
        case 'ink':
          drawStroke({ id: message.id, tool: message.tool, points: message.points });
          return;
        case 'inkClear':
          updateRemote({ ink: [] });
          return;
        case 'inkKeep': {
          const [width, height] = pageSize(page - 1);
          const png = await inkPng(remoteView().ink, width, height);
          if (png && (await placePicture(page - 1, placement([0, 0], [1, 1], width, height), png))) updateRemote({ ink: [] });
          return;
        }
        case 'black':
          updateRemote({ black: message.on });
          return;
        case 'zoom':
          updateRemote({ zoom: { scale: message.scale, at: message.at } });
          return;
        case 'picture': {
          // The phone asks for each picture once. Asked before the reading
          // copy is open (just after Present, or a file opened), it waits
          // here rather than being lost, which left the phone's pages blank.
          if (!reading) {
            if (waiting.current.length < MAX_WAITING) waiting.current.push({ ...message, peer });
            return;
          }
          await answerPicture(reading, { ...message, peer });
          return;
        }
        case 'wantFile': {
          const bytes = state.document ? await services.currentFileBytes() : null;
          if (!bytes || bytes.byteLength > MAX_FILE_BYTES || !state.document) {
            sendToPhone({ t: 'done', what: 'file', ok: false }, peer);
            return;
          }
          sendToPhone({ t: 'file', name: state.document.name, data: toBase64(new Uint8Array(bytes)) }, peer);
          return;
        }
        case 'file': {
          const bytes = fromBase64(message.data);
          if (!bytes) return;
          const pdf = message.mime === 'application/pdf' || /\.pdf$/i.test(message.name);
          const file = new File([bytes], message.name || (pdf ? 'phone.pdf' : 'scan.jpg'), { type: message.mime });
          if (pdf) await services.openFiles([file]);
          else services.startCreate([file]);
          sendToPhone({ t: 'done', what: pdf ? 'file' : 'scan', ok: true }, peer);
          return;
        }
        case 'sign': {
          // Drawn over another file: another tab or window is in front by
          // now. A signature in the wrong file is worse than none.
          if (message.doc !== undefined && message.doc !== docId) {
            sendToPhone({ t: 'done', what: 'sign', ok: false, why: 'otherDocument' }, peer);
            return;
          }
          const png = fromBase64(message.png);
          const index = message.page - 1;
          if (!png || !state.document || index < 0 || index >= state.document.pageCount) {
            sendToPhone({ t: 'done', what: 'sign', ok: false }, peer);
            return;
          }
          const [width, height] = pageSize(index);
          const ok = await placePicture(index, placement(message.at, message.size, width, height), png);
          sendToPhone({ t: 'done', what: 'sign', ok }, peer);
          return;
        }
      }
    },
    [present, turnTo, turnBy, page, docId, pageSize, placePicture, reading, answerPicture, services, state.document],
  );

  const handleRef = useRef(handle);
  useEffect(() => {
    handleRef.current = handle;
  }, [handle]);
  useEffect(
    () =>
      onPhoneMessage((peer, raw) => {
        const kind = (raw as { t?: unknown } | null)?.t;
        if (kind === 'joined' || kind === 'left' || kind === 'yours' || kind === 'oldPage') {
          void handleRef.current(peer, { t: kind });
          return;
        }
        const message = readPhoneMessage(raw);
        if (message) void handleRef.current(peer, message);
      }),
    [],
  );

  // Present mode ends when the document goes.
  useEffect(() => {
    if (state.document === null && remoteView().presenting) present(false);
  }, [state.document, present]);

  // The keyboard and the presenter's clicker, while presenting: clickers send
  // Page Down/Up or the arrows.
  useEffect(() => {
    if (!view.presenting) return;
    const onKey = (event: KeyboardEvent) => {
      // A question over the slides ("Allow this phone?") is answered on
      // purpose only: the clicker still turns pages, and the keys that press
      // a button or close a window are the question's own.
      const asked = event.target instanceof Element && event.target.closest('dialog[open]') !== null;
      if (asked && !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageDown', 'PageUp'].includes(event.key)) return;
      const forward = rtl ? 'ArrowLeft' : 'ArrowRight';
      const back = rtl ? 'ArrowRight' : 'ArrowLeft';
      let used = true;
      if ([forward, 'ArrowDown', 'PageDown', ' ', 'Enter'].includes(event.key)) turnBy(1);
      else if ([back, 'ArrowUp', 'PageUp', 'Backspace'].includes(event.key)) turnBy(-1);
      else if (event.key === 'Home') turnTo(1);
      else if (event.key === 'End') turnTo(pageCount);
      else if (event.key === 'Escape') present(false);
      else if (event.key === 'b' || event.key === 'B' || event.key === '.') updateRemote((v) => ({ black: !v.black }));
      else used = false;
      if (used) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [view.presenting, rtl, pageCount, turnTo, turnBy, present]);

  return { reading, unreadable, page, pageCount, turnTo, present };
}

/** Present mode from the PC's own controls. */
export function startPresenting(currentPage: number): void {
  updateRemote({ presenting: true, page: currentPage, black: false, panelOpen: false, sheetOpen: false });
  void setFullscreen(true);
}

