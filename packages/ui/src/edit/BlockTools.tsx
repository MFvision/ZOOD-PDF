import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent, PointerEvent } from 'react';
import { AArrowDown, AArrowUp, Move, Trash2 } from 'lucide-react';
import { Icon } from '../components/Icon';
import { useToolbarKeyboard } from '../components/useToolbarKeyboard';
import type { TextDirection } from '../core/types';
import type { TKey } from '../i18n/messages';
import { useI18n } from '../i18n/useT';
import { placeTools } from './blockGeometry';
import type { Extent, Shift, ToolsPlace } from './blockGeometry';
import { scrollerOf, seenOn } from './followPress';
import type { ParagraphBox } from './geometry';
import type { Hold } from './lift';

/** Between the block and its tools, in px. */
const GAP = 8;

interface BlockToolsProps {
  /** Where the block is, in px on the page's layer. */
  box: ParagraphBox;
  direction: TextDirection;
  /** The size its letters are, or are about to be, in points. */
  size: number;
  movable: boolean;
  /** Whether there is a smaller size to go to, and room on the page for a larger one. */
  smaller: boolean;
  larger: boolean;
  hold: Hold | null;
  /** The block itself is in the hand: its tools keep out of the way until it lands. */
  away: boolean;
  /** How far this hold has carried the block, in px. */
  carried: Shift;
  onMovePress: (event: PointerEvent<HTMLButtonElement>) => void;
  onMoveClick: (event: MouseEvent<HTMLButtonElement>) => void;
  onMoveKey: (event: KeyboardEvent<HTMLButtonElement>) => void;
  onMoveBlur: () => void;
  onResize: (way: 1 | -1) => void;
  onDelete: () => void;
}

/**
 * The tools of the chosen block of text, beside it: move it, its letters
 * smaller or larger, take it away. They stand next to the block and never on
 * it, and stay in view while the page is scrolled and zoomed
 * (`placeTools`). A line under them says what a tool cannot do here and why,
 * or how the keyboard moves the text.
 */
export function BlockTools(props: BlockToolsProps) {
  const { box, direction, size, movable, smaller, larger, hold, away, carried } = props;
  const { t, dir } = useI18n();
  const noteId = useId();
  const root = useRef<HTMLDivElement | null>(null);
  const place = useRef<ToolsPlace | null>(null);
  const extents = useRef<{ row: Extent; column: Extent } | null>(null);
  const [byKeyboard, setByKeyboard] = useState(false);
  const [refused, setRefused] = useState<TKey | null>(null);
  const toolbarKeys = useToolbarKeyboard(dir);
  // Dragged by its Move, a block takes its tools along: the button stays under the pointer.
  const travels = hold === 'hand' || hold === 'pointer';

  const note: TKey | null = !movable
    ? 'edit.notMovable'
    : hold === 'pointer'
      ? 'edit.movePlace'
      : (refused ?? (byKeyboard ? 'edit.moveKeys' : null));

  const put = useCallback(() => {
    const tools = root.current;
    const layer = tools?.closest<HTMLElement>('.edit-layer');
    if (!tools || !layer || !extents.current) return;
    const { row, column } = extents.current;
    const at = placeTools(box, direction, row, column, seenOn(layer), GAP);
    place.current = at;
    tools.dataset.side = at.side;
    tools.style.transform = `translate(${Math.round(at.x)}px, ${Math.round(at.y)}px)`;
  }, [box, direction]);

  // Measured lying down and stood on end, before anything is painted.
  useLayoutEffect(() => {
    const tools = root.current;
    if (!tools) return;
    if (travels && place.current) {
      tools.style.transform = `translate(${place.current.x + carried[0]}px, ${place.current.y + carried[1]}px)`;
      return;
    }
    const measured = (side: string): Extent => {
      tools.dataset.side = side;
      return { width: tools.offsetWidth, height: tools.offsetHeight };
    };
    extents.current = { row: measured('above'), column: measured('right') };
    put();
  });

  useEffect(() => {
    const view = root.current && scrollerOf(root.current);
    if (!view || travels) return;
    view.addEventListener('scroll', put, { passive: true });
    window.addEventListener('resize', put);
    // The window's panes, and a phone's tools sheet, open and close without a scroll.
    const watcher = new ResizeObserver(put);
    watcher.observe(view);
    const sheet = document.querySelector('.pane-end');
    if (sheet) watcher.observe(sheet);
    return () => {
      view.removeEventListener('scroll', put);
      window.removeEventListener('resize', put);
      watcher.disconnect();
    };
  }, [put, travels]);

  const resize = (way: 1 | -1, possible: boolean) => {
    setRefused(possible || way === -1 ? null : 'edit.noRoomToGrow');
    if (possible) props.onResize(way);
  };

  return (
    <div ref={root} className="block-tools" data-away={away || undefined} data-carried={travels || undefined}>
      <div className="block-tools-card" dir={dir}>
        <div className="block-tools-row" role="toolbar" aria-label={t('edit.tools')} onKeyDown={toolbarKeys}>
          <button
            type="button"
            className="icon-btn block-tools-move"
            aria-label={t('edit.move')}
            title={t('edit.move')}
            aria-disabled={!movable || undefined}
            aria-pressed={hold !== null || undefined}
            aria-describedby={note ? noteId : undefined}
            onPointerDown={(event) => movable && props.onMovePress(event)}
            onClick={(event) => movable && props.onMoveClick(event)}
            onKeyDown={(event) => movable && props.onMoveKey(event)}
            onFocus={(event) => setByKeyboard(event.currentTarget.matches(':focus-visible'))}
            onBlur={() => {
              setByKeyboard(false);
              props.onMoveBlur();
            }}
          >
            <Icon of={Move} />
          </button>
          <span className="block-tools-divider" aria-hidden="true" />
          <SizeButton label={t('edit.smaller')} icon={AArrowDown} possible={smaller} onPress={() => resize(-1, smaller)} />
          <output className="block-tools-size" aria-label={t('edit.sizeNow', { size: shownSize(size) })}>
            {shownSize(size)}
          </output>
          <SizeButton label={t('edit.larger')} icon={AArrowUp} possible={larger} onPress={() => resize(1, larger)} />
          <span className="block-tools-divider" aria-hidden="true" />
          <button
            type="button"
            className="icon-btn icon-btn-destructive"
            aria-label={t('edit.deleteText')}
            title={t('edit.deleteText')}
            onClick={props.onDelete}
          >
            <Icon of={Trash2} />
          </button>
        </div>
        {note && (
          <p id={noteId} className="block-tools-note">
            {t(note)}
          </p>
        )}
      </div>
    </div>
  );
}

/** Not `disabled` past its last step: a disabled button loses the keyboard, and a press of it says why. */
function SizeButton({ label, icon, possible, onPress }: { label: string; icon: typeof AArrowUp; possible: boolean; onPress: () => void }) {
  return (
    <button type="button" className="icon-btn" aria-label={label} title={label} aria-disabled={!possible || undefined} onClick={onPress}>
      <Icon of={icon} />
    </button>
  );
}

/** A size as a person says it: 14, or 10.5; a file's 13.98 is 14. */
function shownSize(size: number): string {
  return String(Math.round(size * 2) / 2);
}
