import { useMemo, useState } from 'react';
import type { KeyboardEvent, MouseEvent, PointerEvent } from 'react';
import { AArrowDown, AArrowUp, Trash2 } from 'lucide-react';
import { Icon } from '../components/Icon';
import { useToolbarKeyboard } from '../components/useToolbarKeyboard';
import type { ParagraphData } from '../core/types';
import { useI18n } from '../i18n/useT';
import { growsOnPage, inPx, nextSize, othersOn } from './blockGeometry';
import type { Extent } from './blockGeometry';
import { carried, placeNow } from './lift';
import type { Lift } from './lift';
import { canMove } from './textBlocks';
import { MoveButton, ToolCard, useMoveNote } from './ToolCard';

interface BlockToolsProps {
  block: ParagraphData;
  /** All the text of its page, the block with it. */
  list: readonly ParagraphData[];
  /** Where the hand has it, if it has. */
  lift: Lift | null;
  /** CSS px per point. */
  scale: number;
  sheet: Extent;
  /** The size its letters are, or are about to be, in points. */
  size: number;
  /** The block itself is in the hand: its tools keep out of the way until it lands. */
  away: boolean;
  /** Its tools come in by themselves; false where they take the place of the editor's. */
  arrives: boolean;
  onMovePress: (event: PointerEvent<HTMLButtonElement>) => void;
  onMoveClick: (event: MouseEvent<HTMLButtonElement>) => void;
  onMoveKey: (event: KeyboardEvent<HTMLButtonElement>) => void;
  onMoveBlur: () => void;
  onResize: (way: 1 | -1) => void;
  onDelete: () => void;
}

/**
 * The tools of the chosen block of text: move it, its letters smaller or
 * larger, take it away. A line under them says what a tool cannot do here and
 * why, or how the keyboard moves the text.
 */
export function BlockTools(props: BlockToolsProps) {
  const { block, list, lift, scale, sheet, size, away } = props;
  const { t, dir } = useI18n();
  const hold = lift?.held ?? null;
  const movable = canMove(block);
  const now = lift ? placeNow(lift) : block;
  const smaller = movable && nextSize(size, -1) !== null;
  const next = movable ? nextSize(size, 1) : null;
  const larger = next !== null && growsOnPage(now, block.direction, next / block.fontSize, sheet, block.reach);
  const toolbarKeys = useToolbarKeyboard(dir);
  const { note, id, setByKeyboard } = useMoveNote({ fixed: movable ? null : 'said', held: hold });
  const [noRoom, setNoRoom] = useState(false);

  const resize = (way: 1 | -1, possible: boolean) => {
    setNoRoom(!possible && way === 1);
    if (possible) props.onResize(way);
  };

  const [cx, cy] = lift?.held ? carried(lift) : [0, 0];
  const others = useMemo(() => othersOn(list, block, scale), [list, block, scale]);
  return (
    <ToolCard
      beside={() => inPx(now, scale)}
      others={others}
      direction={block.direction}
      carried={hold === 'hand' || hold === 'pointer' ? [cx * scale, cy * scale] : null}
      away={away}
      arrives={props.arrives}
      note={movable && hold === null && noRoom ? { id, words: t('edit.noRoomToGrow') } : note}
    >
      <div className="block-tools-row" role="toolbar" aria-label={t('edit.tools')} onKeyDown={toolbarKeys}>
        <MoveButton
          movable={movable}
          held={hold !== null}
          noteId={note ? id : undefined}
          onPress={props.onMovePress}
          onFollow={props.onMoveClick}
          onKey={props.onMoveKey}
          onKeyboard={setByKeyboard}
          onLeave={props.onMoveBlur}
        />
        <span className="block-tools-divider" aria-hidden="true" />
        <SizeButton label={t('edit.smaller')} icon={AArrowDown} possible={smaller} onPress={() => resize(-1, smaller)} />
        <output className="block-tools-size" aria-label={t('edit.sizeNow', { size: shownSize(size) })}>
          {shownSize(size)}
        </output>
        <SizeButton label={t('edit.larger')} icon={AArrowUp} possible={larger} onPress={() => resize(1, larger)} />
        <span className="block-tools-divider" aria-hidden="true" />
        <DeleteButton onPress={props.onDelete} />
      </div>
    </ToolCard>
  );
}

/** Takes the text off the page: the same button beside a chosen text and in its editor. */
export function DeleteButton({ onPress }: { onPress: () => void }) {
  const { t } = useI18n();
  return (
    <button type="button" className="icon-btn icon-btn-destructive" aria-label={t('edit.deleteText')} title={t('edit.deleteText')} onClick={onPress}>
      <Icon of={Trash2} />
    </button>
  );
}

/** Not `disabled` past its last step: a disabled button loses the keyboard, and a press of it says why. */
export function SizeButton({ label, icon, possible, onPress }: { label: string; icon: typeof AArrowUp; possible: boolean; onPress: () => void }) {
  return (
    <button type="button" className="icon-btn" aria-label={label} title={label} aria-disabled={!possible || undefined} onClick={onPress}>
      <Icon of={icon} />
    </button>
  );
}

/** A size as a person says it: 14, or 10.5; a file's 13.98 is 14. */
export function shownSize(size: number): string {
  return String(Math.round(size * 2) / 2);
}
