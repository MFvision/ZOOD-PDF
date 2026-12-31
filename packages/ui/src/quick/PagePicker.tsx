import { memo, useCallback, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react';
import { Check, Scissors } from 'lucide-react';
import { Icon } from '../components/Icon';
import { cx } from '../components/cx';
import { useDevicePixelRatio } from '../components/useDevicePixelRatio';
import type { RemoteDocument } from '../core/client';
import { useI18n } from '../i18n/useT';
import { PagePictures } from './pagePictures';
import { boxShape, cutAt, drawingOrder, moveBy, nearestCut, nearestPage, pageAt, pageGrid, rowsBetween } from './pageGrid';
import type { PageGrid } from './pageGrid';
import type { Picks } from './pageWork';
import { stretchTo, turnOver } from './picking';
import type { Stretch } from './picking';
import './picker.css';

/**
 * A document's pages, all of them, to choose from by pointing at them: a
 * press turns a page over, a press that goes on across others takes them
 * too, Shift takes the stretch from the last one. In Split it is the places
 * between the pages that are pointed at, and the scissors cut there. One
 * component for both, so that they answer alike.
 *
 * The owner let a file go on the scissors and got a form asking for page
 * numbers, beside twelve small pictures that answered nothing (2026-12-31):
 * "it does not open the document for you to cut it". The document is the
 * form here, and a file of a thousand pages is as easy as one of three: only
 * the rows near the view are in the window, drawn as they come
 * (`pageGrid.ts`, `pagePictures.ts`).
 *
 * To a screen reader it is a listbox of many choices whose focus stays on
 * the list (`aria-activedescendant`), because the option in hand may be
 * scrolled out of the window at any time.
 */

/** The least a finger is sure of. */
const SMALLEST_TARGET = 44;
/** Between two pages, and between two the scissors stand between. */
const GAP = 20;
const GAP_TO_CUT = SMALLEST_TARGET;
/** Split: how far the strip under the pages of one new file shows around them. */
const STRIP = 10;
/** Rows kept ready above and below those on screen. */
const ROWS_AHEAD = 2;
/** While pages fly past none is drawn; it starts once they have been still for this long. */
const SETTLED_MS = 60;
/** How far a press moves before it is a sweep: a hand shakes, and a finger more. */
const SLOP = 6;
const FINGER_SLOP = 10;
/** A sweep this near the top or bottom brings more pages, faster the nearer it is, up to this many pixels a second. */
const EDGE = 40;
const EDGE_SPEED = 1400;

/** The watermark as it will stand on the pages it goes on. */
export interface PageMark {
  text: string;
  /** In points, as the page is measured. */
  size: number;
  color: string;
  /** 0 to 1. */
  opacity: number;
  /** Degrees counter-clockwise. */
  rotation: number;
  place: string;
}

export interface PagePickerProps {
  /** What it is called to a screen reader. */
  label: string;
  doc: RemoteDocument;
  picks: Picks;
  /** The pages chosen, or the pages cut after; zero-based. */
  chosen: ReadonlySet<number>;
  onChoose: (chosen: ReadonlySet<number>) => void;
  /** Ctrl+A or Cmd+A. */
  onAll: () => void;
  /** Enter: what the window's main button does. */
  onEnter: () => void;
  /** Split: which new file each page goes in. */
  fileOf?: readonly (number | null)[] | null;
  /** Resize: the paper the chosen pages go on, upright, in points. */
  paper?: readonly [number, number] | null;
  mark?: PageMark | null;
  /** The work has begun: nothing more is chosen or drawn, and the pages it takes lift off. */
  leaving?: boolean;
}

/** `size` made to fit in `room`, in whole pixels, never less than one. */
const fitted = (size: readonly [number, number], room: { width: number; height: number }) => {
  const [width, height] = [Math.max(1, size[0]), Math.max(1, size[1])];
  const scale = Math.min(room.width / width, room.height / height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), scale };
};

/** The picture of a page, put in its place when it comes. */
function usePicture(pictures: PagePictures, page: number) {
  const slot = useRef<HTMLSpanElement>(null);
  const picture = useSyncExternalStore(
    useCallback((changed: () => void) => pictures.watch(page, changed), [pictures, page]),
    () => pictures.picture(page),
  );
  useLayoutEffect(() => {
    if (!(picture instanceof HTMLCanvasElement)) return;
    slot.current?.append(picture);
    return () => {
      picture.remove();
      // It fades in the first time it is seen, not each time its page comes back.
      picture.classList.remove('is-new');
    };
  }, [picture]);
  return { slot, missing: picture === 'none' };
}

interface TileProps {
  id: string;
  page: number;
  count: number;
  picks: Picks;
  pictures: PagePictures;
  /** Where its box stands, from the side the language reads from. */
  x: number;
  y: number;
  box: { width: number; height: number };
  size: readonly [number, number];
  chosen: boolean;
  active: boolean;
  paper: readonly [number, number] | null;
  mark: PageMark | null;
  /** Split: the new file it goes in (null for none) and whether it is the first page of it; undefined while nothing is cut. */
  file: number | null | undefined;
  starts: boolean;
  /** How far the strip its file lies on goes past it on either side, to meet the next page's; null where the file starts or ends. */
  stripBefore: number | null;
  stripAfter: number | null;
}

const PageTile = memo(function PageTile({ id, page, count, picks, pictures, x, y, box, size, chosen, active, paper, mark, file, starts, stripBefore, stripAfter }: TileProps) {
  const { t } = useI18n();
  const { slot, missing } = usePicture(pictures, page);
  // Resize: the page, whole and centred on the new paper, which is turned the page's way.
  const upright = size[0] <= size[1];
  const sheet = fitted(chosen && paper ? (upright ? paper : [paper[1], paper[0]]) : size, box);
  const inside = fitted(size, sheet);
  const name = t('viewer.page', { page: page + 1 });
  const words = missing ? `${name}. ${t('quick.pick.noPicture')}` : name;
  const out = picks === 'cuts' && file === null;
  const role =
    picks === 'pages'
      ? { role: 'option', 'aria-selected': chosen, 'aria-label': words, 'aria-posinset': page + 1, 'aria-setsize': count, 'data-item': page }
      : picks === 'look'
        ? { role: 'listitem', 'aria-label': words, 'aria-posinset': page + 1, 'aria-setsize': count }
        : { 'aria-hidden': true };
  return (
    <div
      id={id}
      {...role}
      data-page={page + 1}
      className={cx('page-pick', active && 'is-active', chosen && 'is-chosen', out && 'is-out')}
      style={{ insetInlineStart: x, insetBlockStart: y, inlineSize: box.width }}
    >
      {picks === 'cuts' && !out ? (
        <span
          className={cx('page-pick-strip', stripBefore === null && 'starts', stripAfter === null && 'ends')}
          style={{ insetInlineStart: -(stripBefore ?? STRIP), insetInlineEnd: -(stripAfter ?? STRIP) }}
        />
      ) : null}
      <div className="page-pick-box" style={{ blockSize: box.height }}>
        <div className="page-pick-sheet" style={{ inlineSize: sheet.width, blockSize: sheet.height }}>
          <span ref={slot} className="page-pick-print" style={{ inlineSize: inside.width, blockSize: inside.height }} />
          {missing ? <span className="page-pick-missing">{t('quick.pick.noPicture')}</span> : null}
          {mark && chosen ? (
            <span className="page-pick-mark" data-place={mark.place}>
              <span dir="auto" style={{ color: mark.color, opacity: mark.opacity, fontSize: mark.size * inside.scale, transform: `rotate(${-mark.rotation}deg)` }}>
                {mark.text}
              </span>
            </span>
          ) : null}
          {out ? <span className="page-pick-out">{t('quick.cut.out')}</span> : null}
          {picks === 'pages' ? (
            <span className="page-pick-tick">
              <Icon of={Check} size={15} />
            </span>
          ) : null}
          {starts && typeof file === 'number' ? <span className="page-pick-file">{t('quick.preview.part', { part: file + 1 })}</span> : null}
        </div>
      </div>
      <span className="page-pick-number">{page + 1}</span>
    </div>
  );
});

interface CutProps {
  id: string;
  after: number;
  count: number;
  x: number;
  /** The foot of the pages it stands between, from the top of the first row. */
  foot: number;
  /** How high the taller of them is, and the lower: it cuts along the one, and stands in the middle of the other. */
  tall: number;
  low: number;
  chosen: boolean;
  active: boolean;
  near: boolean;
}

const CutMark = memo(function CutMark({ id, after, count, x, foot, tall, low, chosen, active, near }: CutProps) {
  const { t } = useI18n();
  const height = Math.max(tall, SMALLEST_TARGET);
  return (
    <div
      id={id}
      role="option"
      aria-selected={chosen}
      aria-label={t('quick.cut.after', { page: after + 1 })}
      aria-posinset={after + 1}
      aria-setsize={count}
      data-item={after}
      className={cx('page-cut', active && 'is-active', near && 'is-near')}
      style={{ insetInlineStart: x, insetBlockStart: foot - height, inlineSize: GAP_TO_CUT, blockSize: height }}
    >
      <span className="page-cut-middle" style={{ blockSize: low }}>
        <span className="page-cut-mark">
          <Icon of={Scissors} size={16} />
        </span>
      </span>
    </div>
  );
});

/** A sweep under way: where the pointer is, and what it has taken so far. */
interface Sweep {
  pointer: number;
  x: number;
  y: number;
  /** Null until it reaches something to take, when it began between two pages. */
  stretch: Stretch | null;
  at: number | null;
  moved: boolean;
}

export function PagePicker({ label, doc, picks, chosen, onChoose, onAll, onEnter, fileOf = null, paper = null, mark = null, leaving = false }: PagePickerProps) {
  const { dir } = useI18n();
  const rtl = dir === 'rtl';
  const id = useId();
  const density = useDevicePixelRatio();
  const scroller = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLDivElement>(null);
  const { pageCount: count, pageSizes: sizes } = doc;
  const cutting = picks === 'cuts';
  // What is pointed at: every page, or every place between two.
  const items = cutting ? Math.max(0, count - 1) : count;

  /** The room there is, and how far down it is scrolled (kept only as closely as it changes the rows shown). */
  const [view, setView] = useState<{ width: number; height: number; top: number } | null>(null);
  const [active, setActive] = useState(0);
  /** The list was last moved in by keyboard: the option in hand is framed. */
  const [byKeys, setByKeys] = useState(false);
  /** Split: the scissors nearest the pointer, which a press would use. */
  const [near, setNear] = useState<number | null>(null);
  /** A sweep held at the top (negative) or bottom edge: how fast the pages come, 0 to 1. */
  const [edge, setEdge] = useState(0);

  const width = view?.width ?? 0;
  const height = view?.height ?? 0;
  const shape = useMemo(() => boxShape(sizes), [sizes]);
  const grid = useMemo<PageGrid | null>(
    () => (width > 0 && height > 0 && count > 0 ? pageGrid({ width, height }, count, shape, cutting ? GAP_TO_CUT : GAP, cutting) : null),
    [width, height, count, shape, cutting],
  );
  const pictures = useMemo(() => new PagePictures(doc), [doc]);
  useEffect(() => () => pictures.clear(), [pictures]);

  /** The first row on screen and the one after the last. */
  const rowsAt = (top: number): [number, number] => (grid ? rowsBetween(grid, top, top + height) : [0, 0]);
  const seen = rowsAt(view?.top ?? 0);
  const [from, to] = grid ? [Math.max(0, seen[0] - ROWS_AHEAD), Math.min(grid.rows, seen[1] + ROWS_AHEAD)] : [0, 0];

  /* ---- The room, and the place in the document ------------------------------------- */

  /** The page at the top of the view and how far into its row that is, so a window made wider or narrower stays where it was. */
  const place = useRef<{ page: number; into: number } | null>(null);

  // Not once the work has begun: the pages stay as they were chosen while the window around them changes.
  const onRoom = useEffectEvent((room: { width: number; height: number; top: number }) => {
    if (!leaving) setView(room);
  });
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) onRoom({ width: Math.floor(entry.contentRect.width), height: Math.floor(entry.contentRect.height), top: element.scrollTop });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const at = place.current;
    if (grid && at && scroller.current) scroller.current.scrollTop = (Math.floor(at.page / grid.columns) + at.into) * grid.pitch;
  }, [grid]);

  const onScroll = () => {
    if (!grid || !view || !scroller.current) return;
    const top = scroller.current.scrollTop;
    place.current = { page: Math.floor(top / grid.pitch) * grid.columns, into: (top % grid.pitch) / grid.pitch };
    const [first, last] = rowsAt(top);
    if (first !== seen[0] || last !== seen[1]) setView({ ...view, top });
    // The wheel turned while the button is held: the sweep is over other pages now.
    if (sweep.current) sweepTo(sweep.current.x, sweep.current.y);
  };

  /** Scrolls just enough to have `item` whole on screen. */
  const bring = (item: number) => {
    const element = scroller.current;
    if (!grid || !element) return;
    const top = Math.floor(item / grid.columns) * grid.pitch;
    const around = field.current?.offsetTop ?? 0;
    if (top < element.scrollTop) element.scrollTop = top;
    else if (top + grid.pitch + around > element.scrollTop + element.clientHeight) element.scrollTop = top + grid.pitch + around - element.clientHeight;
  };

  /* ---- The pictures ------------------------------------------------------------------ */

  const drawn = useRef(false);
  const inHand = cutting ? null : active;
  const [seenFrom, seenTo] = seen;
  useEffect(() => {
    if (!grid || leaving) return;
    const pages = drawingOrder(grid, count, [seenFrom, seenTo], [from, to], inHand);
    const timer = window.setTimeout(
      () => {
        drawn.current = true;
        pictures.want(pages, (page) => fitted(sizes[page] ?? [1, 1], grid).scale * density);
      },
      drawn.current ? SETTLED_MS : 0,
    );
    return () => window.clearTimeout(timer);
  }, [grid, count, sizes, seenFrom, seenTo, from, to, inHand, density, pictures, leaving]);
  useEffect(() => {
    if (leaving) pictures.stop();
  }, [leaving, pictures]);

  /* ---- Choosing ------------------------------------------------------------------------ */

  /** The stretch Shift is drawing, with what it last gave: it goes on only from there. */
  const reach = useRef<{ stretch: Stretch; gave: ReadonlySet<number> } | null>(null);
  const sweep = useRef<Sweep | null>(null);
  /** A finger put down, before it is known for a tap, a scroll or a sweep. */
  const finger = useRef<{ pointer: number; x: number; y: number; item: number | null } | null>(null);
  /** The press was dealt with as it went down: the click that ends it is not another. */
  const pressed = useRef(false);

  const turn = (item: number) => {
    reach.current = null;
    setActive(item);
    onChoose(turnOver(chosen, item));
  };

  const reachTo = (item: number) => {
    const last = reach.current;
    const goesOn = last && last.gave.size === chosen.size && [...chosen].every((one) => last.gave.has(one));
    const stretch = goesOn ? last.stretch : { from: active, before: chosen, takes: true };
    const gave = stretchTo(stretch, item);
    reach.current = { stretch, gave };
    setActive(item);
    onChoose(gave);
  };

  /** A place in the window as a place among the pages, from the side the language reads from. */
  const among = (clientX: number, clientY: number) => {
    const box = field.current!.getBoundingClientRect();
    return { x: rtl ? box.right - clientX : clientX - box.left, y: clientY - box.top };
  };
  /** What a press there is on: a page, or in Split the nearest place to cut in that row. */
  const under = (clientX: number, clientY: number): number | null => {
    if (!grid || !field.current) return null;
    const { x, y } = among(clientX, clientY);
    if (!cutting) return pageAt(grid, count, x, y);
    return x < 0 || x > grid.columns * (grid.width + grid.gap) ? null : cutAt(grid, count, x, y);
  };

  const sweepTo = (clientX: number, clientY: number) => {
    const now = sweep.current;
    if (!now || !grid || items === 0) return;
    now.x = clientX;
    now.y = clientY;
    if (!now.stretch) {
      const first = under(clientX, clientY);
      if (first === null) return;
      now.stretch = { from: first, before: chosen, takes: !chosen.has(first) };
    }
    const { x, y } = among(clientX, clientY);
    const item = cutting ? nearestCut(grid, count, x, y) : nearestPage(grid, count, x, y);
    if (item === now.at) return;
    now.at = item;
    setActive(item);
    onChoose(stretchTo(now.stretch, item));
  };

  const endSweep = () => {
    sweep.current = null;
    finger.current = null;
    setEdge(0);
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    pressed.current = false;
    if (!grid || leaving || picks === 'look' || event.button !== 0 || !event.isPrimary) return;
    // The scroll bar is the list's own, and not a place to choose from.
    const edgeOf = event.currentTarget.getBoundingClientRect();
    const along = rtl ? edgeOf.right - event.clientX : event.clientX - edgeOf.left;
    if (along > event.currentTarget.clientWidth) return;
    setByKeys(false);
    const item = under(event.clientX, event.clientY);
    if (event.pointerType === 'touch') {
      finger.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, item };
      return;
    }
    pressed.current = true;
    if (event.shiftKey && item !== null) return reachTo(item);
    reach.current = null;
    sweep.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, stretch: null, at: null, moved: false };
    if (item !== null) sweepTo(event.clientX, event.clientY);
  };

  const onPointerMove = useEffectEvent((event: PointerEvent) => {
    const down = finger.current;
    if (down && !sweep.current && event.pointerId === down.pointer) {
      const [across, along] = [Math.abs(event.clientX - down.x), Math.abs(event.clientY - down.y)];
      // Up or down is a scroll, which the browser does; along the row is a sweep.
      if (Math.max(across, along) < FINGER_SLOP) return;
      finger.current = null;
      if (along > across || down.item === null) return;
      pressed.current = true;
      reach.current = null;
      sweep.current = { pointer: down.pointer, x: down.x, y: down.y, stretch: { from: down.item, before: chosen, takes: !chosen.has(down.item) }, at: null, moved: true };
    }
    const now = sweep.current;
    if (!now || event.pointerId !== now.pointer) return;
    // Let go where the window could not hear it (over a dialog of the system's).
    if (event.pointerType !== 'touch' && (event.buttons & 1) === 0) return endSweep();
    if (!now.moved && Math.hypot(event.clientX - now.x, event.clientY - now.y) < SLOP) return;
    now.moved = true;
    sweepTo(event.clientX, event.clientY);
    const box = scroller.current?.getBoundingClientRect();
    if (!box) return;
    const past = event.clientY > box.bottom - EDGE ? event.clientY - (box.bottom - EDGE) : event.clientY < box.top + EDGE ? event.clientY - (box.top + EDGE) : 0;
    setEdge(Math.max(-1, Math.min(1, Math.round((past / EDGE) * 10) / 10)));
  });
  const onPointerEnd = useEffectEvent((event: PointerEvent) => {
    if (event.pointerId === (sweep.current ?? finger.current)?.pointer) endSweep();
  });
  // On the window: a sweep goes on past the edge of the list, and of the window.
  useEffect(() => {
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerEnd);
    window.addEventListener('pointercancel', onPointerEnd);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerEnd);
      window.removeEventListener('pointercancel', onPointerEnd);
    };
  }, []);

  // Held at the edge, the pages come by themselves and are taken as they do.
  const moveOn = useEffectEvent((by: number) => {
    const element = scroller.current;
    const now = sweep.current;
    if (!element || !now) return;
    element.scrollTop += by;
    sweepTo(now.x, now.y);
  });
  useEffect(() => {
    if (edge === 0) return;
    let last: number | null = null;
    let frame = requestAnimationFrame(function step(now) {
      if (last !== null) moveOn(edge * EDGE_SPEED * (Math.min(100, now - last) / 1000));
      last = now;
      frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [edge]);

  /** A finger's tap, or a click with no press behind it (its `detail` is 0), as a screen reader makes one. */
  const onClick = (event: ReactMouseEvent) => {
    if (pressed.current && event.detail > 0) {
      pressed.current = false;
      return;
    }
    if (leaving || picks === 'look') return;
    const option = (event.target as HTMLElement).closest<HTMLElement>('[data-item]');
    const item = option ? Number(option.dataset.item) : under(event.clientX, event.clientY);
    if (item === null) return;
    if (event.shiftKey) reachTo(item);
    else turn(item);
  };

  const onKeyDown = (event: ReactKeyboardEvent) => {
    if (!grid || leaving || picks === 'look' || items === 0 || event.ctrlKey || event.metaKey || event.altKey) return;
    // Not one more press on the page in hand: whoever clicks the last page and then Enter means "go".
    if (event.key === 'Enter') {
      event.preventDefault();
      onEnter();
      return;
    }
    if (event.key === ' ') {
      event.preventDefault();
      setByKeys(true);
      turn(active);
      bring(active);
      return;
    }
    const next = moveBy(event.key, active, items, grid, rtl, height);
    if (next === null) return;
    event.preventDefault();
    setByKeys(true);
    if (event.shiftKey) reachTo(next);
    else {
      reach.current = null;
      setActive(next);
    }
    bring(next);
  };

  // Ctrl+A or Cmd+A from anywhere in the window, but for a field with text of its own to choose.
  const onWindowKey = useEffectEvent((event: KeyboardEvent) => {
    if (leaving || picks === 'look' || items === 0 || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
    // On an Arabic keyboard the key says «ش»: its place on the keyboard is what counts there.
    if (event.key.toLowerCase() !== 'a' && !(event.code === 'KeyA' && !/^[a-z]$/i.test(event.key))) return;
    if ((event.target as HTMLElement | null)?.closest?.('input, textarea, select')) return;
    event.preventDefault();
    reach.current = null;
    onAll();
  });
  useEffect(() => {
    window.addEventListener('keydown', onWindowKey);
    return () => window.removeEventListener('keydown', onWindowKey);
  }, []);

  /* ---- What is in the window -------------------------------------------------------------- */

  const shown: number[] = [];
  if (grid) {
    for (let page = from * grid.columns; page < Math.min(count, to * grid.columns); page += 1) shown.push(page);
    // The option in hand is never taken away, however far it is scrolled past: the list points to it.
    if (active < count && picks !== 'look' && !(active >= from * grid.columns && active < to * grid.columns)) shown.push(active);
  }
  const at = (page: number) => ({ x: (page % grid!.columns) * (grid!.width + grid!.gap), y: Math.floor(page / grid!.columns) * grid!.pitch });
  const box = useMemo(() => ({ width: grid?.width ?? 0, height: grid?.height ?? 0 }), [grid]);
  const cut = cutting && fileOf !== null && (chosen.size > 0 || fileOf.some((file) => file === null));
  const joined = (page: number) => page >= 0 && page + 1 < count && !chosen.has(page);
  /** Split: the strip under a page meets the next one's half way across the gap; at the end of a row it runs out over the scissors, to go on in the next. */
  const strips = (page: number) => {
    const column = page % grid!.columns;
    return {
      stripBefore: !joined(page - 1) ? null : column === 0 ? STRIP : GAP_TO_CUT / 2,
      stripAfter: !joined(page) ? null : column === grid!.columns - 1 ? GAP_TO_CUT : GAP_TO_CUT / 2,
    };
  };
  /** Split: where the scissors after a page stand. Pages stand on the foot of their boxes, and the one after the last of a row is not beside it. */
  const scissors = (page: number) => {
    const tallOf = (one: number) => fitted(sizes[one] ?? [1, 1], box).height;
    const [before, after] = [tallOf(page), (page + 1) % grid!.columns === 0 ? tallOf(page) : tallOf(page + 1)];
    return { x: at(page).x + grid!.width, foot: at(page).y + grid!.height, tall: Math.max(before, after), low: Math.min(before, after) };
  };

  return (
    <div
      ref={scroller}
      className="page-picks"
      role={picks === 'look' ? 'list' : 'listbox'}
      aria-label={label}
      aria-multiselectable={picks === 'look' ? undefined : true}
      aria-activedescendant={picks !== 'look' && grid && items > 0 ? `${id}-${Math.min(active, items - 1)}` : undefined}
      tabIndex={0}
      data-by-keys={byKeys || undefined}
      data-leaving={leaving || undefined}
      inert={leaving}
      onScroll={onScroll}
      onPointerDown={onPointerDown}
      onPointerMove={cutting ? (event) => event.pointerType !== 'touch' && setNear(under(event.clientX, event.clientY)) : undefined}
      onPointerLeave={cutting ? () => setNear(null) : undefined}
      onClick={onClick}
      onKeyDown={onKeyDown}
    >
      {grid ? (
        <div
          ref={field}
          role="presentation"
          className={cx('page-picks-field', cutting && 'is-cutting')}
          style={{ inlineSize: grid.columns * (grid.width + grid.gap) - (cutting ? 0 : grid.gap), blockSize: grid.rows * grid.pitch }}
        >
          {shown.map((page) => (
            <PageTile
              key={page}
              id={cutting ? `${id}-page-${page}` : `${id}-${page}`}
              page={page}
              count={count}
              picks={picks}
              pictures={pictures}
              {...at(page)}
              box={box}
              size={sizes[page] ?? [1, 1]}
              chosen={!cutting && chosen.has(page)}
              active={!cutting && page === active}
              paper={paper}
              mark={mark}
              file={cut ? fileOf[page] : undefined}
              starts={cut && fileOf[page] !== null && (page === 0 || chosen.has(page - 1))}
              {...(cutting ? strips(page) : { stripBefore: null, stripAfter: null })}
            />
          ))}
          {cutting
            ? shown
                .filter((page) => page < items)
                .map((page) => (
                  <CutMark key={page} id={`${id}-${page}`} after={page} count={items} {...scissors(page)} chosen={chosen.has(page)} active={page === active} near={page === near} />
                ))
            : null}
        </div>
      ) : null}
    </div>
  );
}
