import { useCallback, useEffect, useRef, useState } from 'react';
import { History, X } from 'lucide-react';
import { clearFailure, orReport, reportFailure } from '../core/failures';
import { currentWindowLabel, keepNativePath } from '../core/host-tauri';
import { Icon } from '../components/Icon';
import { useI18n } from '../i18n/useT';
import { hasUnsavedEdits } from '../state/appReducer';
import { useAppState, useServices } from '../state/AppContext';
import { documentStem } from '../state/saveFile';
import { useSettings } from '../state/settings';
import { dropRecovery, isSaved, keepUnsaved, onCopiesGone, pendingRecoveries, recoveryKey, RUN, savesOf } from './versions';
import type { Recovery } from './versions';

/**
 * Settings › History and Settings › General, while the app runs:
 *
 * - Autosave: every one or five minutes, a copy of each document with
 *   unsaved work is kept on this device (`versions.ts`), and taken away
 *   once it is saved or closed. After a crash the next start offers it back.
 * ("When the app opens: Last documents" is the session's: `state/AppContext.tsx`
 *   and `src-tauri/src/session.rs`.)
 */

/** The main window's: a document window is one file, and not the session. */
const isMainWindow = () => (currentWindowLabel() ?? 'main') === 'main';

type Offer = Recovery & { tab: string; at: number };

export function HistoryEffects() {
  const state = useAppState();
  const services = useServices();
  const settings = useSettings();
  const { t } = useI18n();
  const [offers, setOffers] = useState<Offer[]>([]);
  const stateRef = useRef(state);
  const servicesRef = useRef(services);
  const keptParked = useRef(new WeakSet<File>());
  /**
   * The state of the document on screen that has its copy (or needs none, as
   * it was saved): the same state is not read, written out and kept again.
   * One change left unsaved on a 79 MB scan had the whole file written and
   * compared every minute for as long as it stayed open (2026-12-31).
   */
  const keptState = useRef<number | null>(null);
  useEffect(() => {
    stateRef.current = state;
    servicesRef.current = services;
  });

  // What the last run left behind: offered once, at start.
  useEffect(() => {
    if (!isMainWindow()) return;
    // Copies may be there and unread: said, instead of no offer and no word.
    void orReport('recoveryRead', () => pendingRecoveries(), { again: true }).then((found) => {
      if (found) setOffers(found.filter((offer) => !offer.tab.startsWith(`${RUN}:`)));
    });
  }, []);

  // One offered is gone: its file was saved since with something taken out for good.
  useEffect(() => onCopiesGone((keys) => setOffers((list) => list.filter((offer) => !keys.includes(offer.tab)))), []);

  // Autosave. When the copy cannot be kept (storage full or blocked) the
  // person is told to save by hand: autosave that has stopped working with
  // no word is worse than none. Said once per run of failures, not every
  // minute, and taken back when a copy is kept again.
  const autosaveDown = useRef(false);
  const autosaveFailed = useCallback((error: unknown) => {
    if (autosaveDown.current) return;
    autosaveDown.current = true;
    reportFailure('autosave', error);
  }, []);
  const autosaveWorked = useCallback(() => {
    autosaveDown.current = false;
    clearFailure('autosave');
  }, []);
  useEffect(() => {
    if (!settings.autosave) return;
    const timer = setInterval(() => {
      const { document } = stateRef.current;
      const { activeTab, canUndo, readForSave, documentGeneration, takenOutUnsaved, fileAsSaved } = servicesRef.current;
      // The tabs behind the one on screen, too: work done in a tab and left
      // within the minute had no copy at all (launch review, 2026-11-15).
      // Each tab's parked document is kept once, not every minute.
      for (const tab of servicesRef.current.tabs) {
        const parked = tab.parked;
        if (tab.key === activeTab || !tab.edited || !parked || keptParked.current.has(parked)) continue;
        keptParked.current.add(parked);
        const since = savesOf(tab.key);
        void Promise.all([parked.arrayBuffer(), fileAsSaved(tab.key)])
          .then(([bytes, own]) => keepUnsaved(tab.key, since, { name: tab.name, bytes, path: tab.path, ...(takenOutUnsaved(tab.key) && { takenOut: true }) }, own))
          .then(autosaveWorked, (error: unknown) => {
            // Tried again next time round.
            keptParked.current.delete(parked);
            autosaveFailed(error);
          });
      }
      if (!document || activeTab === null) return;
      const name = document.name;
      const tab = servicesRef.current.tabs.find((each) => each.key === activeTab);
      const path = tab?.path;
      // A tab can be unsaved with nothing to undo: work brought back from a
      // recovery copy, a combined or extracted file not saved anywhere yet.
      const changed = hasUnsavedEdits(stateRef.current) || canUndo || tab?.edited === true;
      void (async () => {
        if (!changed) return dropRecovery(recoveryKey(activeTab));
        if (keptState.current === documentGeneration()) return;
        const since = savesOf(activeTab);
        const own = await fileAsSaved(activeTab);
        const read = await readForSave();
        if (!read) return;
        const { bytes, generation } = read;
        if (await isSaved(activeTab, bytes)) await dropRecovery(recoveryKey(activeTab));
        else {
          await keepUnsaved(activeTab, since, { name, bytes: bytes.buffer, path, ...(takenOutUnsaved(activeTab) && { takenOut: true }) }, own);
          autosaveWorked();
        }
        // Only now: a copy that could not be kept is tried again next time round.
        keptState.current = generation;
      })().catch(autosaveFailed);
    }, settings.autosaveMinutes * 60_000);
    return () => clearInterval(timer);
  }, [settings.autosave, settings.autosaveMinutes, autosaveFailed, autosaveWorked]);

  // A tab closed is work the person chose to leave: its copy goes.
  const tabKeys = services.tabs.map((tab) => tab.key).join(',');
  const previousKeys = useRef<number[]>([]);
  useEffect(() => {
    const now = services.tabs.map((tab) => tab.key);
    for (const gone of previousKeys.current.filter((key) => !now.includes(key))) void dropRecovery(recoveryKey(gone));
    previousKeys.current = now;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- by the tabs' keys
  }, [tabKeys]);

  if (offers.length === 0) return null;
  const first = offers[0]!;
  const restore = async () => {
    setOffers((list) => list.slice(1));
    // Unsaved work, brought back: its tab says so and closing it asks first.
    // Opened as if saved, it closed without a word and the work was gone for
    // good, its copy already dropped below (break-zood, files-ui).
    // `recovered`: these bytes are shown even when the file is already open
    // in a tab (the session brings it back as it is on disk). The copy stays
    // as that tab's own until the work is saved or its tab is closed: dropped
    // once it was on screen, a second crash before autosave came round again
    // took the work for good (break-test, 2026-12-31). An open that fails, or
    // waits for a password, leaves it for the next start.
    await services.openFile(keepNativePath(new File([first.bytes], first.name, { type: 'application/pdf' }), first.path), undefined, {
      recent: false,
      unsaved: true,
      recovered: { copy: first.tab, beside: t('recovery.beside', { name: documentStem(first.name) }), takenOut: first.takenOut, saved: first.saved },
    });
  };
  // Only what was offered. The store also holds the copies of the documents
  // open now: they went with it, and a crash after that left nothing of
  // today's work to bring back (break-test, 2026-12-31).
  const discard = async () => {
    setOffers([]);
    for (const offer of offers) await dropRecovery(offer.tab);
  };
  return (
    <div className="banner banner-recovery" role="alert">
      <Icon of={History} />
      <span>{offers.length > 1 ? t('recovery.many', { name: first.name, n: offers.length - 1 }) : t('recovery.one', { name: first.name })}</span>
      <button type="button" className="prefs-button" onClick={() => void restore()}>
        {t('recovery.restore')}
      </button>
      <button type="button" className="prefs-link" onClick={() => void discard()}>
        {t('recovery.discard')}
      </button>
      <button type="button" className="icon-btn" aria-label={t('error.dismiss')} onClick={() => setOffers([])}>
        <Icon of={X} />
      </button>
    </div>
  );
}
