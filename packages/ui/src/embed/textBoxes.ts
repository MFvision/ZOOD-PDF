import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import type { CSSProperties } from 'react';
import type { Extent, Shift } from '../edit/blockGeometry';
import { inPx, NO_SHIFT } from '../edit/blockGeometry';
import type { ParagraphBox } from '../edit/geometry';
import { directionOf } from '../edit/typeset';
import { capability, embedRoot } from './embedControl';
import { spreadsFromRight } from './embedSettings';
import { around, boxFor, keptIn, movedOnto, needsShaping, resizedFrom, seenPlace, seenSize, settingOf, shiftToSeen, shiftToStored, storedPlace } from './textBox';
import type { EmbedRect, SeenPlace, Side, StoredPlace } from './textBox';
import { baselineIn, cssFor, widthsOf } from './textFace';
import { quarterTurns } from './turnSelected';

/**
 * The text boxes of the file in the reading view: what they are, which one is
 * chosen, and changing them. The viewer keeps them (`annotation`, its plugin),
 * writes them into the file and has their Undo; what the person sees and
 * presses on the page is ours (`EmbedTextLayer.tsx`).
 */

/** PDF's own number for a text box (`PdfAnnotationSubtype.FREETEXT`). */
export const FREE_TEXT = 3;
/** The viewer's tool for them: Comment › Text box and Fill & sign › Type on the page are one. */
export const TEXT_TOOL = 'freeText';

/** One with a line to what it is about is another tool's, with corners of its own to pull. */
const CALLOUT = 'FreeTextCallout';

/** A text box as the viewer keeps it: as much of `PdfFreeTextAnnoObject` as is used here. */
export interface TextObject extends StoredPlace {
  id: string;
  type: number;
  pageIndex: number;
  intent?: string;
  contents?: string;
  fontSize: number;
  fontFamily: number;
  fontColor?: string;
  /** 0 left, 1 in the middle, 2 right. */
  textAlign?: number;
  /** 0 top, 1 middle, 2 bottom. */
  verticalAlign?: number;
  /** Its paper: a colour, or `transparent`. */
  color?: string;
  backgroundColor?: string;
}

/** How the words of a new text look: what the tool was last set to. */
export type Look = Pick<TextObject, 'fontSize' | 'fontFamily' | 'fontColor' | 'color'>;

interface Tracked {
  object: TextObject;
}
interface Scope {
  getSelectedAnnotations(): Tracked[];
  isInGroup(id: string): boolean;
  hasAttachedLinks(id: string): boolean;
  getAnnotationById(id: string): Tracked | null;
  getState(): { pages: Readonly<Record<number, readonly string[]>>; byUid: Readonly<Record<string, Tracked>> };
  isAnnotationInteractive(object: TextObject): boolean;
  isAnnotationStructurallyLocked(object: TextObject): boolean;
  isAnnotationContentLocked(object: TextObject): boolean;
  createAnnotation(page: number, object: Record<string, unknown>): void;
  updateAnnotation(page: number, id: string, patch: Record<string, unknown>): void;
  deleteAnnotation(page: number, id: string): void;
  selectAnnotation(page: number, id: string): void;
  deselectAnnotation(): void;
  getActiveTool(): { id?: string } | null;
  setActiveTool(id: string | null): void;
}
type Hook = (listener: () => void) => () => void;
interface Annotation {
  forDocument(documentId: string): Scope;
  getTool(id: string): { defaults: Record<string, unknown> } | undefined;
  onStateChange: Hook;
}
/** What the plugin has besides its capability, for the handles it draws itself (`annotation-container`). */
interface AnnotationPlugin {
  startDrag(documentId: string, what: { annotationIds: string[]; pageSize: Extent }): void;
  updateDrag(documentId: string, by: { x: number; y: number }): { x: number; y: number };
  commitDrag(documentId: string): void;
  cancelDrag(documentId: string): void;
}
interface OpenDocument {
  id: string;
  permissions?: number;
  isOwnerUnlocked?: boolean;
  pages?: readonly { size: Extent }[];
}
interface Documents {
  getActiveDocument(): OpenDocument | null;
  onActiveDocumentChanged: Hook;
}
/** A row of pages as the viewer lays them out, in points: one, or two side by side. */
interface PageRow {
  width: number;
  pageLayouts: readonly { pageIndex: number; x: number; rotatedWidth: number }[];
}
interface Scroll {
  forDocument(documentId: string): {
    getRectPositionForPage(page: number, rect: EmbedRect): EmbedRect | null;
    getLayout(): { virtualItems: readonly PageRow[] };
    getMetrics(): { renderedPageIndexes: readonly number[] };
  };
  onLayoutChange: Hook;
}

/** A page of the open file, as the person sees it. */
export interface Sheet {
  document: string;
  page: number;
  /** How large it is, in points; and as it is stored, before it is turned. */
  size: Extent;
  stored: Extent;
  turns: number;
  /** CSS px per point. */
  scale: number;
  /** Where it is among the pages, in px. */
  x: number;
  y: number;
}

/** The annotation plugin of the file on screen, or `null` when there is none. */
function openIn(registry: PluginRegistry) {
  try {
    const document = capability<Documents>(registry, 'document-manager')?.getActiveDocument();
    const annotation = capability<Annotation>(registry, 'annotation');
    if (!document || !annotation) return null;
    return { document, annotation, scope: annotation.forDocument(document.id) };
  } catch {
    // Between two files the plugins have none, and say so by throwing.
    return null;
  }
}

/** PDF permission bit 6: comments may be added and changed (`PdfPermissionFlag.ModifyAnnotations`). */
const MODIFY_PERMISSION = 32;

export function isTextBox(object: { type: number; intent?: string }): object is TextObject {
  return object.type === FREE_TEXT && object.intent !== CALLOUT;
}

/** The hostile and the broken end here: a size or a place that is no number is not worked with. */
function isSound({ rect, fontSize }: TextObject): boolean {
  return [rect?.origin?.x, rect?.origin?.y, rect?.size?.width, rect?.size?.height, fontSize].every(Number.isFinite) && fontSize > 0;
}

function allows({ permissions, isOwnerUnlocked }: OpenDocument): boolean {
  return typeof permissions !== 'number' || isOwnerUnlocked === true || (permissions & MODIFY_PERMISSION) !== 0;
}

/** Whether the open file lets words be put on its pages: one protected against it takes them without a word, and keeps none. */
export function mayType(registry: PluginRegistry): boolean {
  const open = openIn(registry);
  return open !== null && allows(open.document);
}

function canChange({ document, scope }: NonNullable<ReturnType<typeof openIn>>, object: TextObject): boolean {
  return allows(document) && scope.isAnnotationInteractive(object) && !scope.isAnnotationStructurallyLocked(object) && !scope.isAnnotationContentLocked(object);
}

/** The text box named `id`, if it is one that has our tools: it can be moved and changed. */
export function textBox(registry: PluginRegistry, id: string): TextObject | null {
  const open = openIn(registry);
  try {
    const object = open?.scope.getAnnotationById(id)?.object;
    return open && object && isTextBox(object) && isSound(object) && canChange(open, object) ? object : null;
  } catch {
    // The file is on its way in or out, and its marks are not there.
    return null;
  }
}

/** The one text box that is chosen; `null` when it is something else, or more than one. */
export function chosenTextBox(registry: PluginRegistry): TextObject | null {
  try {
    const chosen = openIn(registry)?.scope.getSelectedAnnotations() ?? [];
    return chosen.length === 1 ? textBox(registry, chosen[0]!.object.id) : null;
  } catch {
    // As above.
    return null;
  }
}

/** Chosen together with others, or one of a group: it goes where they go, and that is the viewer's to do. */
export function isWithOthers(registry: PluginRegistry, { id }: TextObject): boolean {
  const scope = openIn(registry)?.scope;
  const chosen = scope?.getSelectedAnnotations() ?? [];
  return scope?.isInGroup(id) === true || (chosen.length > 1 && chosen.some(({ object }) => object.id === id));
}

/** Whether a link is put on the text. */
export function isLinked(registry: PluginRegistry, { id }: TextObject): boolean {
  return openIn(registry)?.scope.hasAttachedLinks(id) === true;
}

export function sheetOf(registry: PluginRegistry, page: number): Sheet | null {
  const open = openIn(registry);
  const stored = open?.document.pages?.[page]?.size;
  if (!open || !stored) return null;
  const turns = quarterTurns(registry, page);
  const size = seenSize(stored, turns);
  let place: EmbedRect | null | undefined;
  let row: PageRow | undefined;
  try {
    const scroll = capability<Scroll>(registry, 'scroll')?.forDocument(open.document.id);
    place = scroll?.getRectPositionForPage(page, { origin: { x: 0, y: 0 }, size: stored });
    row = scroll?.getLayout().virtualItems.find(({ pageLayouts }) => pageLayouts.some((one) => one.pageIndex === page));
  } catch {
    // The file is open and its pages are not laid out yet.
    return null;
  }
  if (!place || !(place.size.width > 0) || !(size.width > 0)) return null;
  const scale = place.size.width / size.width;
  return { document: open.document.id, page, size, stored, turns, scale, x: place.origin.x + turnedRound(row, page) * scale, y: place.origin.y };
}

/** The pages the viewer has drawn, the ones on screen among them; 0-based. */
export function drawnPages(registry: PluginRegistry): readonly number[] {
  const open = openIn(registry);
  try {
    return (open && capability<Scroll>(registry, 'scroll')?.forDocument(open.document.id).getMetrics().renderedPageIndexes) ?? [];
  } catch {
    // As in `sheetOf`.
    return [];
  }
}

/**
 * How much further right a page is than the viewer has it, in points: two
 * pages side by side are shown with page 1 on the right by a stylesheet of
 * ours (`setSpreadDirection`), which its sums know nothing of.
 */
function turnedRound(row: PageRow | undefined, page: number): number {
  const own = row?.pageLayouts.find((one) => one.pageIndex === page);
  if (!row || !own || row.pageLayouts.length < 2 || !spreadsFromRight(embedRoot())) return 0;
  return row.width - 2 * own.x - own.rotatedWidth;
}

/** Calls back whenever a text box, what is chosen, the page's place or the open file may be another; returns the unsubscribe. */
export function watchTextBoxes(registry: PluginRegistry, onChange: () => void): () => void {
  const stops = [
    capability<Annotation>(registry, 'annotation')?.onStateChange(onChange),
    capability<Documents>(registry, 'document-manager')?.onActiveDocumentChanged(onChange),
    capability<Scroll>(registry, 'scroll')?.onLayoutChange(onChange),
    capability<{ onZoomChange?: Hook }>(registry, 'zoom')?.onZoomChange?.(onChange),
    capability<{ onRotateChange?: Hook }>(registry, 'rotate')?.onRotateChange?.(onChange),
  ];
  return () => stops.forEach((stop) => stop?.());
}

/* ---------------------------------------------------------- what one is */

/** A text box as the person sees it. Lengths in points of the page as it is seen. */
export interface TextMark extends SeenPlace {
  object: TextObject;
  text: string;
  size: number;
  font: number;
  /** Its lines start at the right: Arabic, and a number that stands as Arabic does. */
  rtl: boolean;
  /** Where its lines stand, from the side they start at. */
  alignment: 'start' | 'center' | 'end';
}

/** Letters that run right to left stand at the right unless the box says otherwise. */
function alignmentOf(textAlign: number | undefined, rtl: boolean): TextMark['alignment'] {
  if (textAlign === 1) return 'center';
  return (textAlign === 2) === rtl || textAlign === undefined ? 'start' : 'end';
}

export function markOf(object: TextObject, sheet: Pick<Sheet, 'turns' | 'stored'>): TextMark {
  const text = (object.contents ?? '').replace(/\r\n?/g, '\n');
  const way = directionOf(text);
  const rtl = way === null ? object.textAlign === 2 : way === 'rtl';
  return {
    object,
    text,
    size: object.fontSize,
    font: object.fontFamily,
    rtl,
    alignment: alignmentOf(object.textAlign, rtl),
    ...seenPlace(object, sheet.turns, sheet.stored),
  };
}

/** The texts of `sheet` but the one named `id`: their words, and where they are, in points of the page as it is seen. */
export function textsOn(registry: PluginRegistry, sheet: Sheet, id: string | null = null): (ParagraphBox & { text: string })[] {
  try {
    const state = openIn(registry)?.scope.getState();
    return (state?.pages[sheet.page] ?? []).flatMap((uid) => {
      const object = state?.byUid[uid]?.object;
      if (!object || object.id === id || !isTextBox(object) || !isSound(object)) return [];
      const { text, box, angle } = markOf(object, sheet);
      return [{ text, ...around(box, angle) }];
    });
  } catch {
    // As above: the file is on its way in or out.
    return [];
  }
}

/** The same in px: what the tools beside that one leave free, to be pressed next. */
export function textsBeside(registry: PluginRegistry, sheet: Sheet, id: string | null): ParagraphBox[] {
  return textsOn(registry, sheet, id).map((one) => inPx(one, sheet.scale));
}

/** How wide the lines of `mark` are kept; `null` when a longer line runs on. */
export function keptWidth(mark: TextMark): number | null {
  return keptIn({ ...mark, atStart: mark.alignment === 'start' }, settingOf(mark.text, mark.font), widthsOf(mark.text, mark.font));
}

/** The side of its box a text stands at, and keeps when it becomes larger. */
export const sideOf = ({ rtl, alignment }: Pick<TextMark, 'rtl' | 'alignment'>): Side =>
  alignment === 'center' ? 0.5 : (alignment === 'start') === rtl ? 1 : 0;

/* ------------------------------------------------------- changing them */

/** `true` when the page may be typed on, and is with this one. */
export function textToolOn(registry: PluginRegistry): boolean {
  return openIn(registry)?.scope.getActiveTool()?.id === TEXT_TOOL;
}

/** Puts the text tool down; `false` when it was not in the hand. */
export function putTextToolDown(registry: PluginRegistry): boolean {
  if (!textToolOn(registry)) return false;
  openIn(registry)?.scope.setActiveTool(null);
  return true;
}

export function choose(registry: PluginRegistry, object: TextObject | null): void {
  const scope = openIn(registry)?.scope;
  if (object) scope?.selectAnnotation(object.pageIndex, object.id);
  else scope?.deselectAnnotation();
}

/** What the tool gives the next text: the person's last choice of size, face and colour. */
export function nextLook(registry: PluginRegistry): Look {
  const defaults = (openIn(registry)?.annotation.getTool(TEXT_TOOL)?.defaults ?? {}) as Partial<Look>;
  const { fontSize = 12, fontFamily = 4, fontColor, color } = defaults;
  return { fontSize: fontSize > 0 ? fontSize : 12, fontFamily, fontColor, color };
}

/** Puts a new text on the page, its lines at the `side` of the box, and chooses it: one step for Undo. */
export function addTextBox(registry: PluginRegistry, sheet: Sheet, text: string, look: Look, side: 0 | 1, place: SeenPlace): void {
  const open = openIn(registry);
  if (!open) return;
  const id = crypto.randomUUID();
  const { rotation, unrotatedRect, rect } = storedPlace(place, sheet.turns, sheet.stored);
  open.scope.createAnnotation(sheet.page, {
    ...open.annotation.getTool(TEXT_TOOL)?.defaults,
    ...look,
    type: FREE_TEXT,
    id,
    pageIndex: sheet.page,
    created: new Date(),
    flags: ['print'],
    contents: text,
    textAlign: side === 1 ? 2 : 0,
    verticalAlign: 0,
    rect,
    ...(rotation !== undefined && { rotation, unrotatedRect }),
  });
  open.scope.selectAnnotation(sheet.page, id);
}

/** The text itself, its size or its place, changed together: one step for Undo. */
export function changeTextBox(registry: PluginRegistry, sheet: Sheet, object: TextObject, change: { contents?: string; fontSize?: number }, place: SeenPlace): void {
  openIn(registry)?.scope.updateAnnotation(object.pageIndex, object.id, { ...change, ...storedPlace(place, sheet.turns, sheet.stored) });
}

export function deleteTextBox(registry: PluginRegistry, object: TextObject): void {
  openIn(registry)?.scope.deleteAnnotation(object.pageIndex, object.id);
}

/* --------------------------------------------------------- moving them */

/**
 * A text box in the hand. The viewer moves its words along by itself, keeps
 * them on the page and, let go, makes the whole way one step for Undo; a link
 * put on the text goes with it.
 */
export function takeTextBox(registry: PluginRegistry, sheet: Sheet, object: TextObject) {
  const plugin = registry.getPlugin('annotation') as unknown as AnnotationPlugin | null;
  plugin?.startDrag(sheet.document, { annotationIds: [object.id], pageSize: sheet.stored });
  return {
    /** Carried so far, in points of the page as it is seen; answers how far it really went. */
    carry(by: Shift): Shift {
      const [x, y] = shiftToStored(by, sheet.turns);
      const went = plugin?.updateDrag(sheet.document, { x, y });
      return went ? shiftToSeen([went.x, went.y], sheet.turns) : NO_SHIFT;
    },
    keep: () => plugin?.commitDrag(sheet.document),
    back: () => plugin?.cancelDrag(sheet.document),
  };
}

/* --------------------------------------------- how the page shows them */

/**
 * The words of a text box on the page as the file will have them: the same
 * baseline, the same lines, the same face. The viewer's own way was near
 * enough for Latin letters and 4 points off for Arabic, in another face; its
 * line breaks were shown as spaces.
 */
export function wordsStyle(object: TextObject, scale: number): CSSProperties | undefined {
  if (!isTextBox(object) || !isSound(object) || !(scale > 0)) return undefined;
  const text = object.contents ?? '';
  const { rise, leading, trail, pad } = settingOf(text, object.fontFamily);
  const css = cssFor(text, object.fontFamily);
  const px = object.fontSize * scale;
  const shaped = needsShaping(text);
  const room = `${trail * px}px`;
  const side = `${pad * scale}px`;
  const align = object.textAlign;
  // What stands in the middle or at the foot of its box is left to the viewer's own way.
  const fromTop = !object.verticalAlign;
  return {
    ...css,
    boxSizing: 'border-box',
    lineHeight: `${leading * px}px`,
    whiteSpace: 'pre-wrap',
    overflowWrap: shaped ? 'normal' : 'break-word',
    // PDFium draws letter after letter, no pair closer together and none joined.
    fontKerning: shaped ? 'auto' : 'none',
    fontVariantLigatures: shaped ? 'normal' : 'none',
    fontOpticalSizing: 'none',
    // The app's own words stand a hair closer together, and these took that from it: a long line was 3 points short.
    letterSpacing: 'normal',
    unicodeBidi: 'plaintext',
    textAlign: align === 1 ? 'center' : align === 2 ? 'right' : 'left',
    // A word fits when the space after it does (`textBox.ts`); that room is on the side the lines do not stand at.
    paddingLeft: shaped ? side : align === 2 ? room : align === 1 ? `${(trail * px) / 2}px` : '0',
    paddingRight: shaped ? side : align === 2 ? '0' : align === 1 ? `${(trail * px) / 2}px` : room,
    ...(fromTop && { display: 'block', position: 'relative', top: `${rise * px + pad * scale - baselineIn(css, px, leading * px)}px` }),
  };
}

/* ------------------------------------------------ the size of the box */

/**
 * The box of `mark` when its letters become `size` or its face `font`: from
 * where its lines start, no wider than the page has room for when nothing
 * keeps them to a width, and moved back onto it at the foot.
 */
export function refitted(mark: TextMark, size: number, font: number, page: Extent): ParagraphBox {
  const kept = keptWidth(mark);
  const needs = boxFor(mark.text, size, settingOf(mark.text, font), widthsOf(mark.text, font), kept ?? page.width);
  const grown = { width: kept === null ? needs.width : mark.box.width, height: needs.height };
  return movedOnto(resizedFrom(mark.box, mark.angle, grown, sideOf(mark)), mark.angle, page);
}
