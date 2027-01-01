import { useEffect, useMemo, useRef, useState } from 'react';
import { CloudDownload, File, FileArchive, FileImage, FileMusic, FileText, FileVideo, Folder, Lock, X } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import '../styles/tokens.css';
import '../styles/looks.css';
import '../styles/looks/premium.css';
import '../styles/appearance.css';
import '../styles/fonts.css';
import '../styles/base.css';
import '../styles/components.css';
import './peek.css';
import { Icon } from '../components/Icon';
import { IconButton } from '../components/IconButton';
import { ZoodMark } from '../components/ZoodMark';
import { getSharedCoreClient } from '../core/client';
import type { CoreClient, RemoteDocument } from '../core/client';
import { onlyLogged } from '../core/failures';
import { PEEK_HIDE_EVENT, PEEK_SHOW_EVENT, onHostEvent, peekClose, peekCurrent, peekOpen, peekPicture, quickNote, readBatchFile, toPeekView } from '../core/host-tauri';
import type { PeekView } from '../core/host-tauri';
import { DEFAULT_CREATE_OPTIONS, createPdf } from '../create/createPdf';
import { appCreateEnvironment } from '../create/environment';
import { decodeText } from '../create/text';
import { I18nProvider } from '../i18n/I18nProvider';
import { useI18n } from '../i18n/useT';
import type { TKey } from '../i18n/messages';
import { applyAppearance } from '../settings/SettingsEffects';
import { defaultLook, readPreferences } from '../state/preferences';
import { useSettings } from '../state/settings';
import { MAX_SHOWN_BYTES, MAX_TEXT_LETTERS, archiveEntries, extensionOf, kindByName, mediaType, peekKind, pictureType, sizeWords } from './kind';
import type { ArchiveEntry, PeekKind } from './kind';
import { isContainer, legacyOfficePage } from './legacy';

/**
 * Quick View's window (`src-tauri/src/quick_view/`): Space on a file in File
 * Explorer shows it here. A PDF's pages are drawn by the core; Office files,
 * web pages, Markdown and tables are made into pages by Create PDF, in
 * memory only; pictures, sound and film are the web view's; a zip shows its
 * list; text shows as text. Anything else shows its name, size and date.
 *
 * The window never has the keyboard: File Explorer keeps it, the host sees
 * Space, Esc and the arrow keys, and tells this page which file to show.
 * Nothing is written and nothing leaves the computer.
 */

/** Pages laid out at most; a longer document says how many more it has. */
const MAX_PAGES = 200;
/** The widest a page is drawn, in CSS pixels. */
const PAGE_WIDTH = 860;

type Card = 'folder' | 'online' | 'large' | 'locked' | 'lockedOffice' | 'unknown' | 'failed' | 'gone';

type Shown =
  | { state: 'loading' }
  /** `wordsOnly`: an old Office file, shown without its pictures and layout. */
  | { state: 'pages'; doc: RemoteDocument; made: boolean; wordsOnly?: boolean }
  /** `ofWindows`: not the file itself but the picture Windows keeps of it. */
  | { state: 'picture'; url: string; ofWindows?: boolean }
  | { state: 'text'; text: string; cut: boolean }
  | { state: 'media'; kind: 'video' | 'sound'; url: string }
  | { state: 'archive'; entries: ArchiveEntry[]; more: number }
  | { state: 'card'; why: Card; kind: PeekKind | 'folder' };

const KIND_ICON: Record<PeekKind | 'folder', LucideIcon> = {
  pdf: FileText,
  picture: FileImage,
  document: FileText,
  text: FileText,
  video: FileVideo,
  sound: FileMusic,
  archive: FileArchive,
  other: File,
  folder: Folder,
};

const KIND_WORD: Record<PeekKind | 'folder', TKey> = {
  pdf: 'peek.kind.pdf',
  picture: 'peek.kind.picture',
  document: 'peek.kind.document',
  text: 'peek.kind.text',
  video: 'peek.kind.video',
  sound: 'peek.kind.sound',
  archive: 'peek.kind.archive',
  other: 'peek.kind.other',
  folder: 'peek.kind.folder',
};

const CARD_WORD: Record<Card, TKey> = {
  folder: 'peek.card.folder',
  online: 'peek.card.online',
  large: 'peek.card.large',
  locked: 'peek.card.locked',
  lockedOffice: 'peek.card.lockedOffice',
  unknown: 'peek.card.unknown',
  failed: 'peek.card.failed',
  gone: 'peek.card.gone',
};

const isPasswordError = (error: unknown) => String((error as { code?: string })?.code ?? error).includes('E_PASSWORD');

/** The last line sent to the log since the window opened. */
let noted = '';

/**
 * Tells the host's log what is on the screen, once it is: "shows a picture",
 * never a file's name. It is how a "nothing appears" report is read, and how
 * the check on a real Windows desktop (`scripts/ci/peek-check.ps1`) knows
 * the file was drawn. A held arrow key over files of one kind is one line.
 */
function noteShown(what: string): void {
  if (what === noted) return;
  noted = what;
  void quickNote(`shows ${what}`).catch(onlyLogged('the log line of what Quick View shows'));
}

/** One page, drawn when it comes near the part of the window in view. */
function Page({ doc, index, width, height, onDrawn }: { doc: RemoteDocument; index: number; width: number; height: number; onDrawn?: () => void }) {
  const frame = useRef<HTMLLIElement | null>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const drawn = useRef(onDrawn);
  const [near, setNear] = useState(index < 2 || typeof IntersectionObserver !== 'function');

  useEffect(() => {
    const element = frame.current;
    if (!element || near) return;
    const watcher = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setNear(true);
      },
      { rootMargin: '600px 0px' },
    );
    watcher.observe(element);
    return () => watcher.disconnect();
  }, [near]);

  useEffect(() => {
    if (!near) return;
    let cancelled = false;
    const scale = Math.min(3, (PAGE_WIDTH * Math.min(2, globalThis.devicePixelRatio || 1)) / Math.max(1, width));
    void doc
      .render_page(index, scale)
      .then((page) => {
        const element = canvas.current;
        if (cancelled || !element) return;
        element.width = page.width;
        element.height = page.height;
        element.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(page.rgba), page.width, page.height), 0, 0);
        element.dataset.drawn = 'true';
        drawn.current?.();
      })
      // Often a file already left: its pages are given back while one is being drawn.
      .catch(onlyLogged(`drawing page ${index + 1} in Quick View`));
    return () => {
      cancelled = true;
    };
  }, [doc, index, near, width]);

  return (
    <li ref={frame} className="peek-page" style={{ aspectRatio: `${Math.max(1, width)} / ${Math.max(1, height)}` }}>
      <canvas ref={canvas} aria-hidden="true" />
    </li>
  );
}

function Pages({ doc, onDrawn }: { doc: RemoteDocument; onDrawn: () => void }) {
  const { t } = useI18n();
  const shown = Math.min(doc.pageCount, MAX_PAGES);
  return (
    <>
      <ol className="peek-pages" aria-label={t('peek.pages', { count: doc.pageCount })}>
        {Array.from({ length: shown }, (_, index) => {
          const [width, height] = doc.pageSizes[index] ?? [612, 792];
          return <Page key={index} doc={doc} index={index} width={width} height={height} onDrawn={index === 0 ? onDrawn : undefined} />;
        })}
      </ol>
      {doc.pageCount > shown ? <p className="peek-more">{t('peek.morePages', { count: doc.pageCount - shown })}</p> : null}
    </>
  );
}

/** Reads `view`'s file and decides how to show it. Throws nothing: what cannot be shown is a card. */
async function load(view: PeekView, client: CoreClient, readOnline: boolean): Promise<Shown> {
  if (view.folder) return { state: 'card', why: 'folder', kind: 'folder' };
  const guess = guessByName(view.name);
  if (view.onlineOnly && !readOnline) return { state: 'card', why: 'online', kind: guess ?? 'other' };
  if (view.size > MAX_SHOWN_BYTES) return { state: 'card', why: 'large', kind: guess ?? 'other' };
  let buffer: ArrayBuffer;
  try {
    buffer = await readBatchFile(view.path);
  } catch {
    return { state: 'card', why: 'gone', kind: guess ?? 'other' };
  }
  const bytes = new Uint8Array(buffer);
  const kind = peekKind(view.name, bytes);
  try {
    switch (kind) {
      case 'pdf': {
        // The core takes the buffer it is given where it runs in a worker.
        const doc = await client.open(client.takesBuffers ? buffer.slice(0) : buffer);
        return { state: 'pages', doc, made: false };
      }
      case 'document': {
        if (isContainer(bytes)) {
          const words = new TextEncoder().encode(legacyOfficePage(bytes));
          const made = await createPdf([{ name: 'old-office.html', bytes: words.buffer }], DEFAULT_CREATE_OPTIONS, appCreateEnvironment(client));
          return { state: 'pages', doc: await client.open(made.bytes), made: true, wordsOnly: true };
        }
        const made = await createPdf([{ name: view.name, bytes: buffer }], DEFAULT_CREATE_OPTIONS, appCreateEnvironment(client));
        return { state: 'pages', doc: await client.open(made.bytes), made: true };
      }
      case 'picture':
        return { state: 'picture', url: URL.createObjectURL(new Blob([buffer], { type: pictureType(view.name, bytes) })) };
      case 'video':
      case 'sound':
        return { state: 'media', kind, url: URL.createObjectURL(new Blob([buffer], { type: mediaType(view.name) })) };
      case 'text': {
        const text = decodeText(bytes.subarray(0, MAX_TEXT_LETTERS * 4));
        return { state: 'text', text: text.slice(0, MAX_TEXT_LETTERS), cut: text.length > MAX_TEXT_LETTERS || bytes.length > MAX_TEXT_LETTERS * 4 };
      }
      case 'archive': {
        const listed = archiveEntries(bytes);
        return listed ? { state: 'archive', ...listed } : { state: 'card', why: 'unknown', kind };
      }
      default:
        return { state: 'card', why: 'unknown', kind };
    }
  } catch (error) {
    return { state: 'card', why: isPasswordError(error) ? (kind === 'pdf' ? 'locked' : 'lockedOffice') : 'failed', kind };
  }
}

/**
 * What `load` found, or, for a file nothing here can show (an iPhone photo,
 * a Photoshop file, a drawing), the picture Windows makes of it with the
 * programs this computer has: the same one File Explorer shows as its icon.
 */
async function loadOrPicture(view: PeekView, client: CoreClient, readOnline: boolean): Promise<Shown> {
  const shown = await load(view, client, readOnline);
  if (shown.state !== 'card' || (shown.why !== 'unknown' && shown.why !== 'failed')) return shown;
  const picture = await peekPicture(view.path).catch(onlyLogged("Windows' picture of the file"));
  return picture ? { state: 'picture', url: URL.createObjectURL(picture), ofWindows: true } : shown;
}

/** What a file not read yet is taken for, by its name alone. */
function guessByName(name: string): PeekKind | null {
  return kindByName(name) ?? (extensionOf(name) === 'pdf' ? 'pdf' : null);
}

function release(shown: Shown): void {
  if (shown.state === 'pages') void shown.doc.free();
  if (shown.state === 'picture' || shown.state === 'media') URL.revokeObjectURL(shown.url);
}

function PeekWindow() {
  const { t, lang } = useI18n();
  const settings = useSettings();
  const client = useMemo(() => getSharedCoreClient(), []);
  const [view, setView] = useState<PeekView | null>(null);
  /** What was read, and for which file (`key` below): a result for an earlier file is never shown. */
  const [result, setResult] = useState<{ key: string; shown: Shown } | null>(null);
  /** The cloud file the person asked to see anyway (its path). */
  const [readOnline, setReadOnline] = useState<string | null>(null);
  /** The film or sound the web view could not play (its `key`). */
  const [unplayableKey, setUnplayableKey] = useState<string | null>(null);

  // The look, light or dark, that the main window has chosen.
  useEffect(() => {
    const apply = () => {
      const root = document.documentElement;
      const { theme, look } = readPreferences();
      if (theme && theme !== 'system') root.dataset.theme = theme;
      else delete root.dataset.theme;
      const chosen = look ?? defaultLook();
      if (chosen !== 'glass') root.dataset.look = chosen;
      else delete root.dataset.look;
      applyAppearance(root, settings);
    };
    apply();
    window.addEventListener('storage', apply);
    return () => window.removeEventListener('storage', apply);
  }, [settings]);

  // The file to show: asked for once, then as the host says.
  useEffect(() => {
    let live = true;
    const offShow = onHostEvent<unknown>(PEEK_SHOW_EVENT, (payload) => {
      const next = toPeekView(payload);
      if (next) setView(next);
    });
    const offHide = onHostEvent<unknown>(PEEK_HIDE_EVENT, () => {
      noted = '';
      setView(null);
    });
    void peekCurrent()
      .then((current) => {
        if (live && current) setView((already) => already ?? current);
      })
      .catch(onlyLogged('asking which file to show'));
    return () => {
      live = false;
      offShow();
      offHide();
    };
  }, []);

  const path = view?.path ?? null;
  const allowOnline = readOnline !== null && readOnline === path;
  // Stands for the file: the same file told again is not read again.
  const key = view ? `${view.path}\n${view.size}\n${view.modified ?? ''}\n${allowOnline ? 'online' : ''}` : '';
  const latest = useRef<PeekView | null>(null);
  useEffect(() => {
    latest.current = view;
  }, [view]);

  useEffect(() => {
    const file = latest.current;
    if (!key || !file) return;
    let cancelled = false;
    let loaded: Shown | null = null;
    void loadOrPicture(file, client, allowOnline).then((shown) => {
      if (cancelled) return release(shown);
      loaded = shown;
      setResult({ key, shown });
    });
    return () => {
      cancelled = true;
      if (loaded) release(loaded);
    };
  }, [key, client, allowOnline]);

  const shown = useMemo<Shown>(() => (result && result.key === key ? result.shown : { state: 'loading' }), [result, key]);
  const unplayable = unplayableKey === key;

  // Pages are noted when the first one is drawn (`Pages`).
  useEffect(() => {
    if (shown.state === 'loading' || shown.state === 'pages') return;
    noteShown(shown.state === 'card' ? `a card (${shown.why})` : shown.state === 'media' ? shown.kind : shown.state);
  }, [shown]);

  useEffect(() => {
    document.title = view ? view.name : t('peek.title');
  }, [view, t]);

  if (!view) return <main className="peek" data-empty="true" />;

  const kind: PeekKind | 'folder' =
    shown.state === 'card'
      ? shown.kind
      : shown.state === 'pages'
        ? shown.made
          ? 'document'
          : 'pdf'
        : shown.state === 'media'
          ? shown.kind
          : shown.state === 'loading'
            ? (guessByName(view.name) ?? 'other')
            : shown.state;
  const date = view.modified ? new Date(view.modified * 1000).toLocaleDateString(lang === 'ar' ? 'ar-SA-u-ca-gregory' : 'en-GB', { year: 'numeric', month: 'short', day: 'numeric' }) : null;
  const details = [
    shown.state === 'loading' ? null : t(KIND_WORD[kind]),
    view.folder ? (view.items === null ? null : t('peek.items', { count: view.items })) : sizeWords(view.size, lang),
    shown.state === 'pages' && !shown.made ? t('peek.pages', { count: shown.doc.pageCount }) : null,
    date,
  ].filter(Boolean);
  const failedMedia = shown.state === 'media' && unplayable;
  const card: { why: Card; kind: PeekKind | 'folder' } | null = shown.state === 'card' ? shown : failedMedia ? { why: 'unknown', kind } : null;
  // What ZOOD can do with it next: open a PDF, or make one of what it can turn into a PDF.
  const next: 'editor' | 'topdf' | null =
    (shown.state === 'pages' && !shown.made) || (shown.state === 'card' && shown.why === 'locked')
      ? 'editor'
      : (shown.state === 'pages' && shown.made && !shown.wordsOnly) || (shown.state === 'picture' && !shown.ofWindows)
        ? 'topdf'
        : null;

  return (
    <main className="peek" data-state={card ? 'card' : shown.state} data-kind={kind}>
      <header className="peek-head" data-tauri-drag-region>
        <span className="peek-icon" aria-hidden="true">
          <Icon of={KIND_ICON[kind]} size={20} />
        </span>
        <div className="peek-name" data-tauri-drag-region>
          <h1 title={view.name}>
            <bdi>{view.name}</bdi>
          </h1>
          <p>
            {details.join(' · ')}
            {view.selected > 1 ? <span className="peek-selected">{t('peek.selected', { count: view.selected - 1 })}</span> : null}
          </p>
        </div>
        {next ? (
          <IconButton
            label={t(next === 'editor' ? 'peek.openInZood' : 'peek.makePdf')}
            icon={<ZoodMark size={16} />}
            showLabel
            variant="primary"
            onClick={() =>
              void peekOpen(next).catch((error: unknown) => {
                onlyLogged('opening the file from Quick View')(error);
                setResult({ key, shown: { state: 'card', why: String(error).includes('E_NOT_FOUND') ? 'gone' : 'failed', kind } });
              })
            }
          />
        ) : null}
        <IconButton label={t('peek.close')} icon={<Icon of={X} />} onClick={() => void peekClose().catch(onlyLogged('closing Quick View'))} />
      </header>

      <section className="peek-body" aria-busy={shown.state === 'loading'}>
        {shown.state === 'loading' ? <div className="peek-loading" role="status" aria-label={t('peek.loading')} /> : null}
        {shown.state === 'pages' && shown.wordsOnly ? <p className="peek-more">{t('peek.wordsOnly')}</p> : null}
        {shown.state === 'picture' && shown.ofWindows ? <p className="peek-more">{t('peek.windowsPicture')}</p> : null}
        {shown.state === 'pages' ? <Pages key={key} doc={shown.doc} onDrawn={() => noteShown(shown.made ? 'pages made from a document' : 'pages of a PDF')} /> : null}
        {shown.state === 'picture' ? <img className="peek-picture" src={shown.url} alt={view.name} onError={() => setResult({ key, shown: { state: 'card', why: 'unknown', kind: 'picture' } })} /> : null}
        {shown.state === 'text' ? (
          <>
            <pre className="peek-text" dir="auto">
              {shown.text}
            </pre>
            {shown.cut ? <p className="peek-more">{t('peek.moreText')}</p> : null}
          </>
        ) : null}
        {shown.state === 'media' && !unplayable ? (
          shown.kind === 'video' ? (
            <video className="peek-video" src={shown.url} controls autoPlay onError={() => setUnplayableKey(key)} />
          ) : (
            <div className="peek-sound">
              <Icon of={FileMusic} size={56} />
              <audio src={shown.url} controls autoPlay onError={() => setUnplayableKey(key)} />
            </div>
          )
        ) : null}
        {shown.state === 'archive' ? (
          <>
            <ul className="peek-archive" aria-label={t('peek.archiveList', { count: shown.entries.length + shown.more })}>
              {shown.entries.map((entry, index) => (
                <li key={index}>
                  <Icon of={entry.folder ? Folder : File} size={16} />
                  <span dir="auto">{entry.name}</span>
                  {entry.folder ? null : <small>{sizeWords(entry.size, lang)}</small>}
                </li>
              ))}
            </ul>
            {shown.more > 0 ? <p className="peek-more">{t('peek.moreFiles', { count: shown.more })}</p> : null}
          </>
        ) : null}
        {card ? (
          <div className="peek-card" role="status">
            <span className="peek-card-icon" aria-hidden="true">
              <Icon of={card.why === 'online' ? CloudDownload : card.why === 'locked' || card.why === 'lockedOffice' ? Lock : KIND_ICON[card.kind]} size={64} />
            </span>
            <strong dir="auto">{view.name}</strong>
            <p>{t(CARD_WORD[card.why], { count: view.items ?? 0 })}</p>
            {card.why === 'online' ? <IconButton label={t('peek.showOnline')} icon={<Icon of={CloudDownload} />} showLabel onClick={() => setReadOnline(view.path)} /> : null}
          </div>
        ) : null}
      </section>

      <footer className="peek-foot">{t('peek.hint')}</footer>
    </main>
  );
}

/** Quick View's window; the desktop host mounts it instead of `App` there. */
export function PeekApp() {
  return (
    <I18nProvider>
      <PeekWindow />
    </I18nProvider>
  );
}
