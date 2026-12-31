import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { useAppDispatch, useServices } from '../state/AppContext';
import { topAround } from '../edit/blockGeometry';
import { ChosenText } from './ChosenText';
import type { Grip } from './ChosenText';
import { focusPages } from './embedControl';
import { EmbedTyping } from './EmbedTyping';
import type { TypedOn } from './EmbedTyping';
import { choose, isWithOthers, mayType, nextLook, putTextToolDown, sheetOf, textBox, textToolOn } from './textBoxes';
import type { TextObject } from './textBoxes';
import { onPlaceToType } from './textTool';
import type { PlaceToType } from './textTool';
import { giveSlot, isForPages, onSheet, pageUnder, TEXT_SLOT, textBoxAt, textViewOf, writes } from './textView';
import { askedFor } from './typedBox';

/**
 * Where a click put the last text down: the caret stands there, and a letter
 * typed next, with no second click, is typed there. Click, type, click, type
 * is how a form is filled in, and every second place was typed into nothing.
 */
interface NextPlace {
  page: number;
  /** In points of the page as it is seen. */
  at: { x: number; y: number };
  /** The text that was put down: the caret goes when that is no longer the chosen one. */
  after: string;
}

interface EmbedTextLayerProps {
  /** Where the viewer is. */
  host: HTMLElement | null;
  registry: PluginRegistry | null;
}

/**
 * The texts typed on the pages of the reading view (Fill & sign › Type on the
 * page, Comment › Text box): the box one is typed in, and what the chosen one
 * has round it and beside it, the same as a text in Edit.
 *
 * The owner typed his name on a form with it and could not move it, change it
 * or take it off again (2026-12-31).
 *
 * Under Edit, Organize pages and Home the viewer is still there, hidden, with
 * whatever is chosen in it: nothing here listens then.
 */
export function EmbedTextLayer({ host, registry }: EmbedTextLayerProps) {
  const { embedShowing } = useServices();
  return host && registry && embedShowing ? <TextLayer host={host} registry={registry} /> : null;
}

function TextLayer({ host, registry }: { host: HTMLElement; registry: PluginRegistry }) {
  const dispatch = useAppDispatch();
  const view = useMemo(() => textViewOf(registry), [registry]);
  const chosen = useSyncExternalStore(view.watch, view.chosen);
  const [typing, setTyping] = useState<TypedOn | null>(null);
  const page = typing?.page ?? chosen?.pageIndex ?? null;
  const sheet = useSyncExternalStore(view.watch, () => (page === null ? null : view.sheet(page)));
  const layer = useRef<HTMLDivElement | null>(null);
  const grip = useRef<Grip | null>(null);
  const boxes = useRef(0);
  const [next, setNext] = useState<NextPlace | null>(null);
  /** The tools of the chosen text take the place of those beside the box it was typed in. */
  const [swaps, setSwaps] = useState(false);
  /** The press that chose a text has not opened it as well: the click it ends in is not another. */
  const chose = useRef(false);

  // The viewer makes its column of pages anew for some layouts, a moment after it says that they changed.
  useLayoutEffect(() => {
    if (page === null) return;
    giveSlot();
    const next = requestAnimationFrame(giveSlot);
    return () => cancelAnimationFrame(next);
  });

  /* ------------------------------------------------------------ typing */

  /** Within the press that asked for it: a phone opens its keyboard then or not at all, and no letter comes too early. */
  const open = (on: Omit<TypedOn, 'key'>) => {
    boxes.current += 1;
    const key = boxes.current;
    giveSlot();
    flushSync(() => setTyping({ key, ...on }));
  };

  const start = useEffectEvent((place: PlaceToType) => {
    if (!mayType(registry)) {
      dispatch({ type: 'TOAST', key: 'edit.typeProtected' });
      return;
    }
    const on = view.sheet(place.page);
    const [from, to] = on ? [onSheet(place.from, on), onSheet(place.to, on)] : [null, null];
    if (!on || !from || !to) return;
    open({ document: on.document, page: place.page, object: null, ...askedFor(from, to, nextLook(registry).fontSize), clicked: null });
  });
  useEffect(() => onPlaceToType((place) => start(place)), []);

  const change = (object: TextObject, clicked: TypedOn['clicked']) => {
    if (clicked && chose.current) {
      chose.current = false;
      return;
    }
    if (!sheet) return;
    open({ document: sheet.document, page: object.pageIndex, object, at: { left: 0, right: 0, y: 0 }, width: null, clicked });
  };

  const onDone = (how: 'stays' | 'left', on?: PointerEvent) => {
    // A finger that taps elsewhere has sent the phone's keyboard away, and no letter comes.
    const under = on && on.pointerType !== 'touch' && textToolOn(registry) ? pageUnder(registry, on) : null;
    const after = view.chosen()?.id;
    flushSync(() => {
      setSwaps(true);
      setTyping(null);
      setNext(under && after !== undefined ? { page: under.sheet.page, at: under.at, after } : null);
    });
    if (how === 'left') return;
    // The keyboard goes on from where the typing left off: from the tools of the text, or the pages when there is none.
    const move = layer.current?.querySelector<HTMLElement>('.block-tools-move');
    if (move) move.focus({ preventScroll: true });
    else focusPages();
  };

  const place = next && !typing && next.after === chosen?.id && textToolOn(registry) ? next : null;
  const nextOn = place && sheetOf(registry, place.page);
  const onLetter = useEffectEvent((event: KeyboardEvent) => {
    if (!place || !nextOn || !writes(event) || !isForPages(registry, event, null)) return;
    // The box is there, with the keyboard in it, before the letter is written.
    // The app and the viewer have commands on single letters, and this is none.
    event.stopPropagation();
    choose(registry, null);
    setNext(null);
    open({ document: nextOn.document, page: place.page, object: null, ...askedFor(place.at, place.at, nextLook(registry).fontSize), clicked: null });
  });
  useEffect(() => {
    const key = (event: KeyboardEvent) => onLetter(event);
    const press = () => setNext(null);
    window.addEventListener('keydown', key, true);
    window.addEventListener('pointerdown', press, true);
    return () => {
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('pointerdown', press, true);
    };
  }, []);

  // Another file came on screen with no press before it (one opened from outside): what was being typed is not that file's.
  if (typing && sheet && typing.document !== sheet.document) setTyping(null);

  /* ---------------------------------------------------------- choosing */

  // A press on a text that is not the chosen one chooses it, and held down goes on to drag it.
  const onPress = useEffectEvent((event: PointerEvent) => {
    chose.current = false;
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const id = textBoxAt(event.composedPath());
    const object = id === null ? null : textBox(registry, id);
    if (!object || isWithOthers(registry, object)) return;
    // The viewer would take it for its own drag.
    event.stopPropagation();
    chose.current = true;
    giveSlot();
    flushSync(() => {
      setSwaps(false);
      choose(registry, object);
    });
    grip.current?.press(event);
  });
  // Reached with the keyboard, it is the chosen one as well.
  const onFocus = useEffectEvent((event: FocusEvent) => {
    const at = event.composedPath()[0];
    const id = at instanceof Element && at.matches(':focus-visible') ? textBoxAt(event.composedPath()) : null;
    const object = id === null || id === chosen?.id ? null : textBox(registry, id);
    if (object && !isWithOthers(registry, object)) choose(registry, object);
  });
  // With nothing chosen, Escape puts the text tool down.
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented || typing || chosen || !isForPages(registry, event, layer.current)) return;
    if (putTextToolDown(registry)) event.preventDefault();
  });
  useEffect(() => {
    const press = (event: PointerEvent) => onPress(event);
    const focus = (event: FocusEvent) => onFocus(event);
    const key = (event: KeyboardEvent) => onKey(event);
    host.addEventListener('pointerdown', press, true);
    host.addEventListener('focusin', focus);
    window.addEventListener('keydown', key, true);
    return () => {
      host.removeEventListener('pointerdown', press, true);
      host.removeEventListener('focusin', focus);
      window.removeEventListener('keydown', key, true);
    };
  }, [host]);

  /* --------------------------------------------------------- the layer */

  // The viewer listens on the whole document, and pays no attention to a key that was used here already.
  const onKeyDown = (event: ReactKeyboardEvent) => {
    if (event.defaultPrevented || event.key === 'Tab') event.stopPropagation();
  };

  const pages = host.querySelector('embedpdf-container');
  if (!pages || !sheet) return null;
  const { fontSize, fontColor } = nextLook(registry);
  return createPortal(
    <div
      ref={layer}
      slot={TEXT_SLOT}
      className="edit-layer embed-text"
      data-no-interaction=""
      style={{ inset: `${sheet.y}px auto auto ${sheet.x}px`, width: sheet.size.width * sheet.scale, height: sheet.size.height * sheet.scale }}
      onKeyDown={onKeyDown}
    >
      {typing ? (
        <EmbedTyping key={typing.key} registry={registry} sheet={sheet} on={typing} layer={layer} onDone={onDone} />
      ) : (
        chosen && (
          <ChosenText
            key={chosen.id}
            ref={grip}
            registry={registry}
            sheet={sheet}
            object={chosen}
            layer={layer}
            arrives={!swaps}
            onOpen={(clicked) => change(chosen, clicked)}
          />
        )
      )}
      {place && nextOn && (
        <span
          className="typing-next"
          aria-hidden="true"
          style={{
            insetInlineStart: nextOn.x - sheet.x + place.at.x * nextOn.scale,
            insetBlockStart: nextOn.y - sheet.y + topAround(place.at.y, fontSize, nextOn.size) * nextOn.scale,
            blockSize: fontSize * 1.2 * nextOn.scale,
            background: fontColor ?? 'black',
          }}
        />
      )}
    </div>,
    pages,
  );
}
