import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { capability, runCommand } from './embedControl';

/**
 * Delete, Backspace and Escape for the marks on the page.
 *
 * EmbedPDF has a bin button beside a selected mark and a button for each
 * drawing tool, and no key for either: a selected signature, text box,
 * rectangle, drawing, highlight or note stayed when Delete was pressed, and
 * Escape left the drawing tool in the hand, so the next drag on the page drew
 * another mark (the break-tests of 2026-12-31).
 *
 * The keys do what those buttons do, so a change reaches the file and Undo
 * the same way.
 */

interface Documents {
  getActiveDocumentId(): string | null;
}
interface Tracked {
  object: { id: string; pageIndex: number };
}
interface AnnotationScope {
  getSelectedAnnotations?(): Tracked[];
  /** A mark its file locks: EmbedPDF shows it and lets nobody change it. */
  isAnnotationLocked?(object: Tracked['object']): boolean;
  getActiveTool?(): { id: string } | null;
  setActiveTool(id: string | null): void;
}
interface Redaction {
  forDocument(id: string): { getSelectedPending?(): unknown };
}
interface Interaction {
  getDefaultMode(): string;
  forDocument(id: string): { getActiveMode(): string; activateDefaultMode(): void };
}
interface Ui {
  forDocument(id: string): { getOpenMenus?(): unknown[]; isModalOpen?(): boolean };
}

const DELETE_MARKS = 'annotation:delete-all-selected';
const DELETE_REDACTION = 'redaction:delete-selected';
/** The hand, which moves the page and draws nothing: Escape leaves it be. */
const HAND = 'panMode';

/** Asks a plugin about the open document; `otherwise` when it has none yet. */
function ask<T>(question: () => T, otherwise: T): T {
  try {
    return question();
  } catch {
    // EmbedPDF's plugins throw between one file closing and the next opening.
    return otherwise;
  }
}

const documentId = (registry: PluginRegistry) => capability<Documents>(registry, 'document-manager')?.getActiveDocumentId() ?? null;

/** Removes what is selected on the page, as its bin button does; false when nothing that can go is selected. */
export function deleteSelectedMarks(registry: PluginRegistry): boolean {
  const id = documentId(registry);
  if (!id) return false;
  // A redaction mark is kept by its own plugin, which counts what is waiting to be applied.
  if (ask(() => Boolean(capability<Redaction>(registry, 'redaction')?.forDocument(id).getSelectedPending?.()), false)) {
    runCommand(registry, DELETE_REDACTION);
    return true;
  }
  const scope = ask(() => capability<{ forDocument(id: string): AnnotationScope }>(registry, 'annotation')?.forDocument(id), undefined);
  const selected = ask(() => scope?.getSelectedAnnotations?.() ?? [], []);
  if (selected.length === 0 || selected.some(({ object }) => scope?.isAnnotationLocked?.(object))) return false;
  runCommand(registry, DELETE_MARKS);
  return true;
}

/** Whether one of EmbedPDF's own menus or dialogs is open: Escape is that one's. */
export function embedLayerOpen(registry: PluginRegistry): boolean {
  const id = documentId(registry);
  if (!id) return false;
  return ask(() => {
    const ui = capability<Ui>(registry, 'ui')?.forDocument(id);
    return (ui?.getOpenMenus?.().length ?? 0) > 0 || ui?.isModalOpen?.() === true;
  }, false);
}

/**
 * The tool that waits for a click or a drag on the page, by EmbedPDF's own
 * name for it, or null. A signature or stamp is in the hand once one is
 * picked in its list, not while the list is only open.
 */
export function toolInHand(registry: PluginRegistry): string | null {
  const id = documentId(registry);
  if (!id) return null;
  return ask(() => {
    const drawing = capability<{ forDocument(id: string): AnnotationScope }>(registry, 'annotation')?.forDocument(id).getActiveTool?.();
    if (drawing) return drawing.id;
    const interaction = capability<Interaction>(registry, 'interaction-manager');
    const mode = interaction?.forDocument(id).getActiveMode();
    return !interaction || mode === undefined || mode === HAND || mode === interaction.getDefaultMode() ? null : mode;
  }, null);
}

/** Whether the tool in the hand makes form fields: EmbedPDF names each of those "form…". */
export function formToolInHand(registry: PluginRegistry): boolean {
  return toolInHand(registry)?.startsWith('form') === true;
}

/** Calls back with that now and each time it changes; returns the unsubscribe. */
export function watchToolInHand(registry: PluginRegistry, onChange: (tool: string | null) => void): () => void {
  let last = toolInHand(registry);
  const read = () => {
    const now = toolInHand(registry);
    if (now === last) return;
    last = now;
    onChange(now);
  };
  const annotation = capability<Changes>(registry, 'annotation');
  const interaction = capability<{ onModeChange?(listener: (event: unknown) => void): () => void }>(registry, 'interaction-manager');
  const documents = capability<{ onActiveDocumentChanged?(listener: (event: unknown) => void): () => void }>(registry, 'document-manager');
  const subscriptions = [annotation?.onActiveToolChange?.(read), interaction?.onModeChange?.(read), documents?.onActiveDocumentChanged?.(read)];
  onChange(last);
  return () => subscriptions.forEach((unsubscribe) => unsubscribe?.());
}

/**
 * Puts the drawing tool away, and any other tool that waits for a click on
 * the page (a signature or stamp in the hand, marking for redaction, a new
 * form field); false when there is none.
 */
export function putToolAway(registry: PluginRegistry): boolean {
  const id = documentId(registry);
  if (!id) return false;
  return ask(() => {
    const annotation = capability<{ forDocument(id: string): AnnotationScope }>(registry, 'annotation')?.forDocument(id);
    if (annotation?.getActiveTool?.()) {
      annotation.setActiveTool(null);
      return true;
    }
    const interaction = capability<Interaction>(registry, 'interaction-manager');
    const mode = interaction?.forDocument(id).getActiveMode();
    if (!interaction || mode === undefined || mode === HAND || mode === interaction.getDefaultMode()) return false;
    interaction.forDocument(id).activateDefaultMode();
    return true;
  }, false);
}

interface Changes {
  onStateChange?(listener: (event: unknown) => void): () => void;
  onActiveToolChange?(listener: (event: unknown) => void): () => void;
}

/** Whether a mark is about to be put on the page, or is chosen there to be moved, sized or turned. */
function handOnPage(registry: PluginRegistry): boolean {
  const id = documentId(registry);
  if (!id) return false;
  return ask(() => {
    const scope = capability<{ forDocument(id: string): AnnotationScope }>(registry, 'annotation')?.forDocument(id);
    return Boolean(scope?.getActiveTool?.()) || (scope?.getSelectedAnnotations?.().length ?? 0) > 0;
  }, false);
}

/** Calls back with that now and each time it changes, for what must not lie over the page meanwhile; returns the unsubscribe. */
export function watchHandOnPage(registry: PluginRegistry, onChange: (busy: boolean) => void): () => void {
  let last = handOnPage(registry);
  const read = () => {
    const now = handOnPage(registry);
    if (now === last) return;
    last = now;
    onChange(now);
  };
  const annotation = capability<Changes>(registry, 'annotation');
  const documents = capability<{ onActiveDocumentChanged?(listener: (event: unknown) => void): () => void }>(registry, 'document-manager');
  const subscriptions = [annotation?.onStateChange?.(read), annotation?.onActiveToolChange?.(read), documents?.onActiveDocumentChanged?.(read)];
  onChange(last);
  return () => subscriptions.forEach((unsubscribe) => unsubscribe?.());
}
