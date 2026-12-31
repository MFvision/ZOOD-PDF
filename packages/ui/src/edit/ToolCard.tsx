import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent, PointerEvent, ReactNode } from 'react';
import { Move } from 'lucide-react';
import { Icon } from '../components/Icon';
import type { TextDirection } from '../core/types';
import { useI18n, useT } from '../i18n/useT';
import { cornerOf, NO_SHIFT, nudge, placeTools } from './blockGeometry';
import type { Extent, Shift, ToolsPlace } from './blockGeometry';
import { scrollerOf, seenOn } from './followPress';
import type { ParagraphBox } from './geometry';
import type { Hold } from './lift';

/** Between the text and its tools, in px: the line round the text is 4 of them. */
const GAP = 12;

interface ToolCardProps {
  /** Where the text it is beside is, in px on the page's layer; asked for each time, because typing makes a text grow. */
  beside: () => ParagraphBox | null;
  /** The other text on the page, in the same px: not covered while there is anywhere else. */
  others?: readonly ParagraphBox[];
  /** The next place is typed in with one more click: the tools leave free what is below the text and beside it. */
  goesOn?: boolean;
  direction: TextDirection;
  /** How far the text has been carried since it was taken up, in px, while its tools go along with it. */
  carried: Shift | null;
  /** The text itself is in the hand: its tools keep out of the way until it lands. */
  away?: boolean;
  /** It comes in by itself; false where it takes the place of another that was there. */
  arrives?: boolean;
  /** What cannot be done here and why, or what the keys do. */
  note: { id: string; words: string } | null;
  children: ReactNode;
}

/** What keeps the card where it is: a pointer that is down on it, or one that is over it and may be about to be. */
type Pinned = 'pressed' | 'over' | null;

/** How far a text goes from under its tools before they follow it even with a pointer over them, in px: a growing text stays where it starts. */
const STRAYED = 2 * GAP;

/** How long after a finger was lifted another tap may come for the same button, in ms; its click comes well within it. */
const TAPS_MS = 400;

/**
 * A card of tools beside a text on the page: above it, or where there is
 * room (`placeTools`). It never lies on the text and never leaves the view,
 * however the page is scrolled and zoomed and however long the text grows.
 *
 * And it holds still under a pointer. A press moves the keyboard from Move to
 * the button pressed, which takes away what was said about the keys; the
 * card, smaller by that line, found itself another place before the button
 * came up again, and the press ended on the page: nothing was deleted, and
 * the text was let go of. So the buttons are in the corner of the card next
 * to the text, which stays where it is whatever is said with them, and the
 * card stays too while a pointer is over it: what is aimed at is still there
 * when it is pressed, and Larger is under the pointer for the next press.
 */
export function ToolCard({ beside, others, goesOn = false, direction, carried, away = false, arrives = true, note, children }: ToolCardProps) {
  const { dir } = useI18n();
  // As it was when it came: told later, it would come in a second time.
  const [comesIn] = useState(arrives);
  const root = useRef<HTMLDivElement | null>(null);
  /** Where the corner with the buttons is, on which side of the text, and where the text started then. */
  const place = useRef<(ToolsPlace & { of: Shift }) | null>(null);
  const extents = useRef<{ row: Extent; column: Extent; said: number } | null>(null);
  const pinned = useRef<Pinned>(null);
  // Dragged by its Move, a text takes its tools along: the button stays under the pointer.
  const travels = carried !== null;
  const travelled = useRef(false);

  const layerOf = (card: HTMLElement) => card.closest<HTMLElement>('.edit-layer');
  /** Where the words of `box` start: it stays while they grow, however large. */
  const startOf = (box: ParagraphBox): Shift => [direction === 'rtl' ? box.x + box.width : box.x, box.y];

  /** Puts the card with its corner where `at` says, `by` further along. */
  const stand = (card: HTMLElement, at: ToolsPlace, by: Shift = NO_SHIFT) => {
    const { atRight, atFoot } = cornerOf(at.side, direction);
    card.dataset.side = at.side;
    card.toggleAttribute('data-turned', atRight !== (dir === 'rtl'));
    card.style.transform = `translate(${at.x + by[0]}px, ${at.y + by[1]}px) translate(${atRight ? '-100%' : '0'}, ${atFoot ? '-100%' : '0'})`;
  };

  /** Measured lying down and stood on end. */
  const measure = () => {
    const card = root.current;
    if (!card) return;
    const measured = (side: string): Extent => {
      card.dataset.side = side;
      return { width: card.offsetWidth, height: card.offsetHeight };
    };
    const row = measured('above');
    const said = card.querySelector<HTMLElement>('.block-tools-note')?.offsetHeight ?? 0;
    extents.current = { row, said, column: measured('right') };
  };

  const put = () => {
    const card = root.current;
    const layer = card && layerOf(card);
    const box = beside();
    if (!card || !layer || !box || !extents.current) return;
    const { row, column, said } = extents.current;
    const at = placeTools(box, direction, row, column, { view: seenOn(layer), gap: GAP, others, said, was: place.current?.side, goesOn });
    const { width, height } = at.side === 'left' || at.side === 'right' ? column : row;
    const { atRight, atFoot } = cornerOf(at.side, direction);
    place.current = { ...at, x: Math.round(atRight ? at.x + width : at.x), y: Math.round(atFoot ? at.y + height : at.y), of: startOf(box) };
    stand(card, place.current);
  };

  /** Whether the card can stay where it is as it is now: with all that is said on it in sight, and its text beside it. */
  const canStay = (card: HTMLElement, { x, y, side, of }: NonNullable<typeof place.current>): boolean => {
    const [layer, box] = [layerOf(card), beside()];
    if (!layer || !box) return true;
    const start = startOf(box);
    if (Math.hypot(start[0] - of[0], start[1] - of[1]) > STRAYED) return false;
    const seen = seenOn(layer);
    const { atRight, atFoot } = cornerOf(side, direction);
    const [left, top] = [atRight ? x - card.offsetWidth : x, atFoot ? y - card.offsetHeight : y];
    const slack = 1;
    return (
      left >= seen.x - slack &&
      top >= seen.y - slack &&
      left + card.offsetWidth <= seen.x + seen.width + slack &&
      top + card.offsetHeight <= seen.y + seen.height + slack
    );
  };

  // Before anything is painted.
  useLayoutEffect(() => {
    const card = root.current;
    if (!card) return;
    if (carried && place.current) {
      travelled.current = true;
      stand(card, place.current, carried);
      return;
    }
    // Let go somewhere else, it finds its place there; and what a press is answered with is to be read.
    if (travelled.current || (pinned.current === 'over' && place.current && !canStay(card, place.current))) pinned.current = null;
    travelled.current = false;
    if (pinned.current && place.current) return;
    measure();
    put();
  });

  /** Nothing keeps it where it is any more. */
  const unpin = useEffectEvent(() => {
    pinned.current = null;
    if (travels) return;
    measure();
    put();
  });
  useEffect(() => {
    const card = root.current;
    if (!card) return;
    let taps: ReturnType<typeof setTimeout> | undefined;
    const isOn = (event: Event) => event.composedPath().includes(card);
    const onDown = (event: globalThis.PointerEvent) => {
      clearTimeout(taps);
      if (isOn(event)) pinned.current = 'pressed';
      else if (pinned.current) unpin();
    };
    const onUp = (event: globalThis.PointerEvent) => {
      if (pinned.current !== 'pressed') return;
      if (event.type === 'pointercancel' || !isOn(event)) return unpin();
      pinned.current = 'over';
      // A finger is over nothing once it is lifted, and its click is still to come.
      if (event.pointerType === 'touch') taps = setTimeout(unpin, TAPS_MS);
    };
    const onMove = (event: globalThis.PointerEvent) => {
      if (event.pointerType !== 'touch' && !pinned.current) pinned.current = 'over';
    };
    const onLeave = (event: globalThis.PointerEvent) => {
      if (pinned.current !== 'over') return;
      if (event.pointerType === 'mouse') unpin();
      // A pen lifted from the glass has left before its click comes.
      else if (event.pointerType === 'pen') taps = setTimeout(unpin, TAPS_MS);
    };
    // The keys move a text and change it whatever the pointer rests on: its tools go with it until the pointer moves again.
    const onKey = () => {
      if (pinned.current === 'over') pinned.current = null;
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onUp, true);
    window.addEventListener('keydown', onKey, true);
    card.addEventListener('pointermove', onMove);
    card.addEventListener('pointerleave', onLeave);
    return () => {
      clearTimeout(taps);
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onUp, true);
      window.removeEventListener('keydown', onKey, true);
      card.removeEventListener('pointermove', onMove);
      card.removeEventListener('pointerleave', onLeave);
    };
  }, []);

  /** The page was scrolled or zoomed, or the window is another size. */
  const putAgain = useEffectEvent(() => {
    if (pinned.current === 'pressed') return;
    if (pinned.current) unpin();
    else put();
  });
  useEffect(() => {
    const view = root.current && scrollerOf(root.current);
    if (!view || travels) return;
    const again = () => putAgain();
    view.addEventListener('scroll', again, { passive: true });
    window.addEventListener('resize', again);
    // A phone's keyboard, and two fingers on its screen, change what is seen and not the window.
    const seen = window.visualViewport;
    seen?.addEventListener('resize', again);
    seen?.addEventListener('scroll', again);
    // The window's panes, and a phone's tools sheet, open and close without a scroll.
    const watcher = new ResizeObserver(again);
    watcher.observe(view);
    const sheet = document.querySelector('.pane-end');
    if (sheet) watcher.observe(sheet);
    return () => {
      view.removeEventListener('scroll', again);
      window.removeEventListener('resize', again);
      seen?.removeEventListener('resize', again);
      seen?.removeEventListener('scroll', again);
      watcher.disconnect();
    };
  }, [travels]);

  return (
    <div ref={root} className="block-tools" data-away={away || undefined} data-carried={travels || undefined}>
      <div className="block-tools-card" dir={dir} data-arrives={comesIn || undefined}>
        {children}
        {note && (
          <p id={note.id} className="block-tools-note">
            {note.words}
          </p>
        )}
      </div>
    </div>
  );
}

/** Whether it was the keyboard that came here. Safari before 15.4 cannot say, and is taken to mean it. */
function byKeyboard(element: Element): boolean {
  return !CSS.supports('selector(:focus-visible)') || element.matches(':focus-visible');
}

interface MoveButtonProps {
  movable: boolean;
  /** Its text is in the hand. */
  held: boolean;
  /** The line that says what it does, or why it does not. */
  noteId: string | undefined;
  onPress: (event: PointerEvent<HTMLButtonElement>) => void;
  onFollow: (event: MouseEvent<HTMLButtonElement>) => void;
  onKey: (event: KeyboardEvent<HTMLButtonElement>) => void;
  /** The keyboard came to it, or left it. */
  onKeyboard: (here: boolean) => void;
  onLeave?: () => void;
  /** Pressed where the words cannot be moved. */
  onRefused?: () => void;
}

/**
 * Move: dragged, the text goes with it; clicked, the text follows the
 * pointer until the next click; reached with the keyboard, the arrow keys
 * move it. Not `disabled` where the words cannot be moved: a disabled button
 * cannot be reached, and says nothing of why.
 */
export function MoveButton({ movable, held, noteId, onPress, onFollow, onKey, onKeyboard, onLeave, onRefused }: MoveButtonProps) {
  const t = useT();
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (movable) onKey(event);
    // Left to the row of tools, an arrow would go on to Delete, and the Enter that keeps a move would take the words away.
    else if (nudge(event.key, false)) event.preventDefault();
  };
  return (
    <button
      type="button"
      className="icon-btn block-tools-move"
      aria-label={t('edit.move')}
      title={t('edit.move')}
      aria-disabled={!movable || undefined}
      aria-pressed={held || undefined}
      aria-describedby={noteId}
      onPointerDown={(event) => movable && onPress(event)}
      onClick={(event) => (movable ? onFollow(event) : onRefused?.())}
      onKeyDown={onKeyDown}
      onFocus={(event) => onKeyboard(byKeyboard(event.currentTarget))}
      onBlur={() => {
        onKeyboard(false);
        onLeave?.();
      }}
    >
      <Icon of={Move} />
    </button>
  );
}

/**
 * What is said about Move under its tools: how it works for the hand that has
 * it, or why it does nothing here (`fixed`), which is said from the start, or
 * once the keyboard reaches it or it is pressed (`asked`).
 */
export function useMoveNote({ fixed, held }: { fixed: 'said' | 'asked' | null; held: Hold | null }) {
  const t = useT();
  const id = useId();
  const [atKeyboard, setByKeyboard] = useState(false);
  const [asked, setAsked] = useState(false);
  const why = fixed === 'said' || (fixed === 'asked' && (asked || atKeyboard));
  const how = { hand: null, pointer: 'edit.movePlace', keys: 'edit.moveHeld' } as const;
  const key = why ? 'edit.notMovable' : fixed ? null : held ? how[held] : atKeyboard ? 'edit.moveKeys' : null;
  return { note: key && { id, words: t(key) }, id, setByKeyboard, onRefused: () => setAsked(true) };
}
