import { Fragment, memo, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import type { FocusEvent, KeyboardEvent, MouseEvent, PointerEvent, RefObject, SyntheticEvent } from 'react';
import type { RemoteDocument } from '../core/client';
import type { ParagraphData } from '../core/types';
import { useFormRuntime } from '../forms/FormRuntime';
import { useT } from '../i18n/useT';
import { useAppDispatch, useAppState, useServices } from '../state/AppContext';
import { AddTextEditor } from './AddTextEditor';
import { alongOneAxis, growsOnPage, keepOnPage, nextSize, nudge } from './blockGeometry';
import type { Extent, Shift } from './blockGeometry';
import { pictureOf } from './blockPicture';
import { BlockTools } from './BlockTools';
import { CarriedBlock } from './CarriedBlock';
import type { BlockRef } from './editStack';
import { followPointer, followPress, scrollerOf } from './followPress';
import type { ParagraphBox } from './geometry';
import { carried, carry, made, numberIn, placeNow, refused, setDown, takeAgain, takeAway, takeUp } from './lift';
import type { Hold, Lift } from './lift';
import { ParagraphEditor } from './ParagraphEditor';
import { canMove, whereIs } from './textBlocks';
import { useLifts } from './useLifts';
import type { Lifted } from './useLifts';
import { useParagraphs, useShownBlocks } from './useParagraphs';
import { useTextActions } from './useTextActions';

interface EditLayerProps {
  document: RemoteDocument;
  /** 0-based page index, as the core numbers pages. */
  index: number;
  /** CSS px per PDF point at the current zoom. */
  scale: number;
  /** The page as it is drawn: what is carried is taken from it. */
  canvas: RefObject<HTMLCanvasElement | null>;
  /** The page's edit counter as that drawing has it; -1 before there is one. */
  drawn: number;
}

const NOWHERE: Shift = [0, 0];

/**
 * Edit mode over one page: a hit target per paragraph, and the in-place editor
 * for the one being edited.
 *
 * Each target is a real `<button>`, so Tab reaches every paragraph and Enter
 * opens it without a pointer. Pressed and dragged it moves; focused, moved or
 * just added it is the chosen one, with its tools beside it (`BlockTools`).
 * Geometry is physical page space, hence the `direction: ltr` container,
 * exactly like the selectable text layer.
 *
 * What is on screen is a moment behind the document: the engine changes the
 * file, its blocks are read again, the page is drawn again. `useShownBlocks`
 * keeps the three together, and `useLifts` what the hand has done meanwhile.
 */
export function EditLayer({ document, index, scale, canvas, drawn }: EditLayerProps) {
  const t = useT();
  const { edit } = useAppState();
  const dispatch = useAppDispatch();
  const { commitParagraph, addText, changeInTurn, pageRevision } = useServices();
  const layer = useRef<HTMLDivElement | null>(null);
  const revision = edit.pageRevisions[index] ?? 0;
  const here = (block: BlockRef | null) => (block?.page === index ? block.paragraphIndex : null);
  const read = useParagraphs(document, index, revision);
  const shown = useShownBlocks(read, { revision, drawn, chosen: here(edit.chosen), editing: here(edit.editing) });
  const [lifted, lifts] = useLifts(shown, drawn);
  const text = useTextActions(index);
  const [said, setSaid] = useState('');
  /** Larger or smaller, asked for and not drawn yet: the size the tools say meanwhile. */
  const [sizing, setSizing] = useState<{ block: ParagraphData; size: number } | null>(null);
  const { placing, adding, addSize, busy } = edit;
  const addingHere = adding?.page === index ? adding : null;
  const [sheetWidth, sheetHeight] = document.pageSizes[index] ?? [0, 0];
  const sheet = useMemo<Extent>(() => ({ width: sheetWidth, height: sheetHeight }), [sheetWidth, sheetHeight]);
  // The form's fields on this page. A field's value is the field's, not the
  // page's text: a click on one says where it is filled in, rather than open
  // the paragraph editor on the words around it (the owner's HR form,
  // 2026-12-21, where a click on a drop-down opened "Manager score 5 …").
  const { model } = useFormRuntime();
  const fieldRects = (model?.fields ?? []).flatMap((field) =>
    field.widgets.filter((widget) => widget.page === index).map((widget) => ({ name: field.name, rect: widget.rect })),
  );

  const list = shown?.list ?? [];
  const editing = shown?.editing ?? null;
  /** Each lifted block by its number in the list on screen. */
  const liftedAs = new Map<number, Lifted>();
  for (const one of lifted) {
    const number = shown && numberIn(one.lift, shown.list, shown.at);
    if (number !== null && number !== undefined) liftedAs.set(number, one);
  }
  const chosen = shown?.chosen ?? null;
  const chosenBlock = editing === null ? list.find((one) => one.index === chosen && !liftedAs.get(chosen)?.lift.gone) : undefined;

  /** Stops following the pointer; for the page going away, and the keyboard taking over. */
  const following = useRef<(() => void) | null>(null);
  useEffect(() => () => following.current?.(), []);
  /** A press of the pointer brings the focus with it: that is not someone reaching a block with the keyboard. */
  const pressing = useRef(false);
  /** The block changed under the hand that did it: the keyboard goes on from its tools. */
  const goOn = useRef(false);

  /* ------------------------------------------------- choosing and opening */

  /**
   * Opens `block`, chooses it, or lets go of the chosen one. In turn with the
   * changes still being made: they give blocks other numbers, and choose the
   * one they were made to when they are done.
   */
  const aim = (what: 'open' | 'choose', block: ParagraphData | null) => {
    const off = block && liftedAs.get(block.index);
    const meant = block && { text: block.text, box: off ? placeNow(off.lift) : block };
    void changeInTurn(async (doc) => {
      const number = !block || pageRevision(index) === shown?.at ? block?.index : whereIs(meant!, await doc.paragraphs(index));
      const target = number === undefined || number === null ? null : { page: index, paragraphIndex: number };
      if (what === 'choose') dispatch({ type: 'EDIT_CHOOSE', block: target });
      else if (target) dispatch({ type: 'EDIT_OPEN', ...target });
    });
  };

  /* --------------------------------------------------------------- moving */

  const lift = (block: ParagraphData, hold: Hold): number => {
    const already = liftedAs.get(block.index);
    if (already) {
      lifts.change(already.id, (one) => takeAgain(one, hold));
      return already.id;
    }
    const picture = canvas.current && pictureOf(canvas.current, block, sheet, scale);
    return lifts.add(takeUp(block, shown?.at ?? -1, hold), picture);
  };

  /** `by` more than where this hold began, kept on the page. */
  const carryTo = (id: number, by: Shift): Shift => {
    const one = lifts.get(id);
    if (!one) return NOWHERE;
    const start: ParagraphBox = { ...one.block, x: one.block.x + one.from[0], y: one.block.y + one.from[1] };
    const kept = keepOnPage(by, start, sheet);
    lifts.change(id, (was) => carry(was, kept));
    return kept;
  };

  /** Let go: what this hold did is one change to the file, and one step for Undo. */
  const letGo = async (id: number) => {
    following.current?.();
    following.current = null;
    const one = lifts.get(id);
    if (!one?.held) return;
    const by = carried(one);
    if (by[0] === 0 && by[1] === 0) {
      lifts.goBack(id, (was) => ({ ...was, held: null }));
      return;
    }
    goOn.current = true;
    lifts.change(id, setDown);
    // One that was refused takes those asked for after it along: they set out from where it never got.
    const has = await text.move(() => {
      const now = lifts.get(id);
      return now?.asked.some((asked) => asked.revision === null) ? now : null;
    }, by);
    if (has === null) lifts.goBack(id, refused);
    else lifts.change(id, (was) => made(was, has));
  };
  const putBack = (id: number) => lifts.goBack(id, (was) => ({ ...was, held: null, by: was.from }));

  const inPx = (byPx: Shift, shiftKey: boolean): Shift => {
    const by: Shift = [byPx[0] / scale, byPx[1] / scale];
    return shiftKey ? alongOneAxis(by) : by;
  };

  /** A press on a block, or on the Move beside it, followed until it is let go. */
  const follow = (event: PointerEvent, block: ParagraphData, holdFirst: boolean) => {
    const page = layer.current;
    if (!page || event.button !== 0) return;
    let id = 0;
    following.current = followPress(event.nativeEvent, page, {
      holdFirst,
      onStart: () => {
        id = lift(block, 'hand');
        aim('choose', block);
      },
      onMove: (byPx, shiftKey) => {
        const [dx, dy] = carryTo(id, inPx(byPx, shiftKey));
        return [dx * scale, dy * scale];
      },
      onEnd: () => void letGo(id),
      onCancel: () => putBack(id),
    });
  };

  /* ---------------------------------------------------- the chosen block */

  const chosenLift = chosenBlock && liftedAs.get(chosenBlock.index);
  const held = chosenLift?.lift.held ?? null;
  /** Whether the block itself is in the hand, and not its Move. */
  const [byItself, setByItself] = useState(false);

  /** Move clicked and not dragged: the text follows the pointer until the next click. */
  const carryByPointer = (event: MouseEvent, block: ParagraphData) => {
    const page = layer.current;
    if (!page) return;
    const id = lift(block, 'pointer');
    following.current = followPointer(event.nativeEvent, page, {
      onMove: (byPx, shiftKey) => {
        const [dx, dy] = carryTo(id, inPx(byPx, shiftKey));
        return [dx * scale, dy * scale];
      },
      // Under a finger the text has nothing to follow: its middle goes where the finger came down.
      onTap: ({ x, y }) => {
        const one = lifts.get(id);
        if (!one) return;
        const now = placeNow({ ...one, by: one.from });
        carryTo(id, [x / scale - now.x - now.width / 2, y / scale - now.y - now.height / 2]);
      },
      onEnd: () => void letGo(id),
      onCancel: () => putBack(id),
    });
  };

  const sayPlace = (id: number) => {
    const one = lifts.get(id);
    if (!one) return;
    const { x, y } = placeNow(one);
    const mm = (points: number) => Math.round((points * 25.4) / 72);
    setSaid(t('edit.placeNow', { x: mm(x), y: mm(y) }));
  };

  /** Move with the keyboard: the arrows carry it, Enter keeps it, Escape puts it back. */
  const onMoveKey = (event: KeyboardEvent, block: ParagraphData) => {
    const mod = event.ctrlKey || event.metaKey || event.altKey;
    const already = liftedAs.get(block.index);
    const holding = already?.lift.held ? already.id : null;
    const by = mod ? null : nudge(event.key, event.shiftKey);
    if (by) {
      event.preventDefault();
      // The pointer had it: from here on the arrows do, and Escape still puts it back where it was.
      if (already?.lift.held === 'pointer') {
        following.current?.();
        following.current = null;
        lifts.change(already.id, (one) => ({ ...one, held: 'keys' }));
      }
      const id = holding ?? lift(block, 'keys');
      const now = lifts.get(id);
      const sofar = now ? carried(now) : NOWHERE;
      carryTo(id, [sofar[0] + by[0], sofar[1] + by[1]]);
      sayPlace(id);
      return;
    }
    if (holding === null) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      void letGo(holding);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      putBack(holding);
      setSaid('');
    } else if (mod) {
      // Save, Undo and the rest are about the text where it is now.
      void letGo(holding);
    }
  };

  const resize = async (block: ParagraphData, way: 1 | -1) => {
    const size = nextSize(sizing?.block === block ? sizing.size : block.fontSize, way);
    if (size === null) return;
    setSizing({ block, size });
    goOn.current = true;
    const target = liftedAs.get(block.index)?.id;
    const as = takeUp(block, shown?.at ?? -1, 'hand');
    const has = await text.resize(() => (target === undefined ? as : (lifts.get(target) ?? as)), way);
    if (has === null) setSizing(null);
  };

  const remove = async (block: ParagraphData) => {
    const id = lift(block, 'hand');
    lifts.change(id, takeAway);
    // The words are gone from under the keyboard: it goes to the page, where Undo and the arrows still work.
    if (layer.current) scrollerOf(layer.current)?.focus({ preventScroll: true });
    const has = await text.remove(() => lifts.get(id));
    if (has === null) lifts.goBack(id, refused);
    else lifts.change(id, (was) => made(was, has));
  };

  // The keyboard goes on from where the hand left off: from the tools of what
  // was just added, moved or changed, unless the person has gone elsewhere.
  useEffect(() => {
    const move = layer.current?.querySelector<HTMLElement>('.block-tools-move');
    if (!goOn.current || !move) return;
    goOn.current = false;
    const active = window.document.activeElement;
    const nowhere = !active || active === window.document.body || active.matches('.viewer, .edit-box');
    if (nowhere) move.focus({ preventScroll: true });
  }, [shown, lifted]);

  // With nothing in particular focused (a page dragged on in Safari, which
  // gives a pressed button no focus), the keys are still about the chosen
  // text. A click anywhere else on the pages lets go of it.
  const keysFromNowhere = useEffectEvent((event: globalThis.KeyboardEvent) => {
    const view = layer.current && scrollerOf(layer.current);
    if (event.defaultPrevented || !chosenBlock || held || (event.target !== window.document.body && event.target !== view)) return;
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      void remove(chosenBlock);
    } else if (event.key === 'Escape') aim('choose', null);
  });
  const letGoOfChosen = useEffectEvent(() => aim('choose', null));
  const hasChosen = chosenBlock !== undefined;
  useEffect(() => {
    const view = layer.current && scrollerOf(layer.current);
    if (!hasChosen || !view) return;
    const onViewClick = (event: globalThis.MouseEvent) => {
      if (!(event.target instanceof Element) || event.target.closest('.edit-box, .edit-field, .block-tools, .paragraph-editor')) return;
      letGoOfChosen();
    };
    const onKey = (event: globalThis.KeyboardEvent) => keysFromNowhere(event);
    view.addEventListener('click', onViewClick);
    window.addEventListener('keydown', onKey);
    return () => {
      view.removeEventListener('click', onViewClick);
      window.removeEventListener('keydown', onKey);
    };
  }, [hasChosen]);

  /* ------------------------------------------------ what a page is told */

  /** The block an event on the layer is about; none for the tools, the editor and the fields. */
  const blockAt = (event: SyntheticEvent): ParagraphData | undefined => {
    const number = (event.target as Element).closest<HTMLElement>('.edit-box')?.dataset.block;
    return number === undefined ? undefined : list.find((one) => one.index === Number(number));
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    const block = blockAt(event);
    if (!block) return;
    pressing.current = true;
    if (!canMove(block)) return;
    setByItself(true);
    follow(event, block, event.pointerType === 'touch' && block.index !== chosen);
  };
  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    const block = blockAt(event);
    pressing.current = false;
    if (block) aim('open', block);
  };
  const onFocus = (event: FocusEvent<HTMLDivElement>) => {
    const block = blockAt(event);
    if (block && !pressing.current && block.index !== chosen) aim('choose', block);
  };
  /** Keys on the chosen block and on its tools; the arrows are Move's, and are used by then. */
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as Element;
    if (event.defaultPrevented || !chosenBlock || !target.closest('.edit-box, .block-tools')) return;
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      void remove(chosenBlock);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      const box = boxOf(chosenBlock.index);
      aim('choose', null);
      // Its tools are about to go: the keyboard stays on the text itself, without choosing it again.
      pressing.current = true;
      box?.focus({ preventScroll: true });
      pressing.current = false;
    }
  };
  const boxOf = (number: number) => layer.current?.querySelector<HTMLElement>(`.edit-box[data-block="${number}"]`) ?? null;

  /** Turns a click inside the overlay into page points. */
  const pointAt = (event: MouseEvent<HTMLDivElement>) => {
    const box = layer.current?.getBoundingClientRect();
    if (!box) return null;
    return { x: (event.clientX - box.left) / scale, y: (event.clientY - box.top) / scale };
  };

  const seen = new Map<string, number>();
  return (
    <div className="edit-layer" ref={layer} onPointerDown={onPointerDown} onClick={onClick} onFocus={onFocus} onKeyDown={onKeyDown}>
      {placing && (
        <div
          className="edit-place-target"
          role="button"
          tabIndex={0}
          aria-label={t('edit.placeHere')}
          onClick={(event) => {
            const point = pointAt(event);
            if (point) dispatch({ type: 'EDIT_ADD_AT', page: index, x: point.x, y: point.y });
          }}
          onKeyDown={(event) => {
            // Without a pointer, Enter drops the box in the middle of the page.
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            const box = layer.current?.getBoundingClientRect();
            if (!box) return;
            dispatch({
              type: 'EDIT_ADD_AT',
              page: index,
              x: box.width / 2 / scale,
              y: box.height / 2 / scale,
            });
          }}
        />
      )}
      {addingHere && (
        <AddTextEditor
          left={addingHere.x * scale}
          top={addingHere.y * scale}
          size={addSize * scale}
          busy={busy}
          onCancel={() => dispatch({ type: 'EDIT_CANCEL' })}
          onCommit={(words) => {
            goOn.current = true;
            void addText(index, addingHere.x, addingHere.y, addSize, words);
          }}
        />
      )}
      {lifted.map((one) => (
        <CarriedBlock key={one.id} lifted={one} drawn={drawn} scale={scale} />
      ))}
      {list.map((paragraph) => {
        // By its words and not its number: moved or changed, a block keeps the keyboard.
        const times = seen.get(paragraph.text) ?? 0;
        seen.set(paragraph.text, times + 1);
        const key = `${times} ${paragraph.text}`;
        if (paragraph.index === editing) {
          return (
            <ParagraphEditor
              key={key}
              paragraph={paragraph}
              scale={scale}
              busy={busy}
              onCancel={() => {
                goOn.current = true;
                dispatch({ type: 'EDIT_CANCEL' });
              }}
              onCommit={(words) => {
                goOn.current = true;
                void commitParagraph({
                  page: index,
                  paragraphIndex: paragraph.index,
                  before: paragraph.text,
                  after: words,
                });
              }}
            />
          );
        }
        const carriedAs = liftedAs.get(paragraph.index);
        const off = carriedAs?.lift;
        if (off?.gone) return null;
        const [dx, dy] = off?.by ?? NOWHERE;
        return (
          <Fragment key={key}>
            <BlockBox
              number={paragraph.index}
              text={paragraph.text}
              x={paragraph.x * scale}
              y={paragraph.y * scale}
              width={paragraph.width * scale}
              height={paragraph.height * scale}
              dx={dx * scale}
              dy={dy * scale}
              chosen={paragraph === chosenBlock}
              held={off?.held ?? null}
              returning={carriedAs?.returning === true}
              movable={canMove(paragraph)}
              waiting={editing !== null}
            />
            {paragraph === chosenBlock && (
              <ChosenTools
                block={paragraph}
                lift={off ?? null}
                scale={scale}
                sheet={sheet}
                size={sizing?.block === paragraph ? sizing.size : paragraph.fontSize}
                away={held === 'hand' && byItself}
                onMovePress={(event) => {
                  setByItself(false);
                  follow(event, paragraph, false);
                }}
                onMoveClick={(event) => event.detail > 0 && carryByPointer(event, paragraph)}
                onMoveKey={(event) => onMoveKey(event, paragraph)}
                onMoveBlur={() => {
                  if (off?.held === 'keys' && chosenLift) void letGo(chosenLift.id);
                }}
                onResize={(way) => void resize(paragraph, way)}
                onDelete={() => void remove(paragraph)}
              />
            )}
          </Fragment>
        );
      })}
      {/* After the paragraphs, so a field sits above a label's box that reaches it. */}
      {!placing &&
        fieldRects.map(({ name, rect: [x0, top, x1, bottom] }, n) => (
          <button
            key={`field-${n}`}
            type="button"
            className="edit-field"
            data-field={name}
            aria-label={t('edit.formField')}
            title={t('edit.formField')}
            disabled={editing !== null || busy}
            style={{
              insetInlineStart: Math.min(x0, x1) * scale,
              insetBlockStart: Math.min(top, bottom) * scale,
              inlineSize: Math.abs(x1 - x0) * scale,
              blockSize: Math.abs(bottom - top) * scale,
            }}
            onClick={() => dispatch({ type: 'TOAST', key: 'edit.formFieldHint' })}
          />
        ))}
      <p className="sr-only" role="status">
        {said}
      </p>
    </div>
  );
}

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
const BlockBox = memo(function BlockBox({ number, text, x, y, width, height, dx, dy, chosen, held, returning, movable, waiting }: BlockBoxProps) {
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
      aria-label={t('edit.openParagraph', { index: number + 1, text })}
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

interface ChosenToolsProps
  extends Pick<Parameters<typeof BlockTools>[0], 'away' | 'onMovePress' | 'onMoveClick' | 'onMoveKey' | 'onMoveBlur' | 'onResize' | 'onDelete'> {
  block: ParagraphData;
  lift: Lift | null;
  scale: number;
  sheet: Extent;
  size: number;
}

/** The tools of `block`, told in px and in what it can do where it is. */
function ChosenTools({ block, lift, scale, sheet, size, ...on }: ChosenToolsProps) {
  const now = lift ? placeNow(lift) : block;
  const larger = nextSize(size, 1);
  const [cx, cy] = lift?.held ? carried(lift) : NOWHERE;
  const box = useMemo(
    () => ({ x: now.x * scale, y: now.y * scale, width: now.width * scale, height: now.height * scale }),
    [now.x, now.y, now.width, now.height, scale],
  );
  return (
    <BlockTools
      box={box}
      direction={block.direction}
      size={size}
      movable={canMove(block)}
      smaller={nextSize(size, -1) !== null}
      larger={larger !== null && growsOnPage(now, block.direction, larger / block.fontSize, sheet)}
      hold={lift?.held ?? null}
      carried={[cx * scale, cy * scale]}
      {...on}
    />
  );
}
