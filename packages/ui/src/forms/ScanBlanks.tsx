import { useEffect, useMemo, useState } from 'react';
import { PenLine, ScanSearch, TextCursorInput, Trash2, Undo2, Wallet as WalletIcon, X } from 'lucide-react';
import { fitted, tooLong } from '../ai/profile/fit';
import { profileHasDetails } from '../ai/profile/wallet';
import { useWallet } from '../ai/profile/walletState';
import { Icon } from '../components/Icon';
import { IconButton } from '../components/IconButton';
import { watchHandOnPage } from '../embed/markKeys';
import { useT } from '../i18n/useT';
import type { TKey } from '../i18n/messages';
import { openSettingsAt } from '../settings/SettingsWindow';
import { useAppDispatch, useAppState, useServices } from '../state/AppContext';
import { boxOf, offersFor } from './blankOffers';
import { showPagePoint } from './embedForms';
import { useFormRuntime } from './FormRuntime';
import type { Proposal } from './formTypes';
import { ProposalOverlay } from './ProposalOverlay';
import { findBlanks, fingerprint, withFields } from './findBlanks';
import type { BlanksProgress, FoundBlanks } from './findBlanks';
import '../ai/ai.css';
import './forms.css';

/** A line of the offer as the person changed it. */
interface Answer {
  value?: string;
  chosen?: boolean;
}

/** A file looked through: what was found, and what the person did with it since. */
interface Looked extends FoundBlanks {
  key: string;
  /** "Not now": the marks are put away. */
  away: boolean;
  answers: Readonly<Record<string, Answer>>;
}

/**
 * Files looked through since the app opened, the last few: going to another
 * tool and back, or taking the fields back with Undo, does not read a scan
 * again, nor bring back a place the person removed.
 */
const looked = new Map<string, Looked>();
const KEEP = 6;
function remember(one: Looked): void {
  looked.delete(one.key);
  looked.set(one.key, one);
  while (looked.size > KEEP) looked.delete(looked.keys().next().value!);
}

/**
 * Fill & sign on a file with no fields: a scan, a photographed form, or one
 * printed flat. The places to write in are found and marked on the page, what
 * My details has for them is offered, and on the person's word they become
 * real fields, filled in or empty to be typed in — as one change, which one
 * Undo takes back (the owner's note N1, 2026-12-31). Until then nothing is in
 * the file.
 */
export function ScanBlanks({ ready }: { ready: boolean }) {
  const t = useT();
  const services = useServices();
  const dispatch = useAppDispatch();
  const state = useAppState();
  const { model } = useFormRuntime();
  const wallet = useWallet(t('wallet.me'));
  const { client, documentBytes, documentPassword, embedRegistry, embedShowing } = services;
  const documentId = state.document?.id ?? null;

  const [found, setFound] = useState<Looked | null>(null);
  const [progress, setProgress] = useState<BlanksProgress | null>(null);
  const [failed, setFailed] = useState<TKey | null>(null);
  const [done, setDone] = useState<{ document: number | null; filled: number; places: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [profileId, setProfileId] = useState<string | null>(null);

  const flat = ready && model !== null && model.fields.length === 0 && model.xfa === 'none';
  useEffect(() => {
    if (!flat || !documentBytes) return;
    const stop = new AbortController();
    void (async () => {
      try {
        const key = await fingerprint(documentBytes);
        const known = looked.get(key);
        let now = known;
        if (!now) {
          if (stop.signal.aborted) return;
          setProgress({ kind: 'looking' });
          const answer = await findBlanks(client, documentBytes, documentPassword, { onProgress: (step) => !stop.signal.aborted && setProgress(step), signal: stop.signal });
          now = { ...answer, key, away: false, answers: {} };
          remember(now);
        }
        if (stop.signal.aborted) return;
        setFound(now);
        setDone(null);
      } catch (error) {
        if (stop.signal.aborted) return;
        console.warn('[blanks] the places to fill in were not found:', error);
        setFailed('blanks.failed');
      } finally {
        if (!stop.signal.aborted) setProgress(null);
      }
    })();
    return () => {
      stop.abort();
      setProgress(null);
      setFound(null);
      setFailed(null);
      setSelected(null);
    };
  }, [flat, client, documentBytes, documentPassword]);

  // The marks lie over the page: they step aside while a signature, a stamp or typing is being put there.
  const [handOnPage, setHandOnPage] = useState(false);
  useEffect(() => {
    if (!embedRegistry || !embedShowing) return;
    const stop = watchHandOnPage(embedRegistry, setHandOnPage);
    return () => {
      stop();
      setHandOnPage(false);
    };
  }, [embedRegistry, embedShowing]);

  const profile = wallet ? (wallet.profiles.find((one) => one.id === profileId) ?? wallet.profiles[0]!) : null;
  const offers = useMemo(
    () => (found && profile && wallet ? offersFor(found.places, (page) => found.words.get(page) ?? [], profile, wallet.labels) : new Map()) as ReturnType<typeof offersFor>,
    [found, profile, wallet],
  );
  const lines = (found?.places ?? []).flatMap((place) => {
    const offer = offers.get(place.id);
    if (!offer) return [];
    const answer = found?.answers[place.id];
    const value = answer?.value ?? offer.value;
    const box = boxOf(place);
    const long = tooLong(value, box);
    return [{ place, value, long, box, sure: offer.sure, chosen: (answer?.chosen ?? offer.sure) && !long && value.trim() !== '' }];
  });
  const values = new Map(lines.filter((line) => line.chosen).map((line) => [line.place.id, line.value]));

  if (!ready) return null;

  const change = (next: Partial<Looked>) =>
    setFound((now) => {
      if (!now) return now;
      const changed = { ...now, ...next };
      remember(changed);
      return changed;
    });
  const answer = (id: string, next: Answer) => found && change({ answers: { ...found.answers, [id]: { ...found.answers[id], ...next } } });
  const choose = (place: Proposal) => {
    setSelected(place.id);
    if (embedRegistry) showPagePoint(embedRegistry, place.page, place.rect[0], Math.max(0, place.rect[1] - 40));
  };
  const remove = (id: string) => {
    if (found) change({ places: found.places.filter((place) => place.id !== id) });
    setSelected((now) => (now === id ? null : now));
  };

  const apply = async () => {
    if (!found || found.places.length === 0) return;
    setBusy(true);
    setFailed(null);
    try {
      const from = await services.readFile();
      if (!from) return;
      const made = await withFields(client, from, documentPassword, found.places, values);
      await services.replaceFile(made, from);
      setDone({ document: documentId, filled: values.size, places: found.places.length });
    } catch (error) {
      console.warn('[blanks] the places could not be filled in:', error);
      setFailed('blanks.notFilled');
    } finally {
      setBusy(false);
    }
  };

  const title = (
    <h4>
      <Icon of={ScanSearch} size={14} />
      {t('blanks.title')}
    </h4>
  );
  const overlay = (places: readonly Proposal[], locked: boolean) =>
    embedRegistry &&
    embedShowing &&
    !handOnPage && (
      <ProposalOverlay
        registry={embedRegistry}
        proposals={places}
        selected={selected}
        values={values}
        locked={locked}
        onSelect={setSelected}
        onChange={(id, rect) => found && change({ places: found.places.map((place) => (place.id === id ? { ...place, rect } : place)) })}
        onRemove={remove}
      />
    );

  if (done && done.document === documentId && !flat) {
    return (
      <div className="scan-blanks" role="group" aria-label={t('blanks.title')} data-state="done">
        {title}
        <p className="tool-panel-note" role="status">
          {done.filled > 0 ? t('blanks.done', { count: done.filled }) : t('blanks.doneEmpty', { count: done.places })}
        </p>
        <div className="tool-actions">
          <IconButton
            label={t('edit.undo')}
            icon={<Icon of={Undo2} mirror />}
            showLabel
            onClick={() => {
              setDone(null);
              services.viewCommand('undo');
            }}
          />
        </div>
      </div>
    );
  }
  if (!flat) return null;

  if (progress) {
    return (
      <div className="scan-blanks" role="group" aria-label={t('blanks.title')} data-state="looking">
        {title}
        <p className="tool-panel-note" role="status">
          {progress.kind === 'looking' ? t('blanks.looking') : t('blanks.reading', { page: progress.page, of: progress.of })}
        </p>
        {progress.kind === 'reading' && overlay(progress.places, true)}
      </div>
    );
  }
  const turned = found && found.turned.length > 0 ? t('blanks.turned', { page: found.turned[0]! + 1 }) : '';
  if (!found || found.places.length === 0) {
    if (!found && !failed) return null;
    return (
      <>
        {failed && (
          <p className="tool-panel-note" role="status">
            {t(failed)}
          </p>
        )}
        <p className="tool-panel-note" role="note">
          {found && found.turned.length > 0 ? turned : t('tool.fillSign.noFields')}
        </p>
      </>
    );
  }
  if (found.away) {
    return (
      <div className="scan-blanks" role="group" aria-label={t('blanks.title')} data-state="away">
        <p className="tool-panel-note" role="note">
          {t('tool.fillSign.noFields')}
        </p>
        <div className="tool-actions">
          <IconButton label={t('blanks.show')} icon={<Icon of={ScanSearch} />} showLabel onClick={() => change({ away: false })} />
        </div>
      </div>
    );
  }

  const chosenPlace = found.places.find((place) => place.id === selected);
  const rest = found.places.length - values.size;
  return (
    <div className="scan-blanks" role="group" aria-label={t('blanks.title')} data-state="found">
      {title}
      <p className="tool-panel-note" role="status">
        {t('blanks.found', { count: found.places.length })}
        {found.only !== null && ` ${t('blanks.only', { count: found.only })}`}
        {found.turned.length > 0 && ` ${turned}`}
      </p>
      {wallet && wallet.profiles.length > 1 && profile && (
        <label className="field">
          <span>{t('wallet.useProfile')}</span>
          <select className="text-input" value={profile.id} onChange={(event) => setProfileId(event.target.value)}>
            {wallet.profiles.map((one) => (
              <option key={one.id} value={one.id}>
                {one.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {profile && !profileHasDetails(profile) && (
        <>
          <p className="tool-panel-note">{t('blanks.noDetails')}</p>
          <div className="tool-actions">
            <IconButton
              label={t('ai.fill.editProfile')}
              icon={<Icon of={WalletIcon} />}
              showLabel
              onClick={() => openSettingsAt('wallet', () => dispatch({ type: 'DIALOG', dialog: 'settings' }))}
            />
          </div>
        </>
      )}
      {lines.length > 0 && profile && (
        <>
          <p className="tool-panel-note">{t('blanks.offer', { name: profile.name })}</p>
          <ul className="ai-review-list" aria-label={t('ai.fill.list')}>
            {lines.map(({ place, value, long, box, sure, chosen }) => (
              <li key={place.id} className={`ai-fill-row${place.id === selected ? ' is-selected' : ''}`}>
                <label className="ai-pick">
                  <input
                    type="checkbox"
                    checked={chosen}
                    disabled={busy || long || value.trim() === ''}
                    onChange={() => {
                      answer(place.id, { chosen: !chosen });
                      choose(place);
                    }}
                  />
                  <span dir="auto">{place.tooltip || place.name}</span>
                </label>
                <input
                  className="text-input"
                  dir="auto"
                  disabled={busy}
                  aria-label={t('ai.fill.valueFor', { field: place.tooltip || place.name })}
                  value={value}
                  onChange={(event) => answer(place.id, { value: event.target.value, chosen: true })}
                  onBlur={() => answer(place.id, { value: fitted(value, box) })}
                  onFocus={() => choose(place)}
                />
                {long ? (
                  <p className="wallet-fill-long">{t('wallet.fill.tooLong', { count: box.maxLength ?? 0 })}</p>
                ) : (
                  !sure && !chosen && <p className="wallet-fill-long">{t('blanks.check')}</p>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {values.size > 0 && rest > 0 && <p className="tool-panel-note">{t('blanks.rest', { count: rest })}</p>}
      {chosenPlace && (
        <div className="tool-actions">
          <IconButton label={t('forms.proposal.remove', { name: chosenPlace.name })} icon={<Icon of={Trash2} />} showLabel disabled={busy} onClick={() => remove(chosenPlace.id)} />
        </div>
      )}
      {failed && (
        <p className="field-error" role="alert">
          {t(failed)}
        </p>
      )}
      <div className="tool-actions">
        <IconButton
          label={values.size > 0 ? t('blanks.apply', { count: values.size }) : t('blanks.applyEmpty')}
          icon={<Icon of={values.size > 0 ? PenLine : TextCursorInput} />}
          showLabel
          variant="primary"
          disabled={busy}
          onClick={() => void apply()}
        />
        <IconButton label={t('blanks.notNow')} icon={<Icon of={X} />} showLabel disabled={busy} onClick={() => change({ away: true })} />
      </div>
      {overlay(found.places, busy)}
    </div>
  );
}
