import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { PdfErrorCode, PdfTaskHelper, Task } from '@embedpdf/models';
import type { PdfErrorReason } from '@embedpdf/models';
import { headedPage } from '../home/pendingPage';
import type { PagePlace } from './placeOnPage';
import { turnAgain } from './earlyMoves';
import { keepTyping, letTypingGo, typeInto } from './typeAhead';

/**
 * Warraq's menus, shortcuts and toolbar acting on the EmbedPDF view
 * (ADR-0007). EmbedPDF's plugins are reached by id through its registry; the
 * few calls Warraq makes are typed here by hand.
 */

type Unsubscribe = () => void;
type Hook<T> = (listener: (value: T) => void) => Unsubscribe;

interface Commands {
  execute(id: string, documentId?: string, source?: 'keyboard' | 'ui' | 'api'): void;
  resolve(id: string): { active?: boolean; disabled?: boolean };
  getAllCommands(): { id: string; categories?: string[]; shortcuts?: string[] | null }[];
  setDisabledCategories(categories: string[]): void;
  getDisabledCategories(): string[];
  getCommandByShortcut(keys: string): { id: string } | null;
  /** Takes the place of a command with the same id. */
  registerCommand(command: { id: string; action: () => void; disabled: () => boolean }): void;
  /** A command's active, disabled or visible state changed, in any document. */
  onCommandStateChanged: Hook<{ commandId: string }>;
}

interface Scroll {
  getCurrentPage(): number;
  getPageChangeState(): { isChanging: boolean; targetPage?: number };
  scrollToPage(options: { pageNumber: number; behavior?: ScrollBehavior; pageCoordinates?: PagePlace }): void;
  getMetrics(): { currentPage: number; visiblePages: number[] };
  onPageChange: Hook<{ documentId?: string; pageNumber: number; totalPages: number }>;
}

interface History {
  canUndo(): boolean;
  canRedo(): boolean;
  onHistoryChange: Hook<unknown>;
}

interface DocumentManager {
  onActiveDocumentChanged: Hook<unknown>;
  onDocumentOpened: Hook<{ id: string } | undefined>;
  getActiveDocumentId(): string | null;
}

/** A box on a page in EmbedPDF's terms: points from the top-left of the page as stored. */
interface EmbedRect {
  origin: { x: number; y: number };
  size: { width: number; height: number };
}

/** One redaction mark, as EmbedPDF's redaction plugin takes it (`RedactionItem`). */
interface RedactionItem {
  id: string;
  page: number;
  rect: EmbedRect;
  kind: 'text';
  rects: EmbedRect[];
  text?: string;
  source: 'annotation';
  markColor: string;
  redactionColor: string;
}

interface Redaction {
  forDocument(documentId: string): {
    getState(): { pendingCount?: number };
    addPending(items: RedactionItem[]): void;
  };
  onStateChange: Hook<unknown>;
}

/** One plugin's capability, or undefined when the viewer does not have it. */
export function capability<T>(registry: PluginRegistry, id: string): T | undefined {
  return (registry.getPlugin(id) as { provides?: () => T } | null)?.provides?.();
}

/** What the menus and shortcuts ask of whichever view is on screen. */
export type ViewCommand =
  | 'zoom-in'
  | 'zoom-out'
  | 'fit-page'
  | 'fit-width'
  | 'actual-size'
  | 'find'
  | 'sidebar'
  | 'print'
  | 'undo'
  | 'redo';

/** The EmbedPDF command that does each (ids as `getAllCommands` lists them). */
export const EMBED_COMMANDS: Record<ViewCommand, string> = {
  'zoom-in': 'zoom:in',
  'zoom-out': 'zoom:out',
  'fit-page': 'zoom:fit-page',
  'fit-width': 'zoom:fit-width',
  'actual-size': 'zoom:100',
  find: 'panel:toggle-search',
  sidebar: 'panel:toggle-sidebar',
  print: 'document:print',
  undo: 'history:undo',
  redo: 'history:redo',
};

/**
 * EmbedPDF's own Open, Close and Download. Warraq's File menu does these, and
 * EmbedPDF's versions go around it: a file opened there is one Warraq does not
 * know it has, and a copy downloaded there skips the desktop save panel.
 */
export const WARRAQ_OWNS = ['document-open', 'document-close', 'document-export'];

/**
 * What the desktop webview cannot do for EmbedPDF yet: the browser's print.
 * Hidden there, rather than left as a button that does nothing. (File inputs
 * and download links it also ignores go through the native panels:
 * `core/desktopFiles.ts`.)
 */
export const DESKTOP_CANNOT = ['document-print'];

/** The EmbedPDF command categories switched off in this host. */
export function disabledCategories(desktop: boolean): string[] {
  return desktop ? [...WARRAQ_OWNS, ...DESKTOP_CANNOT] : [...WARRAQ_OWNS];
}

export type HistoryStep = 'undo' | 'redo';

/**
 * EmbedPDF's Undo and Redo commands, made the document's: its keys while the
 * view has the keyboard, and the buttons on its own toolbars. Its history is
 * of what was done in the view since it was given the file, so a page turned
 * or a form flattened left its Undo grey (2026-12-31).
 */
export function ownHistoryCommands(registry: PluginRegistry, history: { can(step: HistoryStep): boolean; step(step: HistoryStep): void }): void {
  const commands = capability<Commands>(registry, 'commands');
  for (const [step, keys] of [
    ['undo', 'Ctrl+Z'],
    ['redo', 'Ctrl+Y'],
  ] as const) {
    const own = commands?.getCommandByShortcut(keys);
    if (own?.id !== EMBED_COMMANDS[step]) continue;
    commands?.registerCommand({ ...own, action: () => history.step(step), disabled: () => !history.can(step) });
  }
}

/** Has EmbedPDF ask its commands again whether they are on: it does so when something of its own changes, and this did not. */
export function recheckCommands(registry: PluginRegistry): void {
  const commands = capability<Commands>(registry, 'commands');
  commands?.setDisabledCategories([...commands.getDisabledCategories()]);
}

export function runCommand(registry: PluginRegistry, id: string): void {
  capability<Commands>(registry, 'commands')?.execute(id, undefined, 'ui');
}

/**
 * Fill & sign's switch between filling a form's fields and designing them:
 * EmbedPDF's "edit fields" toggle, so it is active while fields are designed.
 */
export const FILL_FORM_COMMAND = 'form:toggle-fill-mode';

/** Follows whether one of EmbedPDF's toggle commands is on; returns the unsubscribe. */
export function watchCommand(registry: PluginRegistry, id: string, onActive: (active: boolean) => void): Unsubscribe {
  const read = () => onActive(commandActive(registry, id));
  const subscriptions = [
    capability<Commands>(registry, 'commands')?.onCommandStateChanged(({ commandId }) => {
      if (commandId === id) read();
    }),
    capability<DocumentManager>(registry, 'document-manager')?.onActiveDocumentChanged(read),
  ];
  read();
  return () => subscriptions.forEach((unsubscribe) => unsubscribe?.());
}

/**
 * Calls back each time another file becomes the one on screen, and again once
 * it has loaded; returns the unsubscribe. EmbedPDF names a file it opens as
 * the active one before its toolbars are set up for it, so a toolbar shown at
 * the first call was wiped: a page turned from the page panel, or another tab,
 * closed the marking toolbar while Comment stayed open (2026-12-31).
 */
export function watchActiveDocument(registry: PluginRegistry, onChange: () => void): Unsubscribe {
  const manager = capability<DocumentManager>(registry, 'document-manager');
  const subscriptions = [
    manager?.onActiveDocumentChanged(() => onChange()),
    manager?.onDocumentOpened((opened) => {
      if (opened && opened.id === manager.getActiveDocumentId()) onChange();
    }),
  ];
  return () => subscriptions.forEach((unsubscribe) => unsubscribe?.());
}

/** Whether a toggle — fit width, fit page, the sidebar — is on. */
export function commandActive(registry: PluginRegistry, id: string): boolean {
  try {
    return capability<Commands>(registry, 'commands')?.resolve(id).active === true;
  } catch {
    // No document active yet: nothing is on.
    return false;
  }
}

/** The toggles Warraq's toolbar and menus show for EmbedPDF's view. */
export type ViewToggle = 'fit-width' | 'fit-page' | 'sidebar' | 'find';
export type ViewToggles = Record<ViewToggle, boolean>;
export const NO_TOGGLES: ViewToggles = { 'fit-width': false, 'fit-page': false, sidebar: false, find: false };
const TOGGLES = Object.keys(NO_TOGGLES) as ViewToggle[];

/**
 * Follows which of the toggles are on in EmbedPDF — now, whenever one of
 * their commands changes, and when another document becomes active — so the
 * toolbar's pressed buttons and the menus' checks are React state. Read at
 * render time instead, they went stale: a click on the sidebar button, ⌘0 or
 * F4 changed EmbedPDF and nothing in React, and the macOS menu bar, which is
 * sent only when the page renders, kept its old checks. Returns the unsubscribe.
 */
export function watchToggles(registry: PluginRegistry, onToggles: (toggles: ViewToggles) => void): Unsubscribe {
  const watched = new Set(TOGGLES.map((toggle) => EMBED_COMMANDS[toggle]));
  const read = () =>
    onToggles(Object.fromEntries(TOGGLES.map((toggle) => [toggle, commandActive(registry, EMBED_COMMANDS[toggle])])) as ViewToggles);
  const subscriptions = [
    capability<Commands>(registry, 'commands')?.onCommandStateChanged(({ commandId }) => {
      if (watched.has(commandId)) read();
    }),
    capability<DocumentManager>(registry, 'document-manager')?.onActiveDocumentChanged(read),
  ];
  read();
  return () => subscriptions.forEach((unsubscribe) => unsubscribe?.());
}

/** PDF permission bit 3: the file may be printed (`PdfPermissionFlag.Print`). */
const PRINT_PERMISSION = 4;

/**
 * Whether the open file allows printing, as PDFium read its protection: the
 * print permission is set, or the owner's password unlocked it. A file with
 * no protection allows everything.
 */
export function printAllowed(registry: PluginRegistry): boolean {
  const document = capability<{ getActiveDocument(): { permissions?: number; isOwnerUnlocked?: boolean } | null }>(
    registry,
    'document-manager',
  )?.getActiveDocument();
  if (!document || typeof document.permissions !== 'number') return true;
  return document.isOwnerUnlocked === true || (document.permissions & PRINT_PERMISSION) !== 0;
}

/** To a page's start, or to a place on it (`placeOnPage`). */
export function scrollToPage(registry: PluginRegistry, page: number, behavior?: ScrollBehavior, place?: PagePlace | null): void {
  capability<Scroll>(registry, 'scroll')?.scrollToPage({
    pageNumber: page,
    ...(behavior ? { behavior } : {}),
    ...(place ? { pageCoordinates: place } : {}),
  });
}

/**
 * The page the view really shows, from where it is scrolled to: not the page
 * EmbedPDF was last sent to, which it reports at once, even when the view
 * was not ready to move (a file still coming on screen) and stayed on page 1.
 * Null when it cannot tell. `visible`: every page any of which is on screen.
 */
export interface PageInView {
  page: number;
  visible: number[];
}

export function pageInView(registry: PluginRegistry): PageInView | null {
  try {
    const metrics = capability<Scroll>(registry, 'scroll')?.getMetrics();
    if (!metrics || typeof metrics.currentPage !== 'number' || metrics.currentPage < 1) return null;
    return { page: metrics.currentPage, visible: Array.isArray(metrics.visiblePages) ? metrics.visiblePages : [metrics.currentPage] };
  } catch {
    return null;
  }
}

/** How far down EmbedPDF's own way to page 1 leaves the pages: the margin above the first one, in pixels. */
const START_PX = 10;

/**
 * A file just opened back to the top of page 1, after its opening zoom moved
 * the view — unless something has already taken it to another page (a
 * search hit, a citation, the page it was left at).
 */
export function scrollToStart(registry: PluginRegistry): void {
  const scroll = capability<Scroll>(registry, 'scroll');
  if (!scroll || scroll.getCurrentPage() > 1) return;
  const change = scroll.getPageChangeState();
  if (change.isChanging && (change.targetPage ?? 1) > 1) return;
  const scroller = embedScroller();
  // Pages one under the other are moved here, and only when they are not at
  // their start already. EmbedPDF moves the view a frame after it is asked,
  // and the wheel turned in that frame was taken back (2027-01-01).
  if (scroller && !commandActive(registry, 'scroll:horizontal')) {
    if (Math.abs(scroller.scrollTop - START_PX) > 1) scroller.scrollTop = START_PX;
    return;
  }
  scroll.scrollToPage({ pageNumber: 1, behavior: 'instant' });
}

/** How long after its opening zoom is asked for a file may still be laid out anew for it, in milliseconds. */
export const SETTLING_MS = 600;
/** The pages have their size and place when neither has changed for this long: the zoom comes up to 140 ms after the first. */
const LAID_OUT_MS = 200;
/** More turns of the wheel than a hand makes in that time. */
const MOST_TURNS = 200;
/** Ends the one before, and hands over the turns it kept. */
let settling: (() => WheelEvent[]) | null = null;

/**
 * The wheel turned while a file's opening zoom is being set is made once it
 * is. The browser glides for it, and EmbedPDF, moving the view for the zoom to
 * a place it had worked out before, took the turn back (about one in four at
 * that moment, 2027-01-01). Asked for twice, for `ms` at most: when the file
 * comes on screen (`arriving`), and when its zoom is set, which takes over
 * the turns kept so far. Pages that lie still after that are the browser's.
 */
export function keepWheelWhileSettling(registry: PluginRegistry, arriving: boolean, ms: number): void {
  const before = settling?.() ?? [];
  // Another file's turns are not made in this one.
  const kept = arriving ? [] : before;
  let seen = '';
  let since = performance.now();
  const still = () => {
    const scroller = embedScroller();
    const now = scroller ? `${scroller.scrollHeight} ${Math.round(scroller.scrollTop)}` : '';
    if (now !== seen) {
      seen = now;
      since = performance.now();
    }
    return !arriving && performance.now() - since >= LAID_OUT_MS;
  };
  const make = () => kept.splice(0).forEach(turnAgain);
  const keep = (event: WheelEvent) => {
    // Ctrl or Cmd with the wheel zooms; one page at a time has its own turns
    // (`singlePage.ts`); and a turn made here (`turnAgain`) is not kept again.
    if (!event.isTrusted || event.ctrlKey || event.metaKey || !event.deltaY || !event.cancelable || event.defaultPrevented) return;
    // On the way to a page, the turn is kept for that page already (`earlyMoves.ts`, `journeys.ts`).
    if (headedPage() !== null) return;
    const scroller = embedScroller();
    if (!scroller || !event.composedPath().includes(scroller) || commandActive(registry, 'scroll:horizontal')) return;
    if (kept.length === 0 && still()) return;
    event.preventDefault();
    if (kept.length < MOST_TURNS) kept.push(event);
  };
  window.addEventListener('wheel', keep, { capture: true, passive: false });
  const look = setInterval(() => {
    if (still() && kept.length > 0) make();
  }, 25);
  const end = () => {
    clearTimeout(timer);
    clearInterval(look);
    window.removeEventListener('wheel', keep, true);
    if (settling === end) settling = null;
    return kept;
  };
  const timer = setTimeout(() => {
    end();
    make();
  }, ms);
  settling = end;
}

/** When, after its opening zoom, a file just opened is put back at its start: until its layout has settled. */
const START_HOLDS_MS = [60, 200, 450, 900, 1400];

/**
 * Keeps a file that has just opened at the top of page 1 while its opening
 * layout settles. One `scrollToStart` 60 ms after the zoom was not enough:
 * the thumbnails panel opening narrows the view a moment later, the zoom is
 * fitted again around the middle of the view, and the file sat with the top
 * of its first page cut off (seen 2026-12-21, about one open in two). It
 * lets go at the first key, click, touch or wheel, and when `still` says the
 * view is no longer this file's to start (another file, a page asked for).
 */
export function holdStart(registry: PluginRegistry, still: () => boolean): void {
  let held = true;
  const events = ['wheel', 'keydown', 'pointerdown', 'touchstart'] as const;
  const release = () => {
    held = false;
    for (const type of events) window.removeEventListener(type, release, true);
  };
  for (const type of events) window.addEventListener(type, release, { capture: true, passive: true });
  for (const wait of START_HOLDS_MS) {
    setTimeout(() => {
      if (!held) return;
      if (still()) scrollToStart(registry);
      else release();
    }, wait);
  }
  setTimeout(release, (START_HOLDS_MS.at(-1) ?? 0) + 50);
}

/**
 * Areas and text marked for redaction but not yet applied. Until they are
 * applied they are only marks: the text under them is still in the file.
 */
function pendingRedactionCount(registry: PluginRegistry): number {
  const id = capability<DocumentManager>(registry, 'document-manager')?.getActiveDocumentId();
  if (!id) return 0;
  try {
    return Number(capability<Redaction>(registry, 'redaction')?.forDocument(id).getState().pendingCount ?? 0);
  } catch {
    // No document loaded in the plugin yet: nothing is marked.
    return 0;
  }
}

/** A box on a page, in points from the top-left corner of the page as stored (before `/Rotate`). */
export interface PageBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Something to redact: the boxes its glyphs were drawn in, on one page (zero-based). */
export interface RedactionMark {
  page: number;
  text: string;
  rects: PageBox[];
}

const toRect = (box: PageBox): EmbedRect => ({ origin: { x: box.x, y: box.y }, size: { width: box.width, height: box.height } });

/** The smallest box around `boxes`. */
export function unionBox(boxes: readonly PageBox[]): PageBox {
  const x0 = Math.min(...boxes.map((b) => b.x));
  const y0 = Math.min(...boxes.map((b) => b.y));
  const x1 = Math.max(...boxes.map((b) => b.x + b.width));
  const y1 = Math.max(...boxes.map((b) => b.y + b.height));
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/** How many marks wait in a document's redaction scope; 0 when it cannot say. */
function pendingIn(scope: ReturnType<Redaction['forDocument']>): number {
  try {
    return Number(scope.getState().pendingCount ?? 0);
  } catch {
    return 0;
  }
}

/**
 * Pending redaction marks in the EmbedPDF view, one per match, over exactly
 * the glyph boxes given — what its own "Mark text" makes from a selection, so
 * its Apply removes what is under them. Returns how many were added: EmbedPDF
 * adds none, and says nothing, to a file whose permissions forbid changing
 * its content (opened without its owner password), so what is counted is
 * what it holds afterwards, not what it was given.
 */
export function addRedactionMarks(
  registry: PluginRegistry,
  marks: readonly RedactionMark[],
  newId: () => string,
): number {
  const id = capability<DocumentManager>(registry, 'document-manager')?.getActiveDocumentId();
  const scope = id ? capability<Redaction>(registry, 'redaction')?.forDocument(id) : undefined;
  if (!scope) return 0;
  const items: RedactionItem[] = marks
    .filter((mark) => mark.rects.length > 0)
    .map((mark) => ({
      id: newId(),
      page: mark.page,
      rect: toRect(unionBox(mark.rects)),
      kind: 'text',
      rects: mark.rects.map(toRect),
      text: mark.text,
      source: 'annotation',
      // EmbedPDF's own redaction tool's colours: red while marked, black once applied.
      markColor: '#E44234',
      redactionColor: '#000000',
    }));
  if (items.length === 0) return 0;
  const before = pendingIn(scope);
  scope.addPending(items);
  return Math.max(0, pendingIn(scope) - before);
}

/**
 * Switches EmbedPDF's keyboard shortcuts on or off, keeping `disabled` off
 * either way.
 *
 * While Warraq's editor is up, EmbedPDF stays mounted underneath it and its
 * shortcuts still listen on the whole document: Cmd+Z undid a hidden
 * annotation instead of the edit on screen, and the arrow keys turned hidden
 * pages. So every category with a shortcut is off until the view is back.
 */
export function setKeyboard(registry: PluginRegistry, on: boolean, disabled: readonly string[]): void {
  const commands = capability<Commands>(registry, 'commands');
  if (!commands) return;
  const keyed = on
    ? []
    : commands.getAllCommands().flatMap((command) => ((command.shortcuts?.length ?? 0) > 0 ? (command.categories ?? []) : []));
  commands.setDisabledCategories([...new Set([...disabled, ...keyed])]);
}

export interface EmbedWatchers {
  /** The page at the top of the view, one-based. */
  onPage: (page: number) => void;
  onHistory: (history: { canUndo: boolean; canRedo: boolean }) => void;
  /** Each change to the file: a drawing, a comment, a field filled, an undo or a redo. */
  onChange?: () => void;
  /** Another file became the one on screen, with nothing changed in it yet. */
  onDocument?: () => void;
}

/** Follows the page on screen and what can be undone. Returns the unsubscribe. */
export function watch(registry: PluginRegistry, { onPage, onHistory, onChange, onDocument }: EmbedWatchers): Unsubscribe {
  const history = capability<History>(registry, 'history');
  const readHistory = () => {
    // With no document active — between closing one file and opening the
    // next — EmbedPDF's history throws. Thrown from inside its own event, that
    // stopped the close from ever finishing, and the next file never opened.
    let state = { canUndo: false, canRedo: false };
    try {
      state = { canUndo: history?.canUndo() ?? false, canRedo: history?.canRedo() ?? false };
    } catch {
      /* nothing to undo without a document */
    }
    onHistory(state);
  };
  const documents = capability<DocumentManager>(registry, 'document-manager');
  const subscriptions = [
    // Of the file on screen only: the one just left says its page once more
    // after the other has taken its place, and a file of one page was on page
    // 11 for as long as anyone looked (row G23, 2027-01-01).
    capability<Scroll>(registry, 'scroll')?.onPageChange(({ documentId, pageNumber }) => {
      if (documentId === undefined || documentId === documents?.getActiveDocumentId()) onPage(pageNumber);
    }),
    history?.onHistoryChange(() => {
      readHistory();
      onChange?.();
    }),
    // A newly opened file starts with nothing to undo.
    capability<DocumentManager>(registry, 'document-manager')?.onActiveDocumentChanged(() => {
      readHistory();
      onDocument?.();
    }),
  ];
  readHistory();
  return () => subscriptions.forEach((unsubscribe) => unsubscribe?.());
}

interface Zoom {
  requestZoom(level: number | 'fit-page' | 'fit-width' | 'automatic'): void;
  getState(): { zoomLevel?: unknown; currentZoomLevel?: number };
  onZoomChange: Hook<{ documentId?: string; newZoom: number; level: unknown }>;
}

interface Viewport {
  /** Whether the plugin named still holds a document's view back. Throws for a document EmbedPDF does not have open. */
  hasGate(key: string, documentId: string): boolean;
  /** A document's view was held back or let go. A new listener is told the last change at once. */
  onGateChange: Hook<unknown>;
}

/**
 * The name EmbedPDF's zoom plugin holds a document's view back under, from
 * the moment its load starts until its first zoom is set (2.15.1).
 */
const ZOOM_GATE = 'zoom';

/**
 * Resolves once EmbedPDF has laid a document out and set its own starting
 * zoom: `true` then, `false` when the document was closed before that.
 *
 * Until then EmbedPDF takes no zoom and no page layout for it. A zoom asked
 * for while the file is still loading, or before its view has a size, is
 * dropped without a word, and so are the layout commands. Warraq allowed a
 * quarter of a second for that; a file that took longer to load (a large
 * one, a slow or busy computer) opened as single pages fitted to the window
 * whatever Settings › Viewing said, and lost its zoom at every edit (the
 * settings proof, 2026-12-21). The plugin's own hold on the view is the
 * signal: it is let go by the first zoom that is taken.
 */
export function whenLaidOut(registry: PluginRegistry, documentId: string): Promise<boolean> {
  const viewport = capability<Partial<Viewport>>(registry, 'viewport');
  // A viewer that holds nothing back this way gives no sign: a quarter of a second, as it was before.
  if (typeof viewport?.hasGate !== 'function' || typeof viewport.onGateChange !== 'function') {
    return new Promise((resolve) => setTimeout(() => resolve(true), 250));
  }
  const { hasGate, onGateChange } = viewport;
  return new Promise((resolve) => {
    const listening: { stop?: Unsubscribe } = {};
    let done = false;
    const finish = (laidOut: boolean) => {
      done = true;
      listening.stop?.();
      resolve(laidOut);
    };
    const look = () => {
      if (done) return;
      let held: boolean;
      try {
        held = hasGate(ZOOM_GATE, documentId);
      } catch {
        // EmbedPDF no longer has the document: it was closed first.
        finish(false);
        return;
      }
      if (!held) finish(true);
    };
    look();
    if (done) return;
    listening.stop = onGateChange(look);
    // Told the last change at once, which may have settled it before there was a `stop` to call.
    if (done) listening.stop();
  });
}

/** EmbedPDF's zoom as the toolbar shows it: the scale, and whether it is fitted. */
export interface EmbedZoom {
  scale: number;
  mode: 'custom' | 'fit-page' | 'fit-width';
}

const zoomMode = (level: unknown): EmbedZoom['mode'] =>
  level === 'fit-page' || level === 'fit-width' ? level : 'custom';

/**
 * Follows EmbedPDF's zoom — now, and whenever it changes — with the EmbedPDF
 * document it is the zoom of (null when it does not say). Returns the unsubscribe.
 */
export function watchZoom(registry: PluginRegistry, onZoom: (zoom: EmbedZoom, documentId: string | null) => void): Unsubscribe {
  const zoom = capability<Zoom>(registry, 'zoom');
  if (!zoom) return () => {};
  const documents = capability<DocumentManager>(registry, 'document-manager');
  const read = () => {
    try {
      const state = zoom.getState();
      if (typeof state.currentZoomLevel === 'number') onZoom({ scale: state.currentZoomLevel, mode: zoomMode(state.zoomLevel) }, documents?.getActiveDocumentId() ?? null);
    } catch {
      /* no document yet */
    }
  };
  const subscriptions = [
    zoom.onZoomChange(({ documentId, newZoom, level }) => onZoom({ scale: newZoom, mode: zoomMode(level) }, documentId ?? null)),
    documents?.onActiveDocumentChanged(read),
  ];
  read();
  return () => subscriptions.forEach((unsubscribe) => unsubscribe?.());
}

/** Sets EmbedPDF's zoom to a scale (1 is 100 %), or fits the page or its width. */
export function setZoom(registry: PluginRegistry, scale: number | 'fit-page' | 'fit-width'): void {
  capability<Zoom>(registry, 'zoom')?.requestZoom(scale);
}

/** The zoom on screen, 1 = 100 %; null before a document is showing. */
export function zoomNow(registry: PluginRegistry): number | null {
  try {
    const level = capability<Zoom>(registry, 'zoom')?.getState().currentZoomLevel;
    return typeof level === 'number' ? level : null;
  } catch {
    return null;
  }
}

/**
 * Follows `pendingRedactionCount`: now, whenever the marks change, and when
 * another document becomes active. Returns the unsubscribe.
 */
export function watchPendingRedactions(registry: PluginRegistry, onCount: (count: number) => void): Unsubscribe {
  const read = () => onCount(pendingRedactionCount(registry));
  const subscriptions = [
    capability<Redaction>(registry, 'redaction')?.onStateChange(read),
    capability<DocumentManager>(registry, 'document-manager')?.onActiveDocumentChanged(read),
  ];
  read();
  return () => subscriptions.forEach((unsubscribe) => unsubscribe?.());
}

/** What the redaction plugin calls to apply its marks, once it has checked that the file allows it. */
interface RedactionAppliers {
  applyAllRedactionsAnnotationMode(documentId: string): Task<boolean, PdfErrorReason>;
  applyRedactionAnnotationMode(documentId: string, document: unknown, page: unknown, id: string): Task<boolean, PdfErrorReason>;
}

/**
 * Apply goes to `apply`, whichever button asks for it (the panel's, the one
 * beside a mark), instead of to PDFium. PDFium writes a redacted page again
 * from what it understood of it: on a page from InDesign one redacted letter
 * turned the blue ground black, and words in a soft mask stayed in the file
 * (2027-01-01, bug list L68 and L76). `names` are the marks' own (`/NM` in
 * the file), null for all of them. `apply` answers whether it was done, and
 * tells the person itself when it was not: the marks are then still there.
 */
export function applyRedactionsWith(registry: PluginRegistry, apply: (documentId: string, names: readonly string[] | null) => Promise<boolean>): Unsubscribe {
  const plugin = registry.getPlugin('redaction') as unknown as RedactionAppliers | null;
  const redaction = capability<Redaction>(registry, 'redaction');
  if (!plugin || !redaction) return () => undefined;
  const ask = (documentId: string, names: readonly string[] | null) => {
    const task = new Task<boolean, PdfErrorReason>();
    const failed = () => task.reject({ code: PdfErrorCode.Unknown, message: 'The redactions were not applied' });
    void apply(documentId, names).then((done) => (done ? task.resolve(true) : failed()), failed);
    return task;
  };
  plugin.applyAllRedactionsAnnotationMode = (documentId) => ((redaction.forDocument(documentId).getState().pendingCount ?? 0) === 0 ? PdfTaskHelper.resolve(true) : ask(documentId, null));
  plugin.applyRedactionAnnotationMode = (documentId, _document, _page, id) => ask(documentId, [id]);
  return () => {
    // The plugin's own again: these were set over its class's.
    delete (plugin as Partial<RedactionAppliers>).applyAllRedactionsAnnotationMode;
    delete (plugin as Partial<RedactionAppliers>).applyRedactionAnnotationMode;
  };
}

/* ---- The keyboard in the viewer (First Five, 2026-10-31) ------------------ */

/** EmbedPDF's own shadow root, where its search field and page scroller live. */
export function embedRoot(): ShadowRoot | null {
  return globalThis.document?.querySelector('.embed-viewer embedpdf-container')?.shadowRoot ?? null;
}

const shown = (element: HTMLElement) => element.offsetParent !== null && !element.hidden;

/**
 * EmbedPDF's search field, when its panel is showing.
 *
 * Looked for in the search panel only. The first text field of the whole view
 * was taken before, and in a form that is the form's own: Ctrl+F put the
 * cursor there with its words chosen, and the words searched for were typed
 * over the person's name (row G21, 2027-01-01).
 */
export function embedSearchField(): HTMLInputElement | null {
  const fields = embedRoot()?.querySelectorAll<HTMLInputElement>('[data-sidebar-id="search-panel"] input') ?? [];
  return [...fields].find((field) => /^(text|search)$/.test(field.type) && shown(field) && !field.readOnly && !field.disabled) ?? null;
}

/** How long a file that is opening may take to have a viewer with a search in it. */
const VIEWER_MS = 10_000;
/** How long the panel may take to be drawn once it is open. */
const PANEL_MS = 1_000;

/** Only the newest wait goes on. */
let searchAsked = 0;

/**
 * The cursor into the search field as soon as the viewer has drawn it, and
 * what was typed meanwhile after it (`typeAhead.ts`). `opened` asks for the
 * panel where it is not open yet, and says whether it is; null when there is
 * nothing to search any more.
 */
export function reachEmbedSearch(opened: () => boolean | null = () => true): void {
  const asked = (searchAsked += 1);
  let until = performance.now() + VIEWER_MS;
  let open = false;
  keepTyping();
  const look = () => {
    if (asked !== searchAsked) return;
    const now = opened();
    if (now && !open) {
      open = true;
      until = performance.now() + PANEL_MS;
    }
    if (now && focusEmbedSearch()) return typeInto(embedSearchField()!);
    if (now === null || performance.now() > until) return letTypingGo();
    window.setTimeout(look, 50);
  };
  look();
}

/** Opens the search when it is closed, with the cursor in its field either way: Find in a menu, as Ctrl+F. */
export function openEmbedSearch(services: { viewCommandOn(command: 'find'): boolean; viewCommand(command: 'find'): void }): void {
  if (!services.viewCommandOn('find')) services.viewCommand('find');
  keepTyping();
  // A menu gives the keyboard back to its name in the bar as it closes: after that.
  window.setTimeout(() => reachEmbedSearch(), 50);
}

/**
 * The cursor into the search field, its words selected to type over. Ctrl+F
 * used to open the panel and leave the keyboard nowhere: a keyboard-only
 * reader took 28 Tabs to reach the field.
 */
export function focusEmbedSearch(): boolean {
  const field = embedSearchField();
  if (!field) return false;
  field.focus();
  field.select();
  return true;
}

interface Search {
  nextResult?: () => unknown;
  previousResult?: () => unknown;
  getState?: () => { query?: string; total?: number; results?: unknown[] };
}

/** The search's words and how many places they were found, or null before a search. */
export function searchState(registry: PluginRegistry): { query: string; total: number } | null {
  try {
    const state = capability<Search>(registry, 'search')?.getState?.();
    if (!state) return null;
    return { query: state.query ?? '', total: state.total ?? state.results?.length ?? 0 };
  } catch {
    return null;
  }
}

/** To the next (or previous) place the search found: F3, Shift+F3, Enter again. */
export function searchStep(registry: PluginRegistry, forward: boolean): boolean {
  const search = capability<Search>(registry, 'search');
  const state = searchState(registry);
  if (!search || !state || state.total === 0) return false;
  try {
    if (forward) search.nextResult?.();
    else search.previousResult?.();
    return true;
  } catch {
    return false;
  }
}

/** The element that scrolls the pages: the biggest scroller in EmbedPDF's root. */
export function embedScroller(): HTMLElement | null {
  const root = embedRoot();
  if (!root) return null;
  let best: HTMLElement | null = null;
  for (const element of root.querySelectorAll<HTMLElement>('div')) {
    const style = getComputedStyle(element);
    if (!/(auto|scroll)/.test(style.overflowY + style.overflowX)) continue;
    if (!best || element.clientWidth * element.clientHeight > best.clientWidth * best.clientHeight) best = element;
  }
  return best;
}

/**
 * The keyboard on the pages, so Page Down, End and the arrows read on, when
 * nothing else has it: after a file opened, focus was nowhere and those keys
 * did nothing until the reader tabbed into the page.
 */
export function focusPagesIfIdle(): boolean {
  const active = globalThis.document?.activeElement;
  if (active && active !== globalThis.document.body) return false;
  return focusPages();
}

/** The keyboard on the pages, whatever has it now. */
export function focusPages(): boolean {
  const scroller = embedScroller();
  if (!scroller) return false;
  if (!scroller.hasAttribute('tabindex')) scroller.tabIndex = -1;
  scroller.focus({ preventScroll: true });
  return true;
}

/**
 * In a right-to-left interface the pages keep their right edge, where Arabic
 * lines start. EmbedPDF's scroller is laid out left to right, so when the
 * view narrowed (the search or thumbnails panel opening, a smaller window) it
 * kept its left edge and cut the start of every line: «حكمة» for «المحكمة»
 * (First Five, Abu Fahad, 2026-10-31). `show()` also brings a page that is
 * wider than the view to its right edge when it first comes on screen.
 */
export function holdReadingEdge(rtl: () => boolean): { show: () => void; stop: () => void } {
  let scroller: HTMLElement | null = null;
  let fromRight = 0;
  let width = -1;
  const room = (element: HTMLElement) => Math.max(0, element.scrollWidth - element.clientWidth);
  const onScroll = () => {
    if (scroller) fromRight = Math.max(0, room(scroller) - scroller.scrollLeft);
  };
  const observer =
    typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver(() => {
          if (!scroller || scroller.clientWidth === width) return;
          width = scroller.clientWidth;
          const max = room(scroller);
          if (!rtl() || max <= 1 || getComputedStyle(scroller).direction === 'rtl') return;
          scroller.scrollLeft = Math.min(max, Math.max(0, max - fromRight));
        });
  const bind = () => {
    const found = embedScroller();
    if (found === scroller) return;
    if (scroller) {
      scroller.removeEventListener('scroll', onScroll);
      observer?.unobserve(scroller);
    }
    scroller = found;
    if (!scroller) return;
    width = scroller.clientWidth;
    onScroll();
    scroller.addEventListener('scroll', onScroll, { passive: true });
    observer?.observe(scroller);
  };
  return {
    show: () => {
      bind();
      if (!scroller || !rtl() || getComputedStyle(scroller).direction === 'rtl') return;
      const max = room(scroller);
      if (max > 1 && scroller.scrollLeft < 2) scroller.scrollLeft = max;
    },
    stop: () => {
      scroller?.removeEventListener('scroll', onScroll);
      observer?.disconnect();
      scroller = null;
    },
  };
}
