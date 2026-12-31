import { useEffect, useRef } from 'react';
import type { KeyboardEvent, PointerEvent, RefObject } from 'react';
import type { TextDirection } from '../core/types';
import { useT } from '../i18n/useT';
import { nudge, widthTo } from './blockGeometry';
import type { Extent } from './blockGeometry';
import { followPress } from './followPress';
import type { ParagraphBox } from './geometry';

interface WidthHandleProps {
  layer: RefObject<HTMLElement | null>;
  /** CSS px per point. */
  scale: number;
  sheet: Extent;
  direction: TextDirection;
  /** The size of the letters, in points. */
  size: number;
  /** The words' box as it is now, in points. */
  box: () => ParagraphBox | null;
  /** How wide the lines run now, and how wide they could, in points: what the ear is told. */
  width: number;
  most: number;
  onWidth: (width: number) => void;
  /** Pressed, and let go: `kept` is false when the person thought better of it. */
  onPull: (state: 'pulled' | 'kept' | 'back') => void;
}

/**
 * The handle on the end edge of the typing box: taken along the line, the
 * words run that far and go on to the next line there. The left and right
 * arrows do the same, a point at a time.
 */
export function WidthHandle({ layer, scale, sheet, direction, size, box, width, most, onWidth, onPull }: WidthHandleProps) {
  const t = useT();
  const pull = useRef<(() => void) | null>(null);
  useEffect(() => () => pull.current?.(), []);
  const rtl = direction === 'rtl';

  /** The words run `by` points further right (left for a negative one) than `from`; answers how far they went. */
  const take = (from: ParagraphBox, by: number): number => {
    const end = rtl ? from.x : from.x + from.width;
    const next = widthTo(end + by, from, direction, size, sheet);
    onWidth(next);
    return rtl ? from.width - next : next - from.width;
  };

  const onPointerDown = (event: PointerEvent) => {
    const [page, from] = [layer.current, box()];
    if (!page || !from || event.button !== 0) return;
    // The caret stays in the words.
    event.preventDefault();
    pull.current = followPress(event.nativeEvent, page, {
      onStart: () => onPull('pulled'),
      onMove: ([dx]) => [take(from, dx / scale) * scale, 0],
      onEnd: () => onPull('kept'),
      onCancel: () => onPull('back'),
    });
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const by = event.ctrlKey || event.metaKey || event.altKey ? null : nudge(event.key, event.shiftKey);
    const from = by && box();
    if (!by || !from) return;
    event.preventDefault();
    // Up is more, as on every slider.
    take(from, by[0] !== 0 ? by[0] : rtl ? by[1] : -by[1]);
  };

  return (
    <div
      className="typing-width"
      role="slider"
      tabIndex={0}
      aria-label={t('edit.width')}
      aria-orientation="horizontal"
      aria-valuemin={Math.round(size)}
      aria-valuemax={Math.round(most)}
      aria-valuenow={Math.round(width)}
      aria-valuetext={t('edit.widthNow', { mm: Math.round((width * 25.4) / 72) })}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
    />
  );
}
