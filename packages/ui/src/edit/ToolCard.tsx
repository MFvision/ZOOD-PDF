import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent, PointerEvent, ReactNode } from 'react';
import { Move } from 'lucide-react';
import { Icon } from '../components/Icon';
import type { TextDirection } from '../core/types';
import { useI18n, useT } from '../i18n/useT';
import { nudge, placeTools } from './blockGeometry';
import type { Extent, Shift, ToolsPlace } from './blockGeometry';
import { scrollerOf, seenOn } from './followPress';
import type { ParagraphBox } from './geometry';
import type { Hold } from './lift';

/** Between the text and its tools, in px: the line round the text is 4 of them. */
const GAP = 12;

interface ToolCardProps {
  /** Where the text it is beside is, in px on the page's layer; asked for each time, because typing makes a text grow. */
  beside: () => ParagraphBox | null;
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

/**
 * A card of tools beside a text on the page: above it, or where there is
 * room (`placeTools`). It never lies on the text and never leaves the view,
 * however the page is scrolled and zoomed and however long the text grows.
 */
export function ToolCard({ beside, direction, carried, away = false, arrives = true, note, children }: ToolCardProps) {
  const { dir } = useI18n();
  // As it was when it came: told later, it would come in a second time.
  const [comesIn] = useState(arrives);
  const root = useRef<HTMLDivElement | null>(null);
  const place = useRef<ToolsPlace | null>(null);
  const extents = useRef<{ row: Extent; column: Extent } | null>(null);
  // Dragged by its Move, a text takes its tools along: the button stays under the pointer.
  const travels = carried !== null;

  const put = () => {
    const card = root.current;
    const layer = card?.closest<HTMLElement>('.edit-layer');
    const box = beside();
    if (!card || !layer || !box || !extents.current) return;
    const at = placeTools(box, direction, extents.current.row, extents.current.column, seenOn(layer), GAP);
    place.current = at;
    card.dataset.side = at.side;
    card.style.transform = `translate(${Math.round(at.x)}px, ${Math.round(at.y)}px)`;
  };

  // Measured lying down and stood on end, before anything is painted.
  useLayoutEffect(() => {
    const card = root.current;
    if (!card) return;
    if (carried && place.current) {
      card.style.transform = `translate(${place.current.x + carried[0]}px, ${place.current.y + carried[1]}px)`;
      return;
    }
    const measured = (side: string): Extent => {
      card.dataset.side = side;
      return { width: card.offsetWidth, height: card.offsetHeight };
    };
    extents.current = { row: measured('above'), column: measured('right') };
    put();
  });

  const putAgain = useEffectEvent(put);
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
