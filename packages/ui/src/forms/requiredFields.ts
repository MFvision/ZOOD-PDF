import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { capability } from '../embed/embedControl';

/**
 * The required fields of the form on screen that are still empty, for a
 * gentle word after Save. EmbedPDF marks a required field and nothing more:
 * a form went out with one empty and nobody was told (2026-12-21).
 */

/** PDF field flag bit 2: the field must have a value when the form is sent (`/Ff` Required). */
const REQUIRED = 2;
/** PDF field flag bit 1: the person cannot change the field (`/Ff` ReadOnly). */
const READ_ONLY = 1;
/** EmbedPDF's annotation subtype of a form field's widget (`PdfAnnotationSubtype.WIDGET`). */
const WIDGET = 20;

interface Widget {
  type?: number;
  field?: { name?: string; alternateName?: string; flag?: number; value?: string; options?: { isSelected?: boolean }[] };
}

interface AnnotationState {
  byUid?: Record<string, { object?: Widget }>;
}

/** Whether a field's widget shows it filled: text typed, an option chosen, a box ticked. */
function filled(field: NonNullable<Widget['field']>): boolean {
  if (field.options?.some((option) => option.isSelected)) return true;
  const value = (field.value ?? '').trim();
  return value !== '' && value !== 'Off';
}

/** What a required-fields check found: how many fields the person can change are filled, and the names of the required ones that are not. */
export interface RequiredCheck {
  filled: number;
  empty: string[];
}

/** Reads the form as EmbedPDF holds it; a field of several widgets (radio buttons) is filled when any is. */
export function checkRequired(widgets: readonly Widget[]): RequiredCheck {
  const fields = new Map<string, { required: boolean; filled: boolean; own: boolean; label: string }>();
  for (const widget of widgets) {
    const field = widget.field;
    if (widget.type !== WIDGET || !field?.name) continue;
    const seen = fields.get(field.name) ?? { required: false, filled: false, own: true, label: field.alternateName || field.name };
    seen.required ||= ((field.flag ?? 0) & REQUIRED) !== 0;
    seen.filled ||= filled(field);
    // What the form's author filled in and locked is not the person's filling.
    seen.own &&= ((field.flag ?? 0) & READ_ONLY) === 0;
    fields.set(field.name, seen);
  }
  const all = [...fields.values()];
  return { filled: all.filter((field) => field.filled && field.own).length, empty: all.filter((field) => field.required && !field.filled).map((field) => field.label) };
}

/**
 * The required fields left empty in a form the person has begun to fill;
 * none for a form nobody has typed into (reading it is not filling it), or
 * when the view cannot say.
 */
export function emptyRequiredFields(registry: PluginRegistry | null): string[] {
  if (!registry) return [];
  try {
    const id = capability<{ getActiveDocumentId(): string | null }>(registry, 'document-manager')?.getActiveDocumentId();
    if (!id) return [];
    const state = capability<{ forDocument(id: string): { getState(): AnnotationState } }>(registry, 'annotation')?.forDocument(id).getState();
    const check = checkRequired(Object.values(state?.byUid ?? {}).map((entry) => entry.object ?? {}));
    return check.filled > 0 ? check.empty : [];
  } catch {
    return [];
  }
}
