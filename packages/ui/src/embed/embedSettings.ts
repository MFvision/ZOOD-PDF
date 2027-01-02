import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { readJson, writeJson } from '../state/preferences';
import { SHEET_QUERY } from '../shell/sheetDrag';
import { getSettings } from '../state/settings';
import type { OpenZoom, PageLayout } from '../state/settings';
import { capability, commandActive, embedScroller, runCommand, setZoom, zoomNow } from './embedControl';
import type { EmbedZoom } from './embedControl';

/**
 * Settings › Viewing, in EmbedPDF's view: how the pages are laid out and how
 * large they are when a document opens, and night reading. Its commands
 * (`spread:*`, `scroll:*`, `zoom:*`, as `getAllCommands` lists them in 2.15.1)
 * do the layout; night reading is a stylesheet in its shadow root, so the
 * file itself is never touched.
 */

/** The EmbedPDF commands that lay pages out each way. */
export const LAYOUT_COMMANDS: Record<PageLayout, readonly string[]> = {
  continuous: ['scroll:vertical', 'spread:none'],
  // One page at a time: side by side, each fitted to the window, so a scroll
  // or an arrow key goes to the next page whole.
  single: ['scroll:horizontal', 'spread:none'],
  two: ['scroll:vertical', 'spread:odd'],
  // The cover on its own, then 2–3, 4–5…: how a printed book opens.
  book: ['scroll:vertical', 'spread:even'],
};

// Asked of the zoom plugin itself: its fit commands are toggles, and a
// second "fit width" on a view already fitted would undo it.
const ZOOMS: Record<Exclude<OpenZoom, 'remember'>, number | 'fit-page' | 'fit-width'> = {
  'fit-width': 'fit-width',
  'fit-page': 'fit-page',
  actual: 1,
};

export function applyPageLayout(registry: PluginRegistry, layout: PageLayout): void {
  for (const command of LAYOUT_COMMANDS[layout]) runCommand(registry, command);
  if (layout === 'single') setZoom(registry, 'fit-page');
}

/* ---- The zoom each file was last read at ("As last time for that file") ---- */

const ZOOMS_KEY = 'zood.zooms';
const ZOOMS_KEPT = 200;

type KeptZoom = number | 'fit-page' | 'fit-width';

function keptZooms(): Record<string, KeptZoom> {
  const value = readJson<unknown>(ZOOMS_KEY, null);
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, KeptZoom>) : {};
}

export function rememberZoom(file: string, zoom: EmbedZoom): void {
  // Settings › History: with the list of recent files off, nothing about a file is kept.
  if (!getSettings().keepRecent) return;
  const kept = keptZooms();
  delete kept[file];
  kept[file] = zoom.mode === 'custom' ? Math.round(zoom.scale * 100) / 100 : zoom.mode;
  const names = Object.keys(kept);
  for (const old of names.slice(0, Math.max(0, names.length - ZOOMS_KEPT))) delete kept[old];
  writeJson(ZOOMS_KEY, kept);
}

/** Forgets the zoom of one file, or of all: the list holds the names of the files opened (2027-01-02). */
export function forgetZooms(file?: string): void {
  const kept = file === undefined ? {} : keptZooms();
  if (file !== undefined) delete kept[file];
  writeJson(ZOOMS_KEY, kept);
}

export function rememberedZoom(file: string): KeptZoom | null {
  const zoom = keptZooms()[file];
  if (zoom === 'fit-page' || zoom === 'fit-width') return zoom;
  return typeof zoom === 'number' && zoom >= 0.1 && zoom <= 10 ? zoom : null;
}

/** The zoom Settings › Viewing opens this file at: the one it says, or the one the file was left at. */
function openZoomOf(zoom: OpenZoom, file: string): KeptZoom {
  return zoom === 'remember' ? (rememberedZoom(file) ?? 'fit-width') : ZOOMS[zoom];
}

/** Above this, fitting the width only blows a small page up (a photo made into a PDF opened at 279 %). */
const FIT_WIDTH_MOST = 1.5;

/** Everything Settings › Viewing says about a document that has just opened. */
export function applyOpenSettings(registry: PluginRegistry, file: string): void {
  const settings = getSettings();
  // The zoom it opens at, read before anything below: a layout re-fits the
  // pages, and from here on the view's zoom is kept as this file's own, so
  // read after the layout "as last time" was the layout's fit, not the
  // person's zoom.
  const zoom = openZoomOf(settings.openZoom, file);
  // The page thumbnails first (EmbedPDF's own sidebar in this view), so the
  // zoom fits the room they leave. At phone width they would cover the
  // page, so they open only when asked for there.
  setPagePanel(registry, settings.pagePanel && !sheetWidth());
  applyPageLayout(registry, settings.pageLayout);
  // One page at a time fits each page already.
  if (settings.pageLayout !== 'single') setZoom(registry, zoom);
  if (settings.pageLayout !== 'single' && settings.openZoom === 'fit-width') wholeWhenSmall(registry);
}

/* ---- The layout of a file shown again ------------------------------------ */

/** Every layout command there is, each once. */
const EVERY_LAYOUT_COMMAND = [...new Set(Object.values(LAYOUT_COMMANDS).flat())];

/** How the pages on screen are laid out, in the commands that lay them out so. Empty while no file is open. */
export function layoutNow(registry: PluginRegistry): readonly string[] {
  return EVERY_LAYOUT_COMMAND.filter((command) => commandActive(registry, command));
}

/**
 * The view of a file shown again: come back to from another tab, or its new
 * bytes after a change. EmbedPDF opens both as a file it has never seen, in
 * one long strip, so "One page at a time" and two pages side by side were lost
 * at every change of tabs and every change to the file (2027-01-01). Its
 * layout first, as it was, then its zoom: a layout fits the pages anew.
 */
export function applyViewAgain(registry: PluginRegistry, layout: readonly string[], zoom: KeptZoom | null): void {
  for (const command of layout) if (!commandActive(registry, command)) runCommand(registry, command);
  setZoom(registry, zoom ?? (layout.includes('scroll:horizontal') ? 'fit-page' : 'fit-width'));
}

/** How often, and how many times, the room a file opens in is looked at. */
const ROOM_LOOK_MS = 120;
const ROOM_LOOKS = 9;

/**
 * A small page (a receipt photographed and made into a PDF) fitted to the
 * width came up blurred and cut off at 279 %: the whole page instead (First
 * Five, Rami, 2026-10-31).
 *
 * Judged on the room there really is. The thumbnails take theirs a moment
 * after the width was fitted, sooner or later as the computer is quick or
 * slow, and it was judged once, on the width from before: an A4 file opened
 * as the whole page in a window of 1280 px, the desktop app's first one,
 * where its width fits at 115 % (the settings proof, 2026-12-21). So it is
 * fitted and judged again whenever the room has changed, until the view has
 * had time to settle, and not once the zoom is somebody else's: the person's
 * own, or another file's.
 */
function wholeWhenSmall(registry: PluginRegistry): void {
  const showing = () => capability<{ getActiveDocumentId(): string | null }>(registry, 'document-manager')?.getActiveDocumentId() ?? null;
  const asked = () => capability<{ getState(): { zoomLevel?: unknown } }>(registry, 'zoom')?.getState().zoomLevel;
  const file = showing();
  let set: 'fit-width' | 'fit-page' = 'fit-width';
  let judged = 0;
  const look = (left: number) => {
    try {
      if (showing() !== file || asked() !== set) return;
      const room = embedScroller()?.clientWidth ?? 0;
      if (room !== judged) {
        judged = room;
        set = 'fit-width';
        setZoom(registry, set);
        const now = zoomNow(registry);
        if (now !== null && now > FIT_WIDTH_MOST) {
          set = 'fit-page';
          setZoom(registry, set);
        }
      }
    } catch {
      // The file was closed meanwhile: there is nothing left to fit.
      return;
    }
    if (left > 1) setTimeout(() => look(left - 1), ROOM_LOOK_MS);
  };
  setTimeout(() => look(ROOM_LOOKS), ROOM_LOOK_MS);
}

const SIDEBAR = 'panel:toggle-sidebar';

/**
 * EmbedPDF shows its sidebar as a bottom sheet over half the page whenever
 * the viewer itself is under 768 px wide, not only on a phone: a 1280×720
 * laptop at 125% with the tools pane open is that narrow (First Five,
 * 2026-10-31: the sheet covered the page and never followed it).
 */
const EMBED_SHEET_WIDTH = 768;

function sheetWidth(): boolean {
  if (globalThis.matchMedia?.(SHEET_QUERY).matches) return true;
  const viewer = globalThis.document?.querySelector<HTMLElement>('.embed-viewer');
  return !!viewer && viewer.clientWidth > 0 && viewer.clientWidth < EMBED_SHEET_WIDTH;
}

/** Whether the page thumbnails are showing. */
export function pagePanelOpen(registry: PluginRegistry): boolean {
  return commandActive(registry, SIDEBAR);
}

export function setPagePanel(registry: PluginRegistry, open: boolean): void {
  if (commandActive(registry, SIDEBAR) !== open) runCommand(registry, SIDEBAR);
}

/**
 * The page thumbnails of a file that comes back on screen (another tab, then
 * this one): as they were when it was left. Not where they would cover the
 * page (`sheetWidth`), as when a file is first opened.
 */
export function comeBackPanel(registry: PluginRegistry, open = getSettings().pagePanel): void {
  setPagePanel(registry, open && !sheetWidth());
}

/* ---- Night reading and page order --------------------------------------- */

/**
 * Pages light on dark: the page pictures inverted, their colours turned back.
 * And the words typed on a page, which the viewer shows as text and not as a
 * picture: black on the page's black, they were not to be seen. (3 is a text
 * box: `FREE_TEXT` in `textBoxes.ts`.)
 */
export const NIGHT_CSS = '.bg-bg-app :is(img, [data-annotation-type="3"] span) { filter: invert(0.92) hue-rotate(180deg); }';

/**
 * Two pages side by side, page 1 on the right: the spread's row reversed.
 * (EmbedPDF lays a spread out as a flex row inside the page scroller.)
 *
 * The row is found by how EmbedPDF 2.15.1 (pinned) writes it: a `div` with
 * no class and no attribute of its own but `style="display: flex;
 * justify-content: center; gap: …"`, holding the two pages, inside the
 * column of rows (`flex-direction: column`). The rule first looked for
 * `[data-spread]` and `.flex-row`, which that version never writes, so
 * "Right to left" changed nothing on the page (the settings proof,
 * 2026-12-21). A row of one page and the pages of "One page at a time"
 * (a row, not a column) are left as they are.
 */
export const RTL_SPREAD_CSS =
  '.bg-bg-app div[style*="flex-direction: column"] > div[style*="justify-content: center"]:not([style*="flex-direction"]):has(> :nth-child(2)), .bg-bg-app [data-spread] { flex-direction: row-reverse; }';

/** The stylesheet of ours named `name` in EmbedPDF's shadow root; made the first time it is asked for. */
export function styleIn(root: ShadowRoot, name: string): HTMLStyleElement {
  let style = root.querySelector<HTMLStyleElement>(`style[data-zood="${name}"]`);
  if (!style) {
    style = document.createElement('style');
    style.dataset.zood = name;
    root.append(style);
  }
  return style;
}

export function setNightReading(root: ShadowRoot | null | undefined, on: boolean): void {
  if (!root) return;
  styleIn(root, 'night').textContent = on ? NIGHT_CSS : '';
  // For what is ours on the pages, which that stylesheet does not reach: the box a text is typed in.
  root.host.toggleAttribute('data-night', on);
}

export function setSpreadDirection(root: ShadowRoot | null | undefined, rtl: boolean): void {
  if (root) styleIn(root, 'spread-direction').textContent = rtl ? RTL_SPREAD_CSS : '';
}

/** Whether two pages side by side have page 1 on the right now, which EmbedPDF's own sums know nothing of. */
export function spreadsFromRight(root: ShadowRoot | null | undefined): boolean {
  return !!root?.querySelector('style[data-zood="spread-direction"]')?.textContent;
}

/**
 * Whether the file asks to be read right to left (`/ViewerPreferences
 * /Direction /R2L`, as Arabic books made for print often do). Read straight
 * from the bytes: a catalog kept in a compressed object stream is not seen,
 * and that file then reads left to right, as before.
 */
export function declaresRightToLeft(bytes: ArrayBuffer): boolean {
  if (bytes.byteLength > 64 * 1024 * 1024) return false;
  const text = new TextDecoder('latin1').decode(bytes);
  return /\/Direction\s*\/R2L/.test(text);
}

/** Whether two-page spreads put page 1 on the right, for this file and these settings. */
export function spreadsRightToLeft(bytes: ArrayBuffer): boolean {
  const direction = getSettings().readingDirection;
  if (direction === 'document') return declaresRightToLeft(bytes);
  return direction === 'rtl';
}
