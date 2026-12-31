import { memo } from 'react';
import { useT } from '../i18n/useT';
import type { Hold } from './lift';

interface BlockBoxProps {
  number: number;
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** How far it has been carried from there, in px. */
  dx: number;
  dy: number;
  chosen: boolean;
  held: Hold | null;
  /** On its way back to where it was. */
  returning: boolean;
  movable: boolean;
  /** Another text is being edited: a press here ends that first. */
  waiting: boolean;
}

/** A paragraph to point at. Apart, so that carrying one over a full page draws only that one again. */
export const BlockBox = memo(function BlockBox({ number, text, x, y, width, height, dx, dy, chosen, held, returning, movable, waiting }: BlockBoxProps) {
  const t = useT();
  return (
    <button
      type="button"
      className="edit-box"
      data-block={number}
      data-chosen={chosen || undefined}
      data-held={held ?? undefined}
      data-returning={returning || undefined}
      data-fixed={!movable || undefined}
      // The label carries the text, so the paragraph is identifiable
      // without sight; the number alone would not be.
      aria-label={t('edit.openParagraph', { index: number + 1, text: text.replaceAll('\n', ' ') })}
      title={t('edit.openParagraphShort', { index: number + 1 })}
      aria-disabled={waiting || undefined}
      style={{
        insetInlineStart: x,
        insetBlockStart: y,
        inlineSize: width,
        blockSize: height,
        transform: dx !== 0 || dy !== 0 ? `translate3d(${dx}px, ${dy}px, 0)` : undefined,
      }}
    />
  );
});
