import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { capability } from '../embed/embedControl';

/**
 * Prepare form's reach into the EmbedPDF view (ADR-0007): where each page is
 * on screen, so proposals can be drawn over it, and the form plugin's values,
 * so filling a field can recalculate the others. Typed here by hand, as the
 * rest of `embedControl.ts` is.
 */

type Unsubscribe = () => void;
type Hook<T> = (listener: (value: T) => void) => Unsubscribe;

interface PageLayout {
  pageIndex: number;
  rotatedWidth: number;
  rotatedHeight: number;
}

interface ScrollScope {
  getMetrics(): { renderedPageIndexes: number[] };
  getLayout(): { virtualItems: { pageLayouts: PageLayout[] }[] };
  scrollToPage(options: {
    pageNumber: number;
    pageCoordinates?: { x: number; y: number };
    behavior?: 'instant' | 'smooth' | 'auto';
  }): void;
}

interface DocumentManager {
  getActiveDocumentId(): string | null;
  onActiveDocumentChanged: Hook<unknown>;
}

interface FormScope {
  getFormValues(): Record<string, string>;
  setFormValues(values: Record<string, string>): { toPromise(): Promise<boolean> };
  onFieldValueChange: Hook<{
    annotationId: string;
    widget: { field?: { name?: string; value?: string } };
  }>;
  onStateChange: Hook<{ selectedFieldId: string | null }>;
}

interface FormCapability {
  forDocument(documentId: string): FormScope;
}

function activeDocument(registry: PluginRegistry): string | null {
  try {
    return capability<DocumentManager>(registry, 'document-manager')?.getActiveDocumentId() ?? null;
  } catch {
    return null;
  }
}

/** Calls `onChange` when another document becomes the one on screen. */
export function watchActiveDocument(registry: PluginRegistry, onChange: () => void): Unsubscribe {
  return (
    capability<DocumentManager>(registry, 'document-manager')?.onActiveDocumentChanged(() =>
      onChange(),
    ) ?? (() => {})
  );
}

/** The form plugin of the document on screen, or null without one. */
export function formScope(registry: PluginRegistry): FormScope | null {
  const id = activeDocument(registry);
  if (!id) return null;
  try {
    return capability<FormCapability>(registry, 'form')?.forDocument(id) ?? null;
  } catch {
    return null;
  }
}

interface HistoryScope {
  undo(): void;
  redo(): void;
  canUndo(): boolean;
  canRedo(): boolean;
}

/** The undo history of the document on screen, or null without one. */
export function formHistory(registry: PluginRegistry): HistoryScope | null {
  const id = activeDocument(registry);
  if (!id) return null;
  try {
    return capability<{ forDocument(id: string): HistoryScope }>(registry, 'history')?.forDocument(id) ?? null;
  } catch {
    return null;
  }
}

/** A page on screen: its box in the window, and its size in points as shown. */
export interface PageOnScreen {
  box: DOMRect;
  width: number;
  height: number;
}

function shadowRoot(): ShadowRoot | null {
  return document.querySelector('embedpdf-container')?.shadowRoot ?? null;
}

/**
 * Where each page EmbedPDF has drawn is on screen. Its scroller lays the
 * pages it renders out in order — rows of `renderedPageIndexes`, pages of each
 * row's `pageLayouts` — as `display:flex; justify-content:center` rows in a
 * column; those rows are found by their styles and matched up in that order.
 * When the two disagree the answer is empty, and nothing is drawn rather than
 * something drawn in the wrong place.
 */
export function pagesOnScreen(registry: PluginRegistry): Map<number, PageOnScreen> {
  const out = new Map<number, PageOnScreen>();
  const root = shadowRoot();
  const id = activeDocument(registry);
  if (!root || !id) return out;
  let layouts: PageLayout[];
  try {
    const scope = capability<{ forDocument(id: string): ScrollScope }>(
      registry,
      'scroll',
    )?.forDocument(id);
    if (!scope) return out;
    const items = scope.getLayout().virtualItems;
    layouts = scope.getMetrics().renderedPageIndexes.flatMap((i) => items[i]?.pageLayouts ?? []);
  } catch {
    return out;
  }
  // Within the page scroller: the page thumbnails beside it are laid out alike.
  const scroller = mainScroller(root) ?? root;
  const rows = [...scroller.querySelectorAll<HTMLElement>('div')].filter(
    (div) =>
      div.style.display === 'flex' &&
      div.style.justifyContent === 'center' &&
      (div.parentElement as HTMLElement | null)?.style.flexDirection === 'column',
  );
  const pages = rows.flatMap((row) => [...row.children] as HTMLElement[]);
  if (pages.length !== layouts.length) return out;
  pages.forEach((page, k) => {
    const layout = layouts[k];
    if (!layout) return;
    out.set(layout.pageIndex, {
      box: page.getBoundingClientRect(),
      width: layout.rotatedWidth,
      height: layout.rotatedHeight,
    });
  });
  return out;
}

/** The part of the window EmbedPDF scrolls its pages in. */
/** EmbedPDF's page scroller: the one element it scrolls by style. */
function mainScroller(root: ShadowRoot): HTMLElement | undefined {
  return [...root.querySelectorAll<HTMLElement>('div')].find((div) => div.style.overflow === 'auto');
}

export function viewportBox(): DOMRect | null {
  const root = shadowRoot();
  if (!root) return null;
  return mainScroller(root)?.getBoundingClientRect() ?? null;
}

/** Brings a point of a page (in points) into view. */
export function showPagePoint(registry: PluginRegistry, page: number, x: number, y: number): void {
  const id = activeDocument(registry);
  if (!id) return;
  try {
    capability<{ forDocument(id: string): ScrollScope }>(registry, 'scroll')
      ?.forDocument(id)
      .scrollToPage({ pageNumber: page + 1, pageCoordinates: { x, y }, behavior: 'smooth' });
  } catch {
    /* no document on screen */
  }
}

/** Inputs whose `value` is the text typed: not check boxes, radio buttons or lists. */
const TYPED = new Set(['', 'text', 'search', 'tel', 'email', 'number', 'url']);

/**
 * Calls `onCommit` with a field's name when a value typed into it is
 * committed: EmbedPDF edits each field in an input named after it, and the
 * value is committed when that input loses the focus — to the next field, or
 * anywhere else. For a field typed into, `typed` is the text it held then:
 * the engine hears of it a moment later, and by then the person may be
 * typing something else there. Returns the unsubscribe.
 */
export function watchCommits(onCommit: (name: string, typed?: string) => void): Unsubscribe {
  const root = shadowRoot();
  if (!root) return () => {};
  const left = (event: Event) => {
    const target = event.target;
    if (target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && TYPED.has(target.type))) {
      if (target.name) onCommit(target.name, target.value);
    } else if ((target instanceof HTMLInputElement || target instanceof HTMLSelectElement) && target.name) {
      onCommit(target.name);
    }
  };
  root.addEventListener('focusout', left, true);
  return () => root.removeEventListener('focusout', left, true);
}

/** The box of the page the cursor is in, when it takes typed text. */
export function boxTypedInto(): HTMLInputElement | HTMLTextAreaElement | null {
  const active = shadowRoot()?.activeElement;
  if (active instanceof HTMLTextAreaElement) return active;
  return active instanceof HTMLInputElement && TYPED.has(active.type) ? active : null;
}

/** Whether the field named `name` is being typed into now: the cursor is in its box. */
export function typingInto(name: string): boolean {
  return boxTypedInto()?.name === name;
}

/**
 * Calls `onFocus` with a field of the page typed into when the cursor enters
 * it, and with null when it leaves or is typed into: for what is offered
 * under an empty field. When the page moves with the cursor still in the
 * field, it is called with the field again, so what is offered moves with
 * it, or with null once the field is out of view. Returns the unsubscribe.
 */
export function watchFocus(onFocus: (input: HTMLInputElement | HTMLTextAreaElement | null) => void): Unsubscribe {
  const root = shadowRoot();
  if (!root) return () => {};
  const typedField = (target: unknown): HTMLInputElement | HTMLTextAreaElement | null =>
    (target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && TYPED.has(target.type))) && target.name ? target : null;
  const entered = (event: Event) => onFocus(typedField(event.target));
  const gone = () => onFocus(null);
  // The view settles on its own after a field takes the cursor (a side panel
  // opening, a zoom to fit): hidden on every scroll, what was typed before
  // vanished a moment after it was shown, with the cursor still in the empty
  // field, and came back only when the field was left and entered again.
  const moved = () => {
    const input = typedField(root.activeElement);
    if (!input) return onFocus(null);
    const box = input.getBoundingClientRect();
    const view = mainScroller(root)?.getBoundingClientRect();
    const inView = !view || (box.bottom > view.top && box.top < view.bottom && box.right > view.left && box.left < view.right);
    onFocus(inView ? input : null);
  };
  root.addEventListener('focusin', entered, true);
  root.addEventListener('focusout', gone, true);
  root.addEventListener('input', gone, true);
  root.addEventListener('scroll', moved, true);
  return () => {
    root.removeEventListener('focusin', entered, true);
    root.removeEventListener('focusout', gone, true);
    root.removeEventListener('input', gone, true);
    root.removeEventListener('scroll', moved, true);
  };
}

/**
 * Calls `onChange` whenever EmbedPDF's view moves: a scroll, a zoom, a
 * resize, a new layout. Returns the unsubscribe.
 */
export function watchView(registry: PluginRegistry, onChange: () => void): Unsubscribe {
  const root = shadowRoot();
  const scroll = () => onChange();
  root?.addEventListener('scroll', scroll, true);
  window.addEventListener('resize', scroll);
  const zoom = capability<{ onZoomChange: Hook<unknown> }>(registry, 'zoom')?.onZoomChange(scroll);
  const layout = capability<{ onLayoutChange: Hook<unknown> }>(registry, 'scroll')?.onLayoutChange(
    scroll,
  );
  // Tiles and toolbars settle a moment after a change; look again then.
  const timer = window.setInterval(scroll, 400);
  return () => {
    root?.removeEventListener('scroll', scroll, true);
    window.removeEventListener('resize', scroll);
    zoom?.();
    layout?.();
    window.clearInterval(timer);
  };
}
