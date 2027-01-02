import { PdfStandardFont, standardFontCssProperties } from '@embedpdf/models';
import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { widthAtOne } from './textFace';
import type { FaceCss } from './textFace';

/**
 * The size of the letters in a form's text box that sets it by itself.
 *
 * A form may leave the size to the reader (`/DA (/Helv 0 Tf …)`): it is what
 * Acrobat gives a new field. The viewer took the 0 as it stands. A browser
 * types nothing into a box whose letters have no size, so every key pressed in
 * such a field was lost, and an Arabic answer, which the box itself shows, was
 * not to be seen (2027-01-02). The tests before it filled fields in by script,
 * which a browser does take.
 *
 * The size is the one the answer has afterwards: PDFium's own steps for what
 * PDFium draws once the field is left, and the core's for the rest
 * (`warraq-pdf/src/appearance.rs`, `AUTO_MAX`).
 */

/** The sizes PDFium tries for a field of one line, largest last. */
const STEPS = [4, 6, 8, 9, 10, 12, 14, 18, 20, 25, 30, 35, 40, 45, 50, 55, 60, 70, 80, 90, 100, 110, 120, 130, 144];
/** A line of Helvetica, for each point of its size. */
const LINE = 1.156;
/** What the core draws at most, and the room it leaves at each side. */
const MOST = 12;
const PADDING = 2;
const LEAST = 4;
/** No field shows more; measuring a book typed into one would take its time at every key. */
const MOST_MEASURED = 1000;

/** PDF field flags (ISO 32000-2, table 228), as the viewer hands them on. */
const MULTILINE = 1 << 12;
const COMB = 1 << 24;

/** A text field as the viewer has it. */
export interface FieldWidget {
  rect: { size: { width: number; height: number } };
  fontSize?: number;
  fontFamily?: number;
  strokeWidth?: number;
  field: { flag?: number; maxLen?: number; value?: string };
  /** Which pictures of it the file held, as it was opened; 0 for none. */
  appearanceModes?: number;
}

/** The size, in points, of `value` in the field. `widthOf` is how wide words are at size 1. */
export function fieldTextSize(widget: FieldWidget, value: string, widthOf = widthAtOne): number {
  if (Number.isFinite(widget.fontSize) && widget.fontSize! > 0) return widget.fontSize!;
  const flag = widget.field.flag ?? 0;
  if (flag & MULTILINE) return MOST;
  const { width, height } = widget.rect.size;
  const pdfiums = /^[\u0020-\u00ff]+$/.test(value);
  const edge = pdfiums ? (widget.strokeWidth ?? 0) : PADDING;
  const tall = (height - 2 * edge) / LINE;
  const words = value.slice(0, MOST_MEASURED);
  const boxes = flag & COMB ? (widget.field.maxLen ?? 0) : 0;
  const face = standardFontCssProperties(widget.fontFamily ?? PdfStandardFont.Unknown) as FaceCss;
  const wide = boxes > 0 ? width / boxes : (width - 2 * edge) / Math.max(0.001, words ? widthOf(face, words) : 0.001);
  const size = Math.min(tall, wide);
  if (!pdfiums) return Math.max(LEAST, Math.min(MOST, size)) || LEAST;
  return STEPS.filter((step) => step <= size).pop() ?? LEAST;
}

/** The globals the patched viewer asks (`FIELD_SIZE_GLOBAL` and `FIELD_OWN_GLOBAL` in `vite/embedPatches.ts`; a test holds them together). */
export const FIELD_SIZE_HOOK = '__warraqEmbedFieldSize';
export const FIELD_OWN_HOOK = '__warraqEmbedFieldOwn';

/** A field's value as it changes. */
type Changes = { onFieldValueChange?: (listener: (event: { annotationId: string; widget: FieldWidget }) => void) => () => void };

/**
 * Before a file is opened: the viewer asks as it draws a field. Returns the
 * removal.
 *
 * A form's own font most often holds only the letters the form came with.
 * PDFium writes a new answer in it all the same, and its picture of the field
 * has gaps or nothing: "Team" was gone once the field was left (2027-01-02).
 * The core puts the saved file right (`fix_appearances`); on the page, a field
 * in any but a standard font goes on showing its own box once it was filled in,
 * and so does one whose answer came without a picture: PDFium made that up.
 */
export function installFieldText(registry: PluginRegistry): () => void {
  const filled = new Set<string>();
  const form = registry.getPlugin('form')?.provides?.() as Changes | undefined;
  const stop = form?.onFieldValueChange?.(({ annotationId, widget }) => {
    if ((widget.fontFamily ?? PdfStandardFont.Unknown) === PdfStandardFont.Unknown) filled.add(annotationId);
  });
  const host = globalThis as Record<string, unknown>;
  const size = (widget: FieldWidget, value: unknown) => fieldTextSize(widget, typeof value === 'string' ? value : '');
  const own = (id: string, widget?: FieldWidget) =>
    filled.has(id) || (widget?.appearanceModes === 0 && widget.fontFamily === PdfStandardFont.Unknown && !!widget.field.value);
  host[FIELD_SIZE_HOOK] = size;
  host[FIELD_OWN_HOOK] = own;
  return () => {
    stop?.();
    if (host[FIELD_SIZE_HOOK] === size) delete host[FIELD_SIZE_HOOK];
    if (host[FIELD_OWN_HOOK] === own) delete host[FIELD_OWN_HOOK];
  };
}
