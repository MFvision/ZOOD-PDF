import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { isDrag } from '../edit/blockGeometry';
import { capability } from './embedControl';
import { FREE_TEXT, isTextBox, markOf, refitted, sheetOf, TEXT_TOOL, wordsStyle } from './textBoxes';
import type { Look, TextObject } from './textBoxes';
import type { EmbedRect } from './textBox';
import { storedPlace } from './textBox';

/**
 * EmbedPDF's text tool, with a click that lets a person type.
 *
 * Its own click put the words "Insert text" on the page in a box of 100 by 20
 * points and then opened an editor on them, some tenths of a second later:
 * the first letters typed after the click were lost, a click with nothing
 * typed left "Insert text" on the form, and what was typed stood as far off
 * the click as half that box (measured 2026-12-31). Here the click only says
 * where: `EmbedTextLayer.tsx` has a box open there, with the keyboard in it,
 * before the click is over.
 */

/** Where a page was clicked with the text tool; dragged, how wide the words are to run. */
export interface PlaceToType {
  /** 0-based. */
  page: number;
  from: { clientX: number; clientY: number };
  to: { clientX: number; clientY: number };
}

type Listener = (place: PlaceToType) => void;
const listeners = new Set<Listener>();

/** Told within the click itself, so that a phone opens its keyboard. */
export function onPlaceToType(listener: Listener): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

interface Point {
  x: number;
  y: number;
}
interface ToolEvent {
  clientX: number;
  clientY: number;
  pointerType?: string;
  setPointerCapture?(): void;
  releasePointerCapture?(): void;
}
interface HandlerContext {
  pageIndex: number;
  onPreview(state: { type: number; bounds: EmbedRect; data: Record<string, unknown> } | null): void;
  getTool(): { defaults: Record<string, unknown> } | undefined;
}
interface Change {
  type: string;
  changes: Partial<TextObject>;
}
interface Tool {
  id: string;
  defaults: Record<string, unknown>;
  pointerHandler?: unknown;
  transform?: (object: TextObject, change: Change) => Partial<TextObject>;
}
interface Tools {
  getTool(id: string): Tool | undefined;
  addTool(tool: Tool): void;
}

/** A press on a page with the tool: a click, or a drag along which the words will run. */
const pressing = {
  annotationType: FREE_TEXT,
  create({ pageIndex, onPreview, getTool }: HandlerContext) {
    let press: { at: Point; event: ToolEvent; drags: boolean } | null = null;
    const show = (to: Point) => {
      if (!press) return;
      const { at } = press;
      const rect: EmbedRect = {
        origin: { x: Math.min(at.x, to.x), y: Math.min(at.y, to.y) },
        size: { width: Math.abs(at.x - to.x), height: Math.abs(at.y - to.y) },
      };
      onPreview({ type: FREE_TEXT, bounds: rect, data: { ...getTool()?.defaults, contents: '', rect } });
    };
    const drop = () => {
      press = null;
      onPreview(null);
    };
    return {
      onPointerDown(at: Point, event: ToolEvent) {
        press = { at, event, drags: false };
        event.setPointerCapture?.();
      },
      onPointerMove(at: Point, event: ToolEvent) {
        if (!press) return;
        const [dx, dy] = [event.clientX - press.event.clientX, event.clientY - press.event.clientY];
        press.drags ||= isDrag(dx, dy, press.event.pointerType ?? 'mouse');
        if (press.drags) show(at);
      },
      onPointerUp(_at: Point, event: ToolEvent) {
        if (!press) return;
        const from = press.event;
        const to = press.drags ? event : from;
        drop();
        event.releasePointerCapture?.();
        const place = {
          page: pageIndex,
          from: { clientX: from.clientX, clientY: from.clientY },
          to: { clientX: to.clientX, clientY: to.clientY },
        };
        for (const listener of listeners) listener(place);
      },
      onPointerCancel: drop,
    };
  },
};

/** The global the patched viewer asks about the text boxes it draws (`TEXT_BOX_GLOBAL` in `vite/embedPatches.ts`; a test holds the two together). */
export const TEXT_BOX_HOOK = '__warraqEmbedTextBox';

/** What it is asked: whether one has our tools, so that its own stay away; and how its words are set. */
export interface TextBoxHook {
  hasOurTools(object: TextObject, locked: boolean): boolean;
  style(object: TextObject, scale: number): ReturnType<typeof wordsStyle>;
}

/**
 * The text tool as it is used here. Before a file is opened: the viewer reads
 * a tool as it draws a page. Returns the removal.
 */
export function installTextTool(registry: PluginRegistry): () => void {
  const tools = capability<Tools>(registry, 'annotation');
  const own = tools?.getTool(TEXT_TOOL);
  if (!tools || !own) return () => {};
  tools.addTool({
    ...own,
    pointerHandler: pressing,
    // Larger letters, or another face, chosen in the viewer's own panel: the
    // box grows with them. It stayed as it was, and the words were cut off.
    transform(object, change) {
      const changed = own.transform?.(object, change) ?? change.changes;
      const { fontSize = object.fontSize, fontFamily = object.fontFamily } = change.changes as Partial<Look>;
      if (change.type !== 'property-update' || (fontSize === object.fontSize && fontFamily === object.fontFamily)) return changed;
      const sheet = isTextBox(object) && sheetOf(registry, object.pageIndex);
      if (!sheet || !(fontSize > 0)) return changed;
      const mark = markOf(object, sheet);
      return { ...changed, ...storedPlace({ box: refitted(mark, fontSize, fontFamily, sheet.size), angle: mark.angle }, sheet.turns, sheet.stored) };
    },
  });
  const hook: TextBoxHook = { hasOurTools: (object, locked) => !locked && isTextBox(object), style: wordsStyle };
  const host = globalThis as Record<string, unknown>;
  host[TEXT_BOX_HOOK] = hook;
  return () => {
    if (host[TEXT_BOX_HOOK] === hook) delete host[TEXT_BOX_HOOK];
    tools.addTool(own);
  };
}
