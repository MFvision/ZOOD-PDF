import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Ban, Check, PenLine, Sparkles, X } from 'lucide-react';
import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { Icon } from '../../components/Icon';
import { IconButton } from '../../components/IconButton';
import { own } from '../../core/own';
import { watchHandOnPage } from '../../embed/markKeys';
import { formScope, pagesOnScreen, viewportBox, watchCommits, watchFocus, watchView } from '../../forms/embedForms';
import { useFormRuntime } from '../../forms/FormRuntime';
import type { FormModel } from '../../forms/formTypes';
import type { TKey } from '../../i18n/messages';
import { useI18n } from '../../i18n/useT';
import { useAppDispatch, useAppState, useServices } from '../../state/AppContext';
import { readFillFields } from '../extras/formFill';
import type { FillField } from '../extras/formFill';
import { lessonsFromForm, shown, suggestionsFor, withLessons, withNever } from './learn';
import type { Lesson, TypedField } from './learn';
import { watchFound } from './learnQueue';
import { fitted, tooLong } from './fit';
import type { Box } from './fit';
import { proposeFill, targetWords } from './wallet';
import type { Proposal, Wallet } from './wallet';
import { saveWallet, useWallet } from './walletState';
import './wallet.css';

/** How long after the last field is left before the card asks: the person has stopped typing. */
const QUIET_MS = 1200;
/** How long the filled fields stay marked. */
const MARK_MS = 9000;

interface Offer {
  /** The document it is for: another tab never shows it. */
  document: number;
  lines: (Proposal & { label: string; chosen: boolean; box?: Box })[];
}

interface Asking {
  document: number | null;
  from: 'form' | 'chat' | 'documents';
  file?: string;
  lines: (Lesson & { chosen: boolean })[];
}

const FROM: Record<Asking['from'], TKey> = { form: 'learn.from.form', chat: 'learn.from.chat', documents: 'learn.from.documents' };

interface Suggest {
  input: HTMLInputElement | HTMLTextAreaElement;
  values: string[];
  box: DOMRect;
}

/** Types `value` into a field of the page as the person would: the view hears it as typing. */
function typeInto(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  input.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
}

/**
 * ZOOD learns who the person is, and uses it — one small card over the page:
 *
 * - A form opens that My details can fill: "Fill N fields from My details",
 *   with what goes where; pressed, the fields are filled and marked.
 * - The person typed into a form: "Remember these for next time?", each value
 *   with the detail it would be kept as, ticked when that is sure. Save keeps
 *   the ticked ones; Not now keeps nothing; a line's "never" stops it being
 *   asked for that field again.
 * - An empty field takes the focus: what was typed there before is offered
 *   under it, as a browser does.
 *
 * Nothing is kept without Save, nothing leaves the device, and no model is
 * asked. A password, a payment card or a signature is never offered
 * (`learn.ts`).
 */
export function LearnCard() {
  const { t, lang } = useI18n();
  const services = useServices();
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { model } = useFormRuntime();
  const wallet = useWallet(t('wallet.me'));
  const { client, documentBytes, documentPassword, embedRegistry, embedShowing } = services;
  const documentId = state.document?.id ?? null;

  const [profileId, setProfileId] = useState<string | null>(null);
  const profile = wallet ? (wallet.profiles.find((one) => one.id === profileId) ?? wallet.profiles[0]!) : null;

  // The form's text fields with the words beside each, read once for these bytes.
  const [read, setRead] = useState<{ bytes: ArrayBuffer; fields: FillField[] } | null>(null);
  const fields = read && read.bytes === documentBytes ? read.fields : null;
  const fillable = model !== null && model.fields.some((field) => field.type === 'text' && !field.readOnly);
  useEffect(() => {
    if (!documentBytes || !fillable) return;
    let cancelled = false;
    readFillFields(client, documentBytes.slice(0), documentPassword).then(
      (list) => {
        if (!cancelled) setRead({ bytes: documentBytes, fields: list });
      },
      () => {
        /* a form that cannot be read teaches nothing and is offered nothing */
      },
    );
    return () => {
      cancelled = true;
    };
  }, [client, documentBytes, documentPassword, fillable]);

  const walletRef = useRef<Wallet | null>(wallet);
  const profileRef = useRef(profile);
  useEffect(() => {
    walletRef.current = wallet;
    profileRef.current = profile;
  });

  /* ------------------------------------------------- fill without typing */

  const [offer, setOffer] = useState<Offer | null>(null);
  // Documents whose offer was answered: it is made once.
  const offered = useRef(new Set<number>());
  const [marked, setMarked] = useState<{ document: number; names: string[] } | null>(null);
  const [done, setDone] = useState<{ document: number; count: number } | null>(null);

  useEffect(() => {
    if (!fields || !profile || !wallet || documentId === null || !embedRegistry || !embedShowing) return;
    if (offered.current.has(documentId)) return;
    const live = formScope(embedRegistry)?.getFormValues() ?? {};
    const lines = proposeFill(
      fields.map((field) => ({ ...field, current: own(live, field.name) ?? field.current })),
      profile,
      wallet.labels,
    );
    const labelOf = (name: string) => fields.find((field) => field.name === name)?.label || name;
    const boxOf = (name: string) => fields.find((field) => field.name === name);
    // A value too long for its field is shown with the rest, never ticked: cut, it would be another number.
    const listed = lines.map((line) => ({ ...line, label: labelOf(line.field), box: boxOf(line.field), chosen: !line.asked && !tooLong(line.value, boxOf(line.field)) }));
    // Only fields that may be somebody else's: nothing to offer unasked (Fill & sign › My details still shows them).
    setOffer(listed.some((line) => !line.asked) ? { document: documentId, lines: listed } : null);
  }, [fields, profile, wallet, documentId, embedRegistry, embedShowing]);

  const fill = async () => {
    if (!offer || !embedRegistry) return;
    const scope = formScope(embedRegistry);
    if (!scope) return;
    const live = scope.getFormValues();
    // A field typed into since the offer was made keeps what was typed.
    const chosen = offer.lines.filter((line) => line.chosen && !(own(live, line.field) ?? '').trim());
    offered.current.add(offer.document);
    setOffer(null);
    if (chosen.length === 0) return;
    try {
      await scope.setFormValues(Object.fromEntries(chosen.map((line) => [line.field, line.value]))).toPromise();
      setMarked({ document: offer.document, names: chosen.map((line) => line.field) });
      setDone({ document: offer.document, count: chosen.length });
    } catch {
      dispatch({ type: 'TOAST', key: 'wallet.fill.failed' });
    }
  };
  const notNowFill = () => {
    if (offer) offered.current.add(offer.document);
    setOffer(null);
  };
  useEffect(() => {
    if (!marked) return;
    const timer = window.setTimeout(() => {
      setMarked(null);
      setDone(null);
    }, MARK_MS);
    return () => window.clearTimeout(timer);
  }, [marked]);

  /* ------------------------------------------------- learn from filling */

  const [asking, setAsking] = useState<Asking | null>(null);
  const [suggest, setSuggest] = useState<Suggest | null>(null);
  // What the person typed in this document, by field: only what they typed is ever offered.
  const typed = useRef(new Map<string, TypedField>());
  const typedFor = useRef<number | null>(null);
  // Lines answered "not now": not asked again while the app is open.
  const later = useRef(new Set<string>());
  const fieldsRef = useRef<FillField[] | null>(fields);
  useEffect(() => {
    fieldsRef.current = fields;
  });
  useEffect(() => {
    if (typedFor.current !== documentId) {
      typed.current = new Map();
      typedFor.current = documentId;
      setAsking((now) => (now && now.from === 'form' ? null : now));
      setSuggest(null);
    }
  }, [documentId]);

  const look = useCallback(() => {
    const w = walletRef.current;
    const p = profileRef.current;
    if (!w || !p || documentId === null || typed.current.size === 0) return;
    // Learning switched off in My details: nothing is asked.
    if (!w.learnOn) return setAsking((now) => (now && now.from === 'form' ? null : now));
    const live = embedRegistry ? (formScope(embedRegistry)?.getFormValues() ?? null) : null;
    const kept = [...typed.current.values()].filter((field) => {
      // A value the form refused, or one taken back, is not what the field holds.
      const now = own(live, field.name);
      return now === undefined || now.trim() === field.value.trim();
    });
    const lessons = lessonsFromForm(kept, p, w).filter((lesson) => !later.current.has(`${lesson.key}|${lesson.value}`));
    setAsking((now) => {
      if (now && now.from !== 'form') return now;
      if (lessons.length === 0) return null;
      const was = new Map((now?.lines ?? []).map((line) => [`${line.id}|${line.value}`, line.chosen]));
      return { document: documentId, from: 'form', lines: lessons.map((lesson) => ({ ...lesson, chosen: was.get(`${lesson.id}|${lesson.value}`) ?? lesson.confident })) };
    });
  }, [documentId, embedRegistry]);

  useEffect(() => {
    if (!embedRegistry || !embedShowing || !fields) return;
    let timer = 0;
    const soon = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        // Still in the form, on the way to the next field: ask once they have left it.
        if (inFormField()) soon();
        else look();
      }, QUIET_MS);
    };
    const offCommits = watchCommits((name, value) => {
      if (value === undefined) return;
      const field = fieldsRef.current?.find((one) => one.name === name);
      if (!field) return;
      const text = value.trim();
      if (text && text !== field.current.trim()) typed.current.set(name, { name, label: field.label, tooltip: field.tooltip, datePattern: field.datePattern, maxLength: field.maxLength, asked: field.asked, value: text });
      else typed.current.delete(name);
      setMarked(null);
      soon();
    });
    const offFocus = watchFocus((input) => {
      const w = walletRef.current;
      const p = profileRef.current;
      const field = input ? fieldsRef.current?.find((one) => one.name === input.name) : undefined;
      if (!input || !field || !w || !p || input.value.trim() !== '' || input.readOnly) return setSuggest(null);
      const values = suggestionsFor({ name: field.name, label: field.label, tooltip: field.tooltip }, p, w)
        .map((value) => fitted(value, field))
        .filter((value) => !tooLong(value, field));
      setSuggest(values.length > 0 ? { input, values, box: input.getBoundingClientRect() } : null);
    });
    return () => {
      window.clearTimeout(timer);
      offCommits();
      offFocus();
    };
  }, [embedRegistry, embedShowing, fields, look]);

  // Saved with the cursor still in the last field: what it holds counts as typed.
  const edited = services.liveEdited;
  const wasEdited = useRef(edited);
  useEffect(() => {
    if (wasEdited.current && !edited) look();
    wasEdited.current = edited;
  }, [edited, look]);

  // Details from the chat or from documents take the card when no form is asking.
  useEffect(
    () =>
      watchFound((found) =>
        setAsking({ document: null, from: found.from, file: found.file, lines: found.lessons.map((lesson) => ({ ...lesson, chosen: lesson.confident })) }),
      ),
    [],
  );

  const save = async () => {
    if (!asking || !wallet || !profile) return;
    const chosen = asking.lines.filter((line) => line.chosen);
    if (chosen.length === 0) return;
    try {
      await saveWallet(withLessons(wallet, profile.id, chosen));
      for (const line of asking.lines) later.current.add(`${line.key}|${line.value}`);
      setAsking(null);
      dispatch({ type: 'TOAST', key: 'learn.saved' });
    } catch {
      dispatch({ type: 'TOAST', key: 'profile.failed' });
    }
  };
  const notNow = () => {
    for (const line of asking?.lines ?? []) later.current.add(`${line.key}|${line.value}`);
    setAsking(null);
  };
  const never = async (line: Lesson) => {
    if (!wallet) return;
    later.current.add(`${line.key}|${line.value}`);
    setAsking((now) => {
      if (!now) return now;
      const lines = now.lines.filter((one) => one.id !== line.id);
      return lines.length > 0 ? { ...now, lines } : null;
    });
    try {
      await saveWallet(withNever(wallet, line.key));
    } catch {
      dispatch({ type: 'TOAST', key: 'profile.failed' });
    }
  };

  // The card lay over the foot of the page, where a form is signed, and took
  // the click that was to put the signature there. It steps aside while the
  // person's hand is on the page, keeps its lines, and comes back after.
  const [handOnPage, setHandOnPage] = useState(false);
  useEffect(() => {
    if (!embedRegistry || !embedShowing) return;
    const stop = watchHandOnPage(embedRegistry, setHandOnPage);
    return () => {
      stop();
      setHandOnPage(false);
    };
  }, [embedRegistry, embedShowing]);

  const host = typeof document === 'undefined' ? null : document.querySelector<HTMLElement>('.shell-main');
  if (!host || !wallet || !profile) return null;
  const here = (id: number | null) => id === null || (id === documentId && embedShowing);
  const showOffer = !handOnPage && offer && here(offer.document) ? offer : null;
  const showAsking = !handOnPage && !showOffer && asking && here(asking.document) ? asking : null;
  const showDone = !showOffer && !showAsking && done && here(done.document) ? done : null;
  const offerCount = showOffer?.lines.filter((line) => line.chosen).length ?? 0;
  const askCount = showAsking?.lines.filter((line) => line.chosen).length ?? 0;

  const profilePicker = wallet.profiles.length > 1 && (
    <label className="learn-card-profile">
      <span>{t('wallet.useProfile')}</span>
      <select className="text-input" value={profile.id} onChange={(event) => setProfileId(event.target.value)}>
        {wallet.profiles.map((one) => (
          <option key={one.id} value={one.id}>
            {one.name}
          </option>
        ))}
      </select>
    </label>
  );

  return createPortal(
    <>
      {marked && embedRegistry && model && here(marked.document) && <FilledMarks registry={embedRegistry} model={model} names={marked.names} />}
      {suggest && embedShowing && (
        <ul className="learn-suggest" role="listbox" aria-label={t('learn.suggest')} style={suggestPlace(suggest.box, host)}>
          {suggest.values.map((value) => (
            <li key={value} role="option" aria-selected="false">
              <button
                type="button"
                dir="auto"
                // The field keeps the focus: pressing here must not commit it empty first.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  typeInto(suggest.input, value);
                  setSuggest(null);
                }}
              >
                {value}
              </button>
            </li>
          ))}
        </ul>
      )}
      {showOffer && (
        <section className="learn-card learn-card-fill" role="region" aria-label={t('learn.fill.title')}>
          <header>
            <Icon of={Sparkles} size={16} />
            <h4>{t('learn.fill.offer', { count: offerCount })}</h4>
          </header>
          {profilePicker}
          <ul className="learn-card-list" aria-label={t('ai.fill.list')}>
            {showOffer.lines.map((line) => (
              <li key={line.field}>
                <label className="learn-card-row">
                  <input
                    type="checkbox"
                    checked={line.chosen}
                    disabled={tooLong(line.value, line.box)}
                    onChange={() => setOffer((now) => now && { ...now, lines: now.lines.map((one) => (one.field === line.field ? { ...one, chosen: !one.chosen } : one)) })}
                  />
                  <span className="learn-card-label" dir="auto">
                    {line.label}
                  </span>
                  <bdi className="learn-card-value" dir="auto">
                    {shown(line.target, line.value)}
                  </bdi>
                </label>
                {line.asked && !line.chosen && <p className="learn-card-was">{t('blanks.check')}</p>}
                {tooLong(line.value, line.box) && <p className="learn-card-was">{t('wallet.fill.tooLong', { count: line.box?.maxLength ?? 0 })}</p>}
              </li>
            ))}
          </ul>
          <div className="tool-actions">
            <IconButton label={t('ai.fill.apply', { count: offerCount })} icon={<Icon of={PenLine} />} showLabel variant="primary" disabled={offerCount === 0} onClick={() => void fill()} />
            <IconButton label={t('learn.notNow')} icon={<Icon of={X} />} showLabel onClick={notNowFill} />
          </div>
        </section>
      )}
      {showAsking && (
        <section className="learn-card" role="region" aria-label={t('learn.title')}>
          <header>
            <Icon of={Sparkles} size={16} />
            <h4>{t('learn.title')}</h4>
          </header>
          <p className="tool-panel-note">
            {showAsking.from === 'documents' && showAsking.file ? t('learn.from.file', { file: showAsking.file }) : t(FROM[showAsking.from])}
          </p>
          {profilePicker}
          <ul className="learn-card-list" aria-label={t('wallet.learn.list')}>
            {showAsking.lines.map((line) => (
              <li key={line.id}>
                <label className="learn-card-row">
                  <input
                    type="checkbox"
                    checked={line.chosen}
                    onChange={() => setAsking((now) => now && { ...now, lines: now.lines.map((one) => (one.id === line.id ? { ...one, chosen: !one.chosen } : one)) })}
                  />
                  <span className="learn-card-label" dir="auto">
                    {line.target.startsWith('custom.') ? line.label : targetWords(line.target, lang)}
                  </span>
                  <bdi className="learn-card-value" dir="auto">
                    {line.value}
                  </bdi>
                </label>
                {line.replaces && <p className="learn-card-was">{t('learn.replaces', { value: shown(line.target, line.replaces) })}</p>}
                {showAsking.from === 'form' && line.key && (
                  <IconButton className="learn-card-never" label={t('learn.never', { field: line.label })} icon={<Icon of={Ban} size={14} />} onClick={() => void never(line)} />
                )}
              </li>
            ))}
          </ul>
          <div className="tool-actions">
            <IconButton label={t('learn.save', { count: askCount })} icon={<Icon of={Check} />} showLabel variant="primary" disabled={askCount === 0} onClick={() => void save()} />
            <IconButton label={t('learn.notNow')} icon={<Icon of={X} />} showLabel onClick={notNow} />
          </div>
          <p className="learn-card-foot">{t('learn.foot')}</p>
        </section>
      )}
      {showDone && (
        <section className="learn-card learn-card-done" role="status">
          <Icon of={Check} size={16} />
          <span>{t('learn.fill.done', { count: showDone.count })}</span>
          <IconButton
            label={t('learn.close')}
            icon={<Icon of={X} size={14} />}
            onClick={() => {
              setDone(null);
              setMarked(null);
            }}
          />
        </section>
      )}
    </>,
    host,
  );
}

/** Whether the cursor is in a field of the page. */
function inFormField(): boolean {
  const active = document.querySelector('embedpdf-container')?.shadowRoot?.activeElement;
  return (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || active instanceof HTMLSelectElement) && active.name !== '';
}

/** Under the field, within the page area. */
function suggestPlace(box: DOMRect, host: HTMLElement): { top: number; left: number; minWidth: number } {
  const origin = host.getBoundingClientRect();
  return { top: box.bottom - origin.top + 2, left: Math.max(0, box.left - origin.left), minWidth: Math.max(120, box.width) };
}

/** The fields just filled, or being asked about, outlined on the page until the person carries on. */
export function FilledMarks({ registry, model, names }: { registry: PluginRegistry; model: FormModel; names: readonly string[] }) {
  const [, setTick] = useState(0);
  useEffect(() => watchView(registry, () => setTick((n) => n + 1)), [registry]);
  const boxes = useMemo(() => model.fields.filter((field) => names.includes(field.name)).flatMap((field) => field.widgets.map((widget) => ({ name: field.name, ...widget }))), [model, names]);
  const host = document.querySelector<HTMLElement>('.shell-main');
  const view = viewportBox();
  if (!host || !view) return null;
  const origin = host.getBoundingClientRect();
  const pages = pagesOnScreen(registry);
  return (
    <div className="proposal-layer" style={{ left: view.left - origin.left, top: view.top - origin.top, width: view.width, height: view.height }}>
      {boxes.map((box, index) => {
        const page = pages.get(box.page);
        if (!page) return null;
        const s = page.box.width / page.width;
        const [x0, top, x1, bottom] = box.rect;
        return (
          <div
            key={`${box.name}.${index}`}
            className="learn-filled"
            data-filled={box.name}
            style={{ left: page.box.left - view.left + x0 * s, top: page.box.top - view.top + top * s, width: (x1 - x0) * s, height: (bottom - top) * s }}
          />
        );
      })}
    </div>
  );
}
