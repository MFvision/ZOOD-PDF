import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { capability } from '../embed/embedControl';
import { orReport } from '../core/failures';

/**
 * Radio buttons drawn by hand in Prepare form are one question: choosing one
 * takes the choice off the others.
 *
 * EmbedPDF gives each new button a field of its own, and joins two only when
 * one is renamed to the other's name in a panel the app does not show. So two
 * buttons drawn for "male" and "female" could both be on (break-test,
 * 2026-12-31). Here the buttons drawn while the tool stays in the hand are
 * joined as each is written into the file; the tool put away and taken again
 * starts the next question. The panel says so.
 */

/** EmbedPDF's tool for a radio button, and its number for a form field and for that kind of one. */
const RADIO_TOOL = 'formRadioButton';
const WIDGET = 20;
const RADIO = 3;

interface AnnotationEvent {
  type: string;
  documentId?: string;
  annotation?: { id: string; type: number; field?: { type?: number } };
  committed?: boolean;
}
interface AnnotationScope {
  getActiveTool(): { id: string } | null;
  getAnnotationById(id: string): unknown;
}
interface Annotation {
  forDocument(documentId: string): AnnotationScope;
  onAnnotationEvent(listener: (event: AnnotationEvent) => void): () => void;
  onActiveToolChange(listener: (event: { documentId: string; tool: { id: string } | null }) => void): () => void;
}
interface Form {
  shareField(id: string, withId: string, documentId: string): { toPromise(): Promise<boolean> };
}

/** Joins the radio buttons drawn in one go; returns the removal. */
export function installRadioGroups(registry: PluginRegistry): () => void {
  const annotation = capability<Annotation>(registry, 'annotation');
  const form = capability<Form>(registry, 'form');
  if (!annotation || !form) return () => {};
  /** The question being drawn: its buttons' ids, in the document it is in. */
  let drawing: { documentId: string; ids: Set<string> } | null = null;
  // Kept after the tool is put away: a button taken off with Undo and put
  // back with Redo is written as a new one, and goes back to its question.
  const questions = new Map<string, Set<string>>();

  const stopEvents = annotation.onAnnotationEvent(({ type, committed, documentId, annotation: made }) => {
    if (type !== 'create' || committed !== true || !documentId || made?.type !== WIDGET || made.field?.type !== RADIO) return;
    const scope = annotation.forDocument(documentId);
    let question = questions.get(made.id);
    if (!question) {
      if (scope.getActiveTool()?.id !== RADIO_TOOL) return;
      if (drawing?.documentId !== documentId) drawing = { documentId, ids: new Set() };
      question = drawing.ids;
      question.add(made.id);
      questions.set(made.id, question);
    }
    const other = [...question].find((id) => id !== made.id && scope.getAnnotationById(id));
    if (other) void orReport('radioJoin', () => form.shareField(made.id, other, documentId).toPromise());
  });
  const stopTool = annotation.onActiveToolChange(({ tool }) => {
    if (tool?.id !== RADIO_TOOL) drawing = null;
  });
  return () => {
    stopEvents();
    stopTool();
  };
}
