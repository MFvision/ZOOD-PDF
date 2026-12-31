import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { prefersReducedMotion } from '../components/useReducedMotion';
import { scrollerRound } from '../edit/followPress';
import { shortcutLetter } from '../shell/shortcutEcho';
import { isCovered, isEditable } from '../shell/typing';
import { capability, embedRoot } from './embedControl';
import { styleIn } from './embedSettings';
import { chosenTextBox, drawnPages, FREE_TEXT, sheetOf, watchTextBoxes } from './textBoxes';
import type { Sheet, TextObject } from './textBoxes';

/**
 * Where Warraq's own things lie among the viewer's pages, and what a press
 * there is on.
 *
 * The box a person types in, the line round a chosen text and its tools are
 * the app's, in its own document and its own styles; but they belong on the
 * page, and go with it as it is scrolled. So the viewer's column of pages is
 * given a `<slot>`, and what is put in it is shown there: nothing has to
 * follow a scroll, or be cut off where the pages end.
 */

export const TEXT_SLOT = 'zood-text';

/* --------------------------------------------------------- among the pages */

let column: HTMLElement | null = null;

/** The column of pages, which the viewer moves under its window: found by how EmbedPDF 2.15.1 (pinned) centres it. */
function pagesColumn(): HTMLElement | null {
  if (column?.isConnected) return column;
  const all = embedRoot()?.querySelectorAll<HTMLElement>('.bg-bg-app div') ?? [];
  column = [...all].find(({ style }) => style.position === 'relative' && style.marginLeft === 'auto') ?? null;
  return column;
}

/** Gives the pages a place for what is ours, if they have none: the viewer makes its column anew for some layouts. */
export function giveSlot(): void {
  const pages = pagesColumn();
  if (!pages || pages.querySelector(`:scope > slot[name="${TEXT_SLOT}"]`)) return;
  const slot = document.createElement('slot');
  slot.name = TEXT_SLOT;
  pages.append(slot);
}

/** A place in the window as points of a page: from its top left corner, as it is seen. */
export function onSheet({ clientX, clientY }: { clientX: number; clientY: number }, sheet: Sheet): { x: number; y: number } | null {
  const corner = pagesColumn()?.getBoundingClientRect();
  if (!corner) return null;
  return { x: (clientX - corner.left - sheet.x) / sheet.scale, y: (clientY - corner.top - sheet.y) / sheet.scale };
}

/** The page a place in the window is on, and where on it; `null` between the pages. */
export function pageUnder(registry: PluginRegistry, place: { clientX: number; clientY: number }): { sheet: Sheet; at: { x: number; y: number } } | null {
  for (const page of drawnPages(registry)) {
    const sheet = sheetOf(registry, page);
    const at = sheet && onSheet(place, sheet);
    if (at && at.x >= 0 && at.y >= 0 && at.x <= sheet.size.width && at.y <= sheet.size.height) return { sheet, at };
  }
  return null;
}

/* --------------------------------------------------------- what is pressed */

/** What lies on a page and takes a press for itself: a mark, a form's field, a link, and all of ours. */
const ON_A_PAGE = '[data-no-interaction], input, textarea, select, button, a[href]';

/** Whether a press with this path is on the pages, and on nothing that lies on them. */
export function onBarePage(path: readonly EventTarget[]): boolean {
  const pages = pagesColumn();
  return pages !== null && path.includes(pages) && !path.some((one) => one instanceof Element && one.matches(ON_A_PAGE));
}

/** The text box a press with this path is on: the viewer's elements say which mark they show (`vite/embedPatches.ts`). */
export function textBoxAt(path: readonly EventTarget[]): string | null {
  const mark = path.find((one): one is HTMLElement => one instanceof HTMLElement && one.dataset.annotation !== undefined);
  return mark?.dataset.annotationType === String(FREE_TEXT) ? (mark.dataset.annotation ?? null) : null;
}

/** What has keys of its own among all that can have the keyboard on a page. */
const OWN_KEYS = 'select, button, a[href], [role="listbox"], [role="option"]';

interface ViewerUi {
  forDocument(documentId: string): { getOpenMenus(): readonly unknown[]; isModalOpen(): boolean };
}

/** Whether one of the viewer's own menus or windows is open. They are in its own part of the page, where `document` finds nothing. */
function embedLayerOpen(registry: PluginRegistry): boolean {
  try {
    const id = capability<{ getActiveDocumentId(): string | null }>(registry, 'document-manager')?.getActiveDocumentId();
    const ui = id ? capability<ViewerUi>(registry, 'ui')?.forDocument(id) : undefined;
    return ui !== undefined && (ui.getOpenMenus().length > 0 || ui.isModalOpen());
  } catch {
    // Between two files the plugins have none, and say so by throwing.
    return false;
  }
}

/**
 * Whether a key is about what is on the pages: pressed on them, on what is
 * ours there (`layer`), or with the keyboard nowhere. In a field, a menu, a
 * pane or a dialog it is that one's, and while anything is open over the
 * pages it is about that: Delete in front of the viewer's Print window took
 * away the chosen text behind it (2026-12-31).
 */
export function isForPages(registry: PluginRegistry, event: KeyboardEvent, layer: HTMLElement | null): boolean {
  if (isCovered() || embedLayerOpen(registry)) return false;
  const path = event.composedPath();
  const [at] = path;
  if (at === document.body || at === document.documentElement) return true;
  if (layer && path.includes(layer)) return true;
  const pages = pagesColumn();
  const view = pages && scrollerRound(pages);
  return !!view && path.includes(view) && at instanceof HTMLElement && !isEditable(at) && !at.closest(OWN_KEYS);
}

/** A key that writes something: a letter, or what was copied. AltGr, which many letters need, says it is Ctrl and Alt. */
export function writes(event: KeyboardEvent): boolean {
  if (event.isComposing) return false;
  if (event.getModifierState('AltGraph')) return event.key.length === 1;
  if (event.altKey) return false;
  if (event.ctrlKey || event.metaKey) return shortcutLetter(event) === 'v';
  return event.key.length === 1 || event.key === 'Dead';
}

/* ------------------------------------------------ the viewer's own drawing */

/** The rule for one mark. Its id is the file's, and may be anything. */
const markCalled = (id: string) => `[data-annotation="${CSS.escape(id)}"]`;

/** The words of a text box as the viewer shows them: what the keyboard reaches on the page. */
export function wordsOn(id: string): HTMLElement | null {
  return embedRoot()?.querySelector<HTMLElement>(`${markCalled(id)} [tabindex]`) ?? null;
}

/** Puts the page's own words out of sight while they are typed again; `null` brings them back. */
export function hideWords(id: string | null): void {
  const root = embedRoot();
  if (root) styleIn(root, 'typing').textContent = id === null ? '' : `${markCalled(id)} > div:first-child { visibility: hidden; }`;
}

/**
 * How the words of a text box look while a hand has them, in the viewer's own
 * drawing: lifted, with the same soft shadow as a text in Edit; set down; or
 * gliding back to where they were (`HELD_CSS`).
 */
export type Held = 'held' | 'landing' | 'returning';

/** As long as the glide back takes (`--duration-regular`), and a little over. */
const SETTLES_MS = 300;
let settling: ReturnType<typeof setTimeout> | undefined;

export function showHeld(id: string, how: Held): void {
  const mark = embedRoot()?.querySelector<HTMLElement>(markCalled(id));
  if (!mark) return;
  clearTimeout(settling);
  const calm = prefersReducedMotion();
  if (how === 'held') mark.dataset.held = calm ? 'still' : how;
  else if (calm) delete mark.dataset.held;
  else {
    mark.dataset.held = how;
    settling = setTimeout(() => {
      if (mark.dataset.held === how) delete mark.dataset.held;
    }, SETTLES_MS);
  }
}

/** The look of the above, for the viewer's shadow root (`installThemeStyles`): none of it reaches in from the app's own styles. */
export const HELD_CSS = `
[data-annotation]:is([data-held="held"], [data-held="still"]) > div:first-child { filter: drop-shadow(0 4px 4px rgb(0 0 0 / 30%)); }
[data-annotation]:is([data-held="held"], [data-held="landing"]) > div:first-child { transition: filter var(--duration-quick) var(--ease-out); }
[data-annotation][data-held="returning"] > div:first-child {
  transition:
    filter var(--duration-quick) var(--ease-out),
    left var(--duration-regular) var(--ease-out),
    top var(--duration-regular) var(--ease-out);
}
`;

/* ------------------------------------------------------- what is to be shown */

/** What React asks of the viewer (`useSyncExternalStore`): the same answer until something is another. */
export interface TextView {
  watch: (onChange: () => void) => () => void;
  /** The text box that is chosen, if one is and it can be changed. */
  chosen: () => TextObject | null;
  sheet: (page: number) => Sheet | null;
}

const isSame = (a: Sheet, b: Sheet) =>
  a.document === b.document &&
  a.page === b.page &&
  a.turns === b.turns &&
  a.scale === b.scale &&
  a.x === b.x &&
  a.y === b.y &&
  a.stored.width === b.stored.width &&
  a.stored.height === b.stored.height;

export function textViewOf(registry: PluginRegistry): TextView {
  let last: Sheet | null = null;
  return {
    watch: (onChange) => watchTextBoxes(registry, onChange),
    chosen: () => chosenTextBox(registry),
    sheet(page) {
      const now = sheetOf(registry, page);
      if (!now || !last || !isSame(now, last)) last = now;
      return last;
    },
  };
}
