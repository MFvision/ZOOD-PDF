import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { capability, runCommand } from './embedControl';

/**
 * Delete and Backspace for the marks on the page.
 *
 * EmbedPDF has a bin button beside a selected mark and no key for it: a
 * selected signature, text box, rectangle, drawing, highlight or note stayed
 * when Delete was pressed (the break-tests of 2026-12-31).
 *
 * The key does what the bin button does, so the change reaches the file and
 * Undo the same way.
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
}
interface Redaction {
  forDocument(id: string): { getSelectedPending?(): unknown };
}

const DELETE_MARKS = 'annotation:delete-all-selected';
const DELETE_REDACTION = 'redaction:delete-selected';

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
