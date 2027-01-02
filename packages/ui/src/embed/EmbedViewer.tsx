import { PdfAnnotationName } from '@embedpdf/models';
import { PDFViewer } from '@embedpdf/react-pdf-viewer';
import type { PDFViewerConfig, PluginRegistry } from '@embedpdf/react-pdf-viewer';
import pdfiumWasmUrl from '@embedpdf/pdfium/pdfium.wasm?url';
import { useEffect, useMemo, useRef, useState } from 'react';
import standardStamps from '../../public/stamps/en/manifest.json';
import { isTauriHost, uiLog } from '../core/host-tauri';
import type { Lang } from '../i18n/messages';
import { HOLD_MS, LOAD_MS, holdPages, pageRequests, releasePages } from '../home/pendingPage';
import { requestOpenLink } from '../links/openLink';
import {
  SETTLING_MS,
  capability,
  disabledCategories,
  focusPagesIfIdle,
  holdReadingEdge,
  holdStart,
  keepWheelWhileSettling,
  watchZoom,
  whenLaidOut,
} from './embedControl';
import { LAYOUT_COMMANDS, applyOpenSettings, applyPageLayout, applyViewAgain, comeBackPanel, layoutNow, pagePanelOpen, rememberedZoom, rememberZoom, setNightReading, setPagePanel, setSpreadDirection, spreadsRightToLeft } from './embedSettings';
import { getSettings, useSettings } from '../state/settings';
import type { PageLayout } from '../state/settings';
import { setEmbedLanguage, setEmbedStrings } from './embedLanguage';
import { installRtlStyles } from './embedRtl';
import { installReadingOrder } from './embedText';
import { installExtendSelection, installLineEnds, installLineSelection, installWordSelection } from './extendSelection';
import { linkJumpsIn } from './linkJumps';
import { rememberSignatures } from './savedSignatures';
import { installPageStrip } from './pageStrip';
import { movedSince, onePageAtATime, watchMoves } from './readingKeys';
import { installSinglePageTurns } from './singlePage';
import { installJourneys } from './journeys';
import { installSteadyZoom } from './steadyZoom';
import { installFieldText } from './fieldText';
import { installTextTool } from './textTool';
import { installUpright } from './turnSelected';
import { Link2 } from 'lucide-react';
import { useConfirm } from '../components/ConfirmDialog';
import { installFieldNames } from '../forms/fieldNames';
import { installRadioGroups } from '../forms/radioGroups';
import { useT } from '../i18n/useT';
import { EMBED_COLORS, installThemeStyles, removeDuplicatedChrome, showMarkupBar } from './embedTheme';

/**
 * The document view: EmbedPDF (Apache-2.0/MIT) — PDFium compiled to WASM, with
 * its toolbar, thumbnails, zoom, annotation, redaction, signature, form and
 * export plugins. See ADR-0007.
 *
 * Everything it needs is served from Warraq's own origin. Out of the box it
 * fetches PDFium from jsDelivr and its fonts from Google Fonts; both are
 * overridden here, because nothing leaves the device without a click (N1) and
 * the strict CSP would block those requests anyway — silently, as a viewer
 * that never renders.
 */

/** Windows charset of Arabic in PDFium's fallback table (`FontCharset.ARABIC`). */
const ARABIC_CHARSET = 178;

// Both are bundled assets, like the edit fonts, so every host carries them: the
// web page, the desktop app and the extension. Resolved against the page they
// were 404s, because no host serves this package's public/ at its root.

/** Arabic that a file references but does not embed: Noto Naskh Arabic (OFL). */
const ARABIC_FALLBACK_FONT = new URL('../../public/fonts/NotoNaskhArabic-Variable.ttf', import.meta.url).href;

type StampLibrary = NonNullable<NonNullable<PDFViewerConfig['stamp']>['libraries']>[number];

/**
 * EmbedPDF's standard stamps (MIT, @embedpdf/default-stamps), beside their
 * licence. Its manifest names each stamp; a library wants PDFium's number.
 */
const STANDARD_STAMPS: StampLibrary = {
  id: standardStamps.id,
  name: standardStamps.name,
  categories: standardStamps.categories,
  readonly: true,
  pdf: new URL('../../public/stamps/en/stamps.pdf', import.meta.url).href,
  stamps: standardStamps.stamps.map((stamp) => ({
    ...stamp,
    name: PdfAnnotationName[stamp.name as keyof typeof PdfAnnotationName] ?? PdfAnnotationName.Custom,
  })),
};

export interface EmbedViewerProps {
  /** The bytes to show. A new buffer (by identity) reopens the document. */
  bytes: ArrayBuffer;
  name: string;
  /** The password Warraq unlocked the file with, so it is asked for once. */
  password?: string;
  theme: 'light' | 'dark' | 'system';
  /** Warraq's language; EmbedPDF's own toolbar, menus and dialogs follow it. */
  lang: Lang;
  /** Whether EmbedPDF's main bar (modes, page settings, comments) is showing. */
  markupBar?: boolean;
  /** The plugin registry, once the viewer is ready — Warraq's hook into it. */
  onRegistry?: (registry: PluginRegistry) => void;
  /** EmbedPDF could not open the bytes: the view would otherwise sit empty, silently. */
  onError?: (firstOpen: boolean) => void;
  /** EmbedPDF has opened the bytes it was given (these, by identity). */
  onOpened?: (bytes: ArrayBuffer) => void;
  /** The file on screen, or its new bytes, has its layout and zoom. `moved`: the person has scrolled since they came. */
  onSettled?: (moved: boolean) => void;
  /** These bytes are loaded: from here the view's own copy of them can be read back. */
  onLoaded?: (bytes: ArrayBuffer, documentId: string) => void;
}

interface DocumentManager {
  openDocumentBuffer(options: { buffer: ArrayBuffer; name: string; password?: string; autoActivate?: boolean }): {
    /** Resolves once loading has started; `task` is the load itself, which fails on a file PDFium cannot read. */
    toPromise(): Promise<{ documentId: string; task?: { toPromise(): Promise<unknown> } }>;
  };
  closeDocument(documentId: string): { toPromise(): Promise<void> };
}

/**
 * Desktop only: says in the host's `WARRAQ_DEBUG` log whether EmbedPDF drew
 * any pages — the one thing the host cannot see, on a machine where nobody
 * can look at the window for it.
 */
function reportDrawn(name: string): void {
  if (!isTauriHost()) return;
  const started = performance.now();
  const check = () => {
    const root = document.querySelector('embedpdf-container')?.shadowRoot;
    const drawn = root ? [...root.querySelectorAll('img')].filter((img) => img.naturalWidth > 0).length : 0;
    const elapsed = Math.round(performance.now() - started);
    if (drawn > 0) uiLog(`embedpdf drew ${drawn} tiles of ${name} in ${elapsed} ms`);
    else if (elapsed > 15_000) uiLog(`embedpdf drew nothing of ${name} in 15 s`);
    else setTimeout(check, 250);
  };
  check();
}

/** What EmbedPDF's annotation plugin says a link click came to (`NavigateEvent`). */
interface NavigateEvent {
  result: { outcome: string; uri?: string };
}

/**
 * A click on a link to an address, in EmbedPDF's view, asks before it opens —
 * as in Warraq's own. `autoOpenLinks: false` stops the viewer opening it; the
 * plugin still says where the link goes, and that goes to the question.
 */
function watchEmbedLinks(registry: PluginRegistry): void {
  const annotation = capability<{ onNavigate?: (listener: (event: NavigateEvent) => void) => unknown }>(registry, 'annotation');
  annotation?.onNavigate?.((event) => {
    if (event.result.outcome === 'uri' && event.result.uri) requestOpenLink(event.result.uri);
  });
}

function documentManager(registry: PluginRegistry): DocumentManager | null {
  const plugin = registry.getPlugin('document-manager') as { provides?: () => DocumentManager } | null;
  return plugin?.provides?.() ?? null;
}

/** Whether night reading is on now: always, or while the app is dark. */
function useNight(theme: EmbedViewerProps['theme'], setting: 'off' | 'on' | 'dark'): boolean {
  const [systemDark, setSystemDark] = useState(() => globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false);
  useEffect(() => {
    const query = globalThis.matchMedia?.('(prefers-color-scheme: dark)');
    if (!query) return;
    const onChange = () => setSystemDark(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);
  if (setting === 'on') return true;
  if (setting === 'off') return false;
  return theme === 'dark' || (theme === 'system' && systemDark);
}

export function EmbedViewer({ bytes, name, password, theme, lang, markupBar = false, onRegistry, onError, onOpened, onSettled, onLoaded }: EmbedViewerProps) {
  const registryRef = useRef<PluginRegistry | null>(null);
  /** EmbedPDF's element: its theme is set on it, not through the config it started with. */
  const containerRef = useRef<{ setTheme(preference: EmbedViewerProps['theme']): void } | null>(null);
  const openedRef = useRef<string | null>(null);
  /** The file on screen by name, and the files already shown once while the app is open. */
  const shownRef = useRef<string | null>(null);
  const seenRef = useRef(new Set<string>());
  // Whether each file's page thumbnails were showing when it was left.
  const panelsRef = useRef(new Map<string, boolean>());
  // Whether they are to show in the file just opened, until its view is set:
  // the next file, or an edit, a moment later would read them as put away.
  const panelDueRef = useRef<boolean | null>(null);
  // The same for how its pages are laid out. With each, the setting it was
  // left under: one changed since is the newer wish.
  const layoutsRef = useRef(new Map<string, { layout: readonly string[]; setting: PageLayout }>());
  const layoutDueRef = useRef<readonly string[] | null>(null);
  /**
   * The opening view still owed to the file on screen: Settings › Viewing
   * the first time it is shown, the zoom it was left at when it comes back.
   * Kept until it is set, so that new bytes of the file arriving first (an
   * edit while a large file is still loading) carry it instead of losing it.
   */
  const owedRef = useRef<{ name: string; again: boolean; since: number; requests: number } | null>(null);
  /**
   * The EmbedPDF document whose zoom is the person's own, so it is kept as
   * they change it: the one on screen, from the moment it is given the zoom
   * it opens at. Until then the zooms a document passes through are
   * EmbedPDF's (it starts fitted, before Settings › Viewing is applied to
   * it), and keeping those wrote over the zoom the file was left at before
   * it was ever read: "As last time for that file" opened every file fitted
   * again after a restart (the settings proof, 2026-12-21).
   */
  const ownZoomRef = useRef<string | null>(null);
  const edgeRef = useRef<ReturnType<typeof holdReadingEdge> | null>(null);
  useEffect(() => () => edgeRef.current?.stop(), []);
  /** Stops keeping the person's signatures (savedSignatures.ts) when the viewer goes. */
  const signaturesRef = useRef<(() => void) | null>(null);
  useEffect(() => () => signaturesRef.current?.(), []);
  /** Stops turning pages with the wheel and Page Down in "One page at a time" (singlePage.ts). */
  const turnsRef = useRef<(() => void) | null>(null);
  useEffect(() => () => turnsRef.current?.(), []);
  useEffect(() => watchMoves(), []);
  const shadowRef = useRef<ShadowRoot | null>(null);
  const settings = useSettings();
  const night = useNight(theme, settings.nightReading);
  const langRef = useRef(lang);
  const t = useT();
  const { ask, dialog } = useConfirm();
  const wordsRef = useRef({ t, ask });
  useEffect(() => {
    wordsRef.current = { t, ask };
  }, [t, ask]);
  const markupRef = useRef(markupBar);
  // Its loading screens draw before its i18n plugin exists: their strings
  // come from Warraq's table from the first frame (vite/embedPatches.ts).
  setEmbedStrings(lang);

  // Built once: a new config object would tear the whole viewer down.
  const config = useMemo<PDFViewerConfig>(() => {
    const origin = globalThis.location?.href ?? '/';
    return {
      wasmUrl: new URL(pdfiumWasmUrl, origin).href,
      // PDFium runs in a worker EmbedPDF makes from a blob: URL. The extension's
      // policy allows that too (Chrome 153, checked by e2e/extension.spec.ts).
      worker: true,
      fontFallback: { fonts: { [ARABIC_CHARSET]: ARABIC_FALLBACK_FONT } },
      // The signature "Type" tab, in faces the app already ships (styles/fonts.css):
      // nothing is fetched from Google Fonts, and an Arabic name joins properly.
      fonts: {
        ui: null,
        signature: {
          stylesheetUrl: null,
          fonts: [
            { name: 'أميري · Amiri', family: 'Amiri' },
            { name: 'القاهرة · Cairo', family: 'Cairo' },
          ],
        },
      },
      // Out of the box the stamp manifests come from jsDelivr, which the strict
      // CSP blocked in the first run; no manifests, one bundled library instead.
      stamp: { manifests: [], libraries: [STANDARD_STAMPS] },
      disabledCategories: disabledCategories(isTauriHost()),
      tabBar: 'never',
      // Warraq's tokens by reference: see embedTheme.ts.
      theme: { preference: theme, light: EMBED_COLORS, dark: EMBED_COLORS },
      // Only the fallback: its ten locales stay, and Arabic is added beside
      // them once the viewer is ready (embedLanguage.ts). A key a later
      // EmbedPDF adds before the Arabic has it then reads in English, not as
      // its raw name.
      i18n: { fallbackLocale: 'en' },
      // A link to an address is not opened by the viewer: Warraq asks first
      // (`links/openLink.ts`, through `onNavigate` below). Links to a page of
      // the file still go there.
      // Nobody signs in to Warraq, so a comment has no author to record —
      // not EmbedPDF's "Guest", in English, in every file. Its comments
      // sidebar says so in the language on screen (vite/embedPatches.ts).
      // Text typed on a page is how most people fill a flat form, so it is
      // black like the form's own words, not EmbedPDF's red.
      annotations: {
        autoOpenLinks: false,
        annotationAuthor: '',
        tools: [{ id: 'freeText', defaults: { fontColor: '#1B1B1B', fontSize: 12 } }],
      },
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const open = async (registry: PluginRegistry, current: ArrayBuffer, currentName: string, currentPassword?: string, begun?: () => void) => {
    const manager = documentManager(registry);
    if (!manager) return;
    // The new file first, then the old one closed: the view is never without a
    // document, and a close that fails cannot keep the new file out.
    const previous = openedRef.current;
    // New bytes of the file on screen (an edit, a save): the zoom it was at,
    // and whether its page thumbnails were showing.
    const same = shownRef.current === currentName;
    const keptZoom = same ? rememberedZoom(currentName) : null;
    const panelNow = panelDueRef.current ?? pagePanelOpen(registry);
    const keptPanel = same ? panelNow : null;
    // Another file taking its place: EmbedPDF opens every file with the
    // thumbnails away, so a tab come back to had lost them (2026-12-31).
    if (!same && shownRef.current !== null && previous) panelsRef.current.set(shownRef.current, panelNow);
    panelDueRef.current = same ? panelNow : (panelsRef.current.get(currentName) ?? getSettings().pagePanel);
    const setting = getSettings().pageLayout;
    const pagesNow = layoutDueRef.current ?? layoutNow(registry);
    if (!same && shownRef.current !== null && previous) layoutsRef.current.set(shownRef.current, { layout: pagesNow, setting });
    const left = layoutsRef.current.get(currentName);
    const layout = same ? pagesNow : left?.setting === setting ? left.layout : LAYOUT_COMMANDS[setting];
    layoutDueRef.current = layout;
    const requests = pageRequests();
    // A file coming on screen: a page asked for (a tab reopened where it was
    // left, a search hit) waits until its opening zoom is set, or the zoom
    // would undo it. Let go of below once the view has settled, at most a few
    // seconds after the file is loaded: until then EmbedPDF names page 1 of it,
    // and a page gone to is lost (L25).
    const arriving = !same;
    if (arriving) holdPages(LOAD_MS);
    const arrivedAt = performance.now();
    if (arriving) keepWheelWhileSettling(registry, true, HOLD_MS);
    let documentId: string;
    let loaded: Promise<boolean>;
    try {
      // A copy: the engine may take the buffer over, and Warraq keeps its own.
      const response = await manager
        .openDocumentBuffer({ buffer: current.slice(0), name: currentName, password: currentPassword, autoActivate: true })
        .toPromise();
      documentId = response.documentId;
      openedRef.current = documentId;
      // The next one closes this one: it need not wait for the rest.
      begun?.();
      // The load itself, which can still fail after it started: PDFium could
      // not read a file cut short by a download ("FPDF_LoadMemDocument failed,
      // Error Code: 3") and EmbedPDF drew that over an open tab (First Five,
      // Rami). Not awaited: the rest goes on as before for a file that loads.
      // Loaded, and only then is its copy the one to read back: asked while
      // it still loads, the view hands over the file from before.
      loaded = (response.task?.toPromise() ?? Promise.resolve()).then(
        () => {
          if (openedRef.current === documentId) onLoaded?.(current, documentId);
          return true;
        },
        (error: unknown) => {
          if (openedRef.current !== documentId) return false;
          uiLog(`embedpdf could not load ${currentName}: ${String(error)}`);
          releasePages();
          onError?.(!same);
          return false;
        },
      );
      showMarkupBar(registry, markupRef.current);
      uiLog(`embedpdf opened ${currentName}`);
      reportDrawn(currentName);
      onOpened?.(current);
    } catch (error) {
      uiLog(`embedpdf could not open ${currentName}: ${JSON.stringify(error)}`);
      releasePages();
      onError?.(!same);
      return;
    }
    if (previous) await manager.closeDocument(previous).toPromise().catch(() => undefined);
    // Settings › Viewing is owed to a file that has just come on screen (not
    // to new bytes of the same one after an edit): the first time, the layout
    // and zoom it says; when the file comes back (another tab, then this),
    // the zoom it was left at.
    if (shownRef.current !== currentName) {
      shownRef.current = currentName;
      owedRef.current = { name: currentName, again: seenRef.current.has(currentName), since: arrivedAt, requests };
      seenRef.current.add(currentName);
      setSpreadDirection(shadowRef.current, spreadsRightToLeft(current));
    }
    // Loaded: a page asked for waits only until the opening zoom is set.
    void loaded.then((ok) => {
      if (ok && openedRef.current === documentId && owedRef.current?.name === currentName) holdPages(HOLD_MS);
    });
    // The view is set once EmbedPDF has loaded the file, laid it out and set
    // its own starting zoom, and at once then: a quarter of a second allowed
    // on top drew every page at a zoom that was then replaced. Before that
    // it takes nothing: see `whenLaidOut`.
    void Promise.all([loaded, whenLaidOut(registry, documentId)]).then(([isLoaded, laidOut]) => {
      // Closed, or new bytes opened since: that open sets the view.
      if (!isLoaded || !laidOut || openedRef.current !== documentId) return;
      const owed = owedRef.current?.name === currentName ? owedRef.current : null;
      panelDueRef.current = null;
      const pages = layoutDueRef.current ?? layout;
      layoutDueRef.current = null;
      // From here its zoom is the person's own: what is set below, and what they change after.
      ownZoomRef.current = documentId;
      // A view setting that fails never fails the open.
      try {
        if (owed) {
          owedRef.current = null;
          keepWheelWhileSettling(registry, false, SETTLING_MS);
          if (owed.again) {
            // Its thumbnails first: the zoom fits the room they leave.
            comeBackPanel(registry, panelsRef.current.get(currentName));
            applyViewAgain(registry, pages, rememberedZoom(currentName));
          } else {
            applyOpenSettings(registry, currentName);
          }
          // A new zoom keeps the middle of the view: a file just opened starts at its top, and
          // so does one come back to that was left there. One with a page to go to (the page
          // its tab was left at, a search hit, a citation) is not sent back to the top, nor one
          // come back to and read on in before its zoom was set.
          if (!owed.again || !movedSince(owed.since)) {
            holdStart(registry, () => shownRef.current === currentName && owed.requests >= 0 && pageRequests() === owed.requests);
          }
          // Its zoom is set, but for the second look at a small page 120 ms on
          // (`applyOpenSettings`): after that a page asked for can be gone to.
          setTimeout(() => shownRef.current === currentName && releasePages(), 140);
          // Once its zoom and start are set: in Arabic a page wider than the view
          // from its right edge, and the keyboard on the pages, so Page Down and
          // End read on without a Tab into them first.
          setTimeout(() => {
            if (shownRef.current !== currentName) return;
            edgeRef.current?.show();
            focusPagesIfIdle();
          }, 160);
        } else if (same) {
          // An edit keeps the view the file was in: its page thumbnails, its layout, then its zoom.
          if (keptPanel !== null) setPagePanel(registry, keptPanel);
          applyViewAgain(registry, pages, keptZoom);
        }
        setTimeout(() => openedRef.current === documentId && onSettled?.(movedSince(arrivedAt)), 140);
      } catch (error) {
        uiLog(`view settings not applied to ${currentName}: ${String(error)}`);
      }
    });
  };

  /** The newest bytes to show, and the open before the next one, begun. */
  const newestRef = useRef(bytes);
  const begunRef = useRef<Promise<void>>(Promise.resolve());
  /**
   * One file at a time. New bytes can come while the ones before are still
   * being opened (Undo pressed twice): begun side by side, neither knew of
   * the other, so the one overtaken was never closed, and could come on
   * screen last. One no longer the newest when its turn comes is left out.
   */
  const openInTurn = (registry: PluginRegistry, current: ArrayBuffer, currentName: string, currentPassword?: string) => {
    newestRef.current = current;
    begunRef.current = begunRef.current.then(
      () =>
        new Promise<void>((begun) => {
          if (newestRef.current !== current) begun();
          else void open(registry, current, currentName, currentPassword, begun).finally(begun);
        }),
    );
  };

  /**
   * Opens the document asked for now. EmbedPDF keeps the `onReady` it was
   * first given, and with it the file of that moment: a PDF double-clicked
   * while last time's tab was coming back had its name and its tab in front,
   * and the view, once started, opened the one from before. What the person
   * then did on the page was done to the wrong file (2027-01-01; so since the
   * first version with this view, 2026-09-18).
   */
  const openAskedRef = useRef<(registry: PluginRegistry) => void>(() => undefined);
  useEffect(() => {
    openAskedRef.current = (registry) => openInTurn(registry, bytes, name, password);
  });

  // A different document, or new bytes after a Warraq edit, reopens it.
  useEffect(() => {
    newestRef.current = bytes;
    if (registryRef.current) openInTurn(registryRef.current, bytes, name, password);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reopen on new bytes only
  }, [bytes]);

  // Warraq's theme, followed live: the config's theme is only the first one.
  useEffect(() => {
    containerRef.current?.setTheme(theme);
  }, [theme]);

  useEffect(() => {
    setNightReading(shadowRef.current, night);
  }, [night]);

  // A change of the page-order setting shows at once on the file open now.
  useEffect(() => {
    setSpreadDirection(shadowRef.current, spreadsRightToLeft(bytes));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the bytes' own direction is set as they open
  }, [settings.readingDirection]);

  // A layout chosen in View › Page layout or Settings shows at once on the
  // file open now: before, it waited for the next file to be opened, and
  // "One page at a time" looked like it did nothing (sweep 2026-12-21, D5).
  const layoutRef = useRef(settings.pageLayout);
  useEffect(() => {
    if (layoutRef.current === settings.pageLayout) return;
    layoutRef.current = settings.pageLayout;
    if (!registryRef.current || !shownRef.current) return;
    if (layoutDueRef.current) layoutDueRef.current = LAYOUT_COMMANDS[settings.pageLayout];
    try {
      applyPageLayout(registryRef.current, settings.pageLayout);
    } catch (error) {
      uiLog(`page layout not applied: ${String(error)}`);
    }
  }, [settings.pageLayout]);

  // The markup bar, shown and hidden from Warraq's toolbar.
  useEffect(() => {
    markupRef.current = markupBar;
    if (registryRef.current) showMarkupBar(registryRef.current, markupBar);
  }, [markupBar]);

  // Switching Warraq's language switches EmbedPDF's through its i18n plugin,
  // live: a new config would tear the viewer down.
  useEffect(() => {
    langRef.current = lang;
    if (registryRef.current) setEmbedLanguage(registryRef.current, lang);
  }, [lang]);

  return (
    <>
      {dialog}
      <PDFViewer
        className="embed-viewer"
        config={config}
        onInit={(container) => {
          containerRef.current = container;
          installRtlStyles(container.shadowRoot);
          installThemeStyles(container.shadowRoot);
          shadowRef.current = container.shadowRoot;
          setNightReading(container.shadowRoot, night);
        }}
        onReady={(registry) => {
          uiLog('embedpdf ready');
          registryRef.current = registry;
          // Before the document opens, so its toolbar is never drawn in the
          // wrong language first: EmbedPDF shows it only once one is open.
          setEmbedLanguage(registry, langRef.current);
          removeDuplicatedChrome(registry);
          watchEmbedLinks(registry);
          // The person's own signatures, offered again: EmbedPDF forgets them
          // with the window that drew them.
          signaturesRef.current?.();
          const forget = rememberSignatures(registry);
          // And one placed on a page that is stored turned stands upright.
          const lie = installUpright(registry);
          // A field that leaves the size of its letters to us is typed in and read (fieldText.ts).
          const fields = installFieldText(registry);
          // A page asked for is reached though the view is resized on the way (journeys.ts).
          const journeys = installJourneys(registry);
          // …and is not scrolled back by a zoom that stays as it is (steadyZoom.ts).
          const steady = installSteadyZoom(registry);
          // Radio buttons drawn one after another are one question (radioGroups.ts).
          const radios = installRadioGroups(registry);
          // A field's new name, and the link to a field that has it, are steps Undo takes back (fieldNames.ts).
          const names = installFieldNames(registry, {
            ask: (name) =>
              wordsRef.current.ask({
                title: wordsRef.current.t('forms.link.title'),
                body: wordsRef.current.t('forms.link.body', { name }),
                action: wordsRef.current.t('forms.link.go'),
                icon: Link2,
                undoable: true,
              }),
            say: (problem) => wordsRef.current.t(`forms.link.${problem}`),
          });
          // Words typed on a page, where it was clicked and with tools of their own (textTool.ts, EmbedTextLayer.tsx).
          const words = installTextTool(registry);
          // One page at a time shows one page, however wide the window (pageStrip.ts).
          const strip = installPageStrip(registry);
          // A click on a link follows it, and Alt+Left comes back (linkJumps.ts).
          const jumps = linkJumpsIn(registry);
          // Shift+click reaches the selection to the letter clicked (extendSelection.ts).
          const reach = installExtendSelection(registry);
          // …a double click takes the whole word, and a triple click the whole line.
          const word = installWordSelection(registry);
          const line = installLineSelection(registry);
          const ends = installLineEnds(registry);
          // Before any page is measured: Arabic lines are counted as they are read (readingOrder.ts).
          let order = () => undefined as void;
          try {
            order = installReadingOrder(registry);
          } catch {
            // No engine yet in this viewer: PDFium's own count stands.
          }
          signaturesRef.current = () => {
            forget();
            lie();
            fields();
            radios();
            names();
            journeys();
            steady();
            words();
            jumps.stop();
            strip();
            reach();
            word();
            line();
            ends();
            order();
          };
          // One page at a time: the wheel and Page Down turn the page, read from the setting at each turn.
          turnsRef.current?.();
          turnsRef.current = installSinglePageTurns(registry, () => getSettings().pageLayout === 'single');
          watchZoom(registry, (zoom, documentId) => {
            if (shownRef.current && documentId !== null && documentId === ownZoomRef.current) rememberZoom(shownRef.current, zoom);
          });
          edgeRef.current?.stop();
          // Not in the strip of "One page at a time": the right edge there is the last page's, and an Arabic
          // reader's file opened on it (2026-12-31). The strip keeps its own page in the middle (pageStrip.ts).
          edgeRef.current = holdReadingEdge(() => globalThis.document?.documentElement.dir === 'rtl' && !onePageAtATime(registry));
          onRegistry?.(registry);
          openAskedRef.current(registry);
        }}
      />
    </>
  );
}
