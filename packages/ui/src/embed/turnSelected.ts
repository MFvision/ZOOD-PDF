import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { capability } from './embedControl';

/**
 * Turning what is selected on the page — a placed signature, a stamp, a
 * picture, a drawing — by a button or a typed angle, for whoever cannot or
 * would rather not drag EmbedPDF's round handle (the owner, 2026-12-21: "it
 * doesn't give me a tool to edit the signature angle").
 *
 * The turning itself is EmbedPDF's: the same change its handle makes, so the
 * box, the drawing under it and the saved file follow, and one Undo takes it
 * back.
 */

/** The global the patched viewer calls (`UPRIGHT_GLOBAL` in `vite/embedPatches.ts`; a test holds the two together). */
export const UPRIGHT_HOOK = '__warraqEmbedUpright';

/** How often, and how many times, a just-placed signature is looked for before it is stood upright (5 s in all). */
const UPRIGHT_WAIT_MS = 50;
const UPRIGHT_TRIES = 100;

/** How far one press of a turn button goes, in degrees. */
export const TURN_STEP = 15;

/** `angle` as a whole number of degrees from 0 to 359, clockwise as the page is seen. */
export function normalizeAngle(angle: number): number {
  if (!Number.isFinite(angle)) return 0;
  return ((Math.round(angle) % 360) + 360) % 360;
}

/**
 * One press from `angle`: to the next multiple of the step that way, so a
 * signature dragged to 37° goes to 45° and then 60°, and four presses from
 * upright never drift off the quarter turns.
 */
export function stepAngle(angle: number, direction: 1 | -1, step = TURN_STEP): number {
  const from = normalizeAngle(angle);
  const next = direction > 0 ? Math.floor(from / step) * step + step : Math.ceil(from / step) * step - step;
  return normalizeAngle(next);
}

/** PDF annotation subtypes EmbedPDF turns when their tool does not say (its renderers' defaults). */
const STAMP = 13;
const INK = 15;

interface AnnotationObject {
  id: string;
  type: number;
  pageIndex: number;
  rotation?: number;
}
interface Tracked {
  object: AnnotationObject;
  /** 'new' until EmbedPDF has written the mark into the file, then 'synced'. */
  commitState?: string;
}
interface Tool {
  interaction?: { isRotatable?: boolean | ((object: AnnotationObject) => boolean) };
}
interface AnnotationScope {
  getSelectedAnnotations?(): Tracked[];
  getAnnotationById?(id: string): Tracked | null;
  findToolForAnnotation?(object: AnnotationObject): Tool | null;
  updateAnnotation(pageIndex: number, id: string, patch: Record<string, unknown>): void;
}
interface Annotation {
  forDocument(documentId: string): AnnotationScope;
  transformAnnotation?(object: AnnotationObject, context: { type: 'property-update'; changes: Record<string, unknown> }): Record<string, unknown>;
  onStateChange?(listener: (event: unknown) => void): () => void;
}
interface Documents {
  getActiveDocumentId(): string | null;
  getActiveDocument?(): { pages?: { rotation?: number }[] } | null;
  onActiveDocumentChanged?(listener: () => void): () => void;
}
interface Rotate {
  forDocument(documentId: string): { getRotation(): number };
}

/** What is selected, when it is one thing that can be turned. */
export interface Turnable {
  id: string;
  page: number;
  /** Degrees clockwise as the page is seen, 0 to 359: 0 is upright on screen, however the page is stored. */
  angle: number;
}

/**
 * How many quarter turns clockwise the page is shown at: its own `/Rotate`
 * and the view's. A mark's stored angle is against the page as stored; what
 * the person sees, and types, is that plus the page's turn.
 */
export function quarterTurns(registry: PluginRegistry, pageIndex: number): number {
  const documents = capability<Documents>(registry, 'document-manager');
  const id = documents?.getActiveDocumentId();
  let turns = 0;
  try {
    turns += Number(documents?.getActiveDocument?.()?.pages?.[pageIndex]?.rotation ?? 0);
    if (id) turns += Number(capability<Rotate>(registry, 'rotate')?.forDocument(id).getRotation() ?? 0);
  } catch {
    // No document in a plugin yet: the page as stored.
  }
  return Number.isFinite(turns) ? ((Math.round(turns) % 4) + 4) % 4 : 0;
}

/** A mark's stored angle as the person sees it, and back. */
export const seenAngle = (stored: number, turns: number) => normalizeAngle(stored + 90 * turns);
export const storedAngle = (seen: number, turns: number) => normalizeAngle(seen - 90 * turns);

function scopeOf(registry: PluginRegistry): { annotation: Annotation; scope: AnnotationScope } | null {
  const id = capability<Documents>(registry, 'document-manager')?.getActiveDocumentId();
  const annotation = capability<Annotation>(registry, 'annotation');
  if (!id || !annotation) return null;
  try {
    return { annotation, scope: annotation.forDocument(id) };
  } catch {
    // No document in the plugin yet.
    return null;
  }
}

function selectedObject(scope: AnnotationScope): AnnotationObject | null {
  let selected: Tracked[];
  try {
    selected = scope.getSelectedAnnotations?.() ?? [];
  } catch {
    return null;
  }
  const object = selected.length === 1 ? selected[0]?.object : undefined;
  if (!object) return null;
  const says = scope.findToolForAnnotation?.(object)?.interaction?.isRotatable;
  const rotatable = typeof says === 'function' ? says(object) : (says ?? (object.type === STAMP || object.type === INK));
  return rotatable ? object : null;
}

/** The one selected thing that can be turned, or null. */
export function selectedTurnable(registry: PluginRegistry): Turnable | null {
  const found = scopeOf(registry);
  const object = found && selectedObject(found.scope);
  if (!object) return null;
  return { id: object.id, page: object.pageIndex, angle: seenAngle(object.rotation ?? 0, quarterTurns(registry, object.pageIndex)) };
}

function turnTo(found: { annotation: Annotation; scope: AnnotationScope }, object: AnnotationObject, rotation: number): void {
  if (rotation === normalizeAngle(object.rotation ?? 0)) return;
  // The whole change — the angle, the upright box and the box around the
  // turned one — as EmbedPDF's own rotation field makes it. The angle alone
  // turned the mark, but Undo then put back the angle and not the box.
  const patch = found.annotation.transformAnnotation?.(object, { type: 'property-update', changes: { rotation } }) ?? { rotation };
  found.scope.updateAnnotation(object.pageIndex, object.id, patch);
}

/** Turns what is selected to `angle`, as seen; false when nothing that turns is selected. */
export function turnSelectedTo(registry: PluginRegistry, angle: number): boolean {
  const found = scopeOf(registry);
  const object = found && selectedObject(found.scope);
  if (!found || !object) return false;
  turnTo(found, object, storedAngle(angle, quarterTurns(registry, object.pageIndex)));
  return true;
}

/**
 * Stands a signature picture upright as the page is seen, just after it was
 * placed on a page shown `turns` quarter turns round. EmbedPDF's own way of
 * doing that left the picture blank (`vite/embedPatches.ts` says how); its
 * patched placing calls this instead, through a global, because the viewer's
 * bundle cannot import from here. Returns the removal.
 */
export function installUpright(registry: PluginRegistry): () => void {
  const upright = (id: unknown, turns: unknown, tries = UPRIGHT_TRIES): void => {
    if (typeof id !== 'string' || typeof turns !== 'number' || !Number.isFinite(turns)) return;
    const found = scopeOf(registry);
    const tracked = found?.scope.getAnnotationById?.(id);
    // Turned only once EmbedPDF has written the picture into the file: a turn
    // that reached it while the picture was still being written was shown on
    // screen and lost from the saved file, where the signature lay on its
    // side (found 2026-12-21 by a Save pressed straight after placing).
    const written = tracked && (tracked.commitState === undefined || tracked.commitState === 'synced');
    if (found && tracked && (written || tries <= 0)) turnTo(found, tracked.object, storedAngle(0, turns));
    // Not in the viewer's state or the file yet: it is on its way there.
    else if (tries > 0) setTimeout(() => upright(id, turns, tries - 1), UPRIGHT_WAIT_MS);
  };
  const host = globalThis as Record<string, unknown>;
  host[UPRIGHT_HOOK] = upright;
  return () => {
    if (host[UPRIGHT_HOOK] === upright) delete host[UPRIGHT_HOOK];
  };
}

/** Calls back with what can be turned now, each time the selection or its angle changes; returns the unsubscribe. */
export function watchTurnable(registry: PluginRegistry, onChange: (turnable: Turnable | null) => void): () => void {
  const keyOf = (turnable: Turnable | null) => (turnable ? `${turnable.id}:${turnable.angle}` : '');
  const first = selectedTurnable(registry);
  let last = keyOf(first);
  const read = () => {
    const now = selectedTurnable(registry);
    if (keyOf(now) === last) return;
    last = keyOf(now);
    onChange(now);
  };
  const subscriptions = [
    capability<Annotation>(registry, 'annotation')?.onStateChange?.(read),
    capability<Documents>(registry, 'document-manager')?.onActiveDocumentChanged?.(read),
  ];
  onChange(first);
  return () => subscriptions.forEach((unsubscribe) => unsubscribe?.());
}
