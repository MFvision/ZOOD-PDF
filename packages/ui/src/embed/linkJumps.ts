import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { capability } from './embedControl';

/**
 * Two things every reader does with a link, which EmbedPDF's view does not:
 *
 * 1. One click follows it. EmbedPDF *selects* a link on a click, as a thing
 *    to edit, and offers "Go to link" in a small bar beside Delete: two
 *    clicks to follow a table of contents, with Delete one slip away. Here a
 *    plain click on a link that is in the file follows it; Alt+click selects
 *    it for editing, as does a click on a link just drawn.
 * 2. Back and forward. After a jump — a link, a bookmark, Go to page, a page
 *    picked in the Pages panel — the place the person came from is kept, so
 *    Alt+Left returns to it and Alt+Right goes on again.
 */

/** EmbedPDF's number for a link among the kinds of annotation (`PdfAnnotationSubtype.LINK`). */
const LINK = 2;
/** A click and the selection it makes are this close together. */
const CLICK_MS = 600;
/** A move to the page beside the current one is reading on, not a jump. */
const JUMP_PAGES = 2;
/** How many places are kept. */
const KEPT = 50;

interface Tracked {
  object: { id: string; type: number; pageIndex: number; target?: unknown };
  commitState?: string;
}
interface AnnotationScope {
  getSelectedAnnotations?(): Tracked[];
  deselectAnnotation?(): void;
  getActiveTool?(): unknown;
  navigateTarget?(target: unknown): unknown;
}
interface Annotation {
  forDocument(documentId: string): AnnotationScope;
  onStateChange?(listener: (event: unknown) => void): () => void;
}
interface Documents {
  getActiveDocumentId(): string | null;
  onActiveDocumentChanged?(listener: () => void): () => void;
}
interface ScrollOptions {
  pageNumber: number;
  behavior?: ScrollBehavior;
}
interface ScrollPlugin {
  scrollToPage?: (options: ScrollOptions, documentId?: string) => void;
  getCurrentPage?: (documentId?: string) => number;
}

/** Whether the selection is one link that a click should follow rather than select. */
export function followable(selected: readonly Tracked[], toolActive: boolean): Tracked | null {
  if (toolActive || selected.length !== 1) return null;
  const only = selected[0]!;
  if (only.object.type !== LINK || !only.object.target) return null;
  // A link drawn or changed in this sitting is the person's work in hand: it stays selectable.
  return only.commitState === undefined || only.commitState === 'synced' ? only : null;
}

/** The places the person jumped from, and the ones they came back from. */
export class Places {
  private back: number[] = [];
  private forward: number[] = [];

  /** A jump from `from` to `to`: kept when it is more than reading on. */
  jumped(from: number, to: number): void {
    if (Math.abs(to - from) < JUMP_PAGES) return;
    if (this.back[this.back.length - 1] !== from) this.back.push(from);
    if (this.back.length > KEPT) this.back.shift();
    this.forward = [];
  }

  /** The page to go back to from `current`, or null. */
  goBack(current: number): number | null {
    const page = this.back.pop();
    if (page === undefined) return null;
    this.forward.push(current);
    return page;
  }

  /** The page to go forward to from `current`, or null. */
  goForward(current: number): number | null {
    const page = this.forward.pop();
    if (page === undefined) return null;
    this.back.push(current);
    return page;
  }

  clear(): void {
    this.back = [];
    this.forward = [];
  }
}

export interface LinkJumps {
  /** Back to where the last jump came from; false when there is nowhere. */
  back(): boolean;
  forward(): boolean;
  stop(): void;
}

/** Follows links on one click and keeps the places jumped from. */
export function installLinkJumps(registry: PluginRegistry): LinkJumps {
  const annotation = capability<Annotation>(registry, 'annotation');
  const documents = capability<Documents>(registry, 'document-manager');
  const scroll = registry.getPlugin('scroll') as ScrollPlugin | null;
  const places = new Places();
  const undo: (() => void)[] = [];

  // --- one click follows ---------------------------------------------------
  let clicked = 0;
  const pointer = (event: PointerEvent) => {
    clicked = event.button === 0 && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey ? performance.now() : 0;
  };
  window.addEventListener('pointerdown', pointer, true);
  undo.push(() => window.removeEventListener('pointerdown', pointer, true));

  const selectionChanged = () => {
    if (performance.now() - clicked > CLICK_MS) return;
    const id = documents?.getActiveDocumentId();
    if (!id || !annotation) return;
    let scope: AnnotationScope;
    try {
      scope = annotation.forDocument(id);
    } catch {
      return;
    }
    const link = followable(scope.getSelectedAnnotations?.() ?? [], Boolean(scope.getActiveTool?.()));
    if (!link) return;
    clicked = 0;
    scope.deselectAnnotation?.();
    scope.navigateTarget?.(link.object.target);
  };
  const off = annotation?.onStateChange?.(selectionChanged);
  if (off) undo.push(off);

  // --- back and forward ----------------------------------------------------
  let own = false;
  const jump = scroll?.scrollToPage;
  if (scroll && jump) {
    scroll.scrollToPage = function (options, documentId) {
      if (!own) {
        try {
          const from = scroll.getCurrentPage?.(documentId);
          if (typeof from === 'number') places.jumped(from, options.pageNumber);
        } catch {
          // No document in the plugin yet: nothing to come back to.
        }
      }
      jump.call(scroll, options, documentId);
    };
    undo.push(() => {
      scroll.scrollToPage = jump;
    });
  }
  const offDocument = documents?.onActiveDocumentChanged?.(() => places.clear());
  if (offDocument) undo.push(offDocument);

  const go = (to: (current: number) => number | null): boolean => {
    if (!scroll?.scrollToPage) return false;
    let current: number | undefined;
    try {
      current = scroll.getCurrentPage?.();
    } catch {
      return false;
    }
    if (typeof current !== 'number') return false;
    const page = to(current);
    if (page === null) return false;
    own = true;
    try {
      scroll.scrollToPage({ pageNumber: page, behavior: 'instant' });
    } finally {
      own = false;
    }
    return true;
  };

  return {
    back: () => go((current) => places.goBack(current)),
    forward: () => go((current) => places.goForward(current)),
    stop: () => undo.forEach((step) => step()),
  };
}

const installed = new WeakMap<PluginRegistry, LinkJumps>();

/** The one link-and-places helper of a viewer, made on first use. */
export function linkJumpsIn(registry: PluginRegistry): LinkJumps {
  const known = installed.get(registry);
  if (known) return known;
  const made = installLinkJumps(registry);
  const jumps: LinkJumps = {
    ...made,
    stop: () => {
      made.stop();
      installed.delete(registry);
    },
  };
  installed.set(registry, jumps);
  return jumps;
}
