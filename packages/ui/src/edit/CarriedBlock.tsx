import { useLayoutEffect, useRef } from 'react';
import type { CSSProperties } from 'react';
import type { Shift } from './blockGeometry';
import { drawnAt, isOver } from './lift';
import type { Lifted } from './useLifts';

interface CarriedBlockProps {
  lifted: Lifted;
  /** The page's counter as it is drawn on screen. */
  drawn: number;
  /** CSS px per PDF point at the current zoom. */
  scale: number;
}

/**
 * The words of a block off its page, as the page shows them, where the hand
 * has them; and paper over the words themselves where they were taken from.
 * Both are gone the moment the page itself has been drawn with the words
 * where they are.
 */
export function CarriedBlock({ lifted, drawn, scale }: CarriedBlockProps) {
  const { picture, returning } = lifted;
  const lift = drawnAt(lifted.lift, drawn);
  if (!picture || (isOver(lift) && !returning)) return null;
  const at = ([dx, dy]: Shift): CSSProperties => ({
    insetInlineStart: picture.box.x * scale,
    insetBlockStart: picture.box.y * scale,
    inlineSize: picture.box.width * scale,
    blockSize: picture.box.height * scale,
    transform: `translate3d(${dx * scale}px, ${dy * scale}px, 0)`,
  });
  const how = lift.gone ? 'gone' : returning ? 'returning' : lift.held ? 'held' : 'down';
  return (
    <>
      <OverPage className="edit-cover" canvas={picture.cover} how={how} style={at(lift.drawn)} />
      <OverPage className="edit-words" canvas={picture.words} how={how} style={at(lift.by)} />
    </>
  );
}

/** A canvas laid over the page. */
function OverPage({ className, canvas, how, style }: { className: string; canvas: HTMLCanvasElement; how?: string; style: CSSProperties }) {
  const frame = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    frame.current?.replaceChildren(canvas);
  }, [canvas]);
  return <div ref={frame} className={className} data-how={how} aria-hidden="true" style={style} />;
}
