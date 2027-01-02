import { Fragment, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { FocusEvent, KeyboardEvent, MouseEvent, PointerEvent, RefObject, SyntheticEvent } from 'react';
import type { RemoteDocument } from '../core/client';
import { onlyLogged } from '../core/failures';
import type { ParagraphData } from '../core/types';
import { useFormRuntime } from '../forms/FormRuntime';
import { useT } from '../i18n/useT';
import { isCovered } from '../shell/typing';
import { useAppDispatch, useAppState, useServices } from '../state/AppContext';
import { AddTextEditor } from './AddTextEditor';
import { BlockBox } from './BlockBox';
import { keepOnPage, NO_SHIFT, nextSize, shifted } from './blockGeometry';
import type { Extent } from './blockGeometry';
import { pictureOf } from './blockPicture';
import { BlockTools } from './BlockTools';
import { CarriedBlock } from './CarriedBlock';
import type { BlockRef } from './editStack';
import { scrollerOf } from './followPress';
import type { ParagraphBox } from './geometry';
import { carried, carry, made, numberIn, placeNow, refused, setDown, takeAgain, takeAway, takeUp } from './lift';
import type { Hold } from './lift';
import { ParagraphEditor } from './ParagraphEditor';
import { canMove, whereIs } from './textBlocks';
import type { NewText, WithWords } from './textBlocks';
import { linesIn } from './typeset';
import type { SetLine } from './typeset';
import { useHand } from './useHand';
import type { Carriable } from './useHand';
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

/** What the editor needs of the paragraph it opens on besides its box, found out before it opens. */
interface Opened {
  number: number;
  lines: readonly SetLine[];
  clicked: { x: number; y: number } | null;
}

/** In the hand's place for words that cannot be moved. */
const STAYS: Carriable = {
  held: () => null,
  take: () => undefined,
  carry: () => NO_SHIFT,
  sofar: () => NO_SHIFT,
  from: () => ({ x: 0, y: 0, width: 0, height: 0 }),
  keep: () => undefined,
  back: () => undefined,
};

/**
 * Edit mode over one page: a hit target per paragraph, the in-place editor
 * for the one being edited, and the box for new text.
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
  const { placing, addSize, busy } = edit;
  const revision = edit.pageRevisions[index] ?? 0;
  const here = (block: BlockRef | null) => (block?.page === index ? block.paragraphIndex : null);
  const adding = edit.adding?.page === index ? edit.adding : null;
  const read = useParagraphs(document, index, revision);
  const shown = useShownBlocks(read, { revision, drawn, chosen: here(edit.chosen), editing: here(edit.editing), adding });
  const [lifted, lifts] = useLifts(shown, drawn);
  const text = useTextActions(index);
  const hand = useHand(layer, scale);
  const [said, setSaid] = useState('');
  /** Larger or smaller, asked for and not drawn yet: the size the tools say meanwhile. */
  const [sizing, setSizing] = useState<{ block: ParagraphData; size: number } | null>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  /** The tools that come next take the place of others that are there. */
  const [swaps, setSwaps] = useState(false);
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
  /** The page's blocks as they are by now, for a press that is followed from an earlier drawing of the screen. */
  const newest = useRef(shown);
  useLayoutEffect(() => {
    newest.current = shown;
  }, [shown]);
  const editing = shown?.editing ?? null;
  // Typed and applied, new text stays where it was typed until the page is drawn with it.
  const typing = adding ?? shown?.adding ?? null;
  /** Each lifted block by its number in the list on screen. */
  const liftedAs = new Map<number, Lifted>();
  for (const one of lifted) {
    const number = shown && numberIn(one.lift, shown.list, shown.at);
    if (number !== null && number !== undefined) liftedAs.set(number, one);
  }
  const chosen = shown?.chosen ?? null;
  const chosenBlock = editing === null ? list.find((one) => one.index === chosen && !liftedAs.get(chosen)?.lift.gone) : undefined;
  const held = (chosenBlock && liftedAs.get(chosenBlock.index)?.lift.held) ?? null;

  /** A press brings the focus with it: that is not someone reaching a block with the keyboard. */
  const pressing = useRef(false);
  /** The block changed under the hand that did it: the keyboard goes on from its tools. */
  const goOn = useRef(false);
  /** The block itself is in the hand, and not its Move. */
  const [byItself, setByItself] = useState(false);

  /* ------------------------------------------------- choosing and opening */

  /**
   * Opens `block`, chooses it, or lets go of the chosen one. In turn with the
   * changes still being made: they give blocks other numbers, and choose the
   * one they were made to when they are done.
   */
  const aim = (what: 'open' | 'choose', block: ParagraphData | null, clicked: Opened['clicked'] = null) => {
    const off = block && liftedAs.get(block.index);
    const meant = block && { text: block.text, box: off ? placeNow(off.lift) : block };
    setSwaps(what === 'open' && block === chosenBlock);
    void changeInTurn(async (doc) => {
      const now = pageRevision(index) === shown?.at ? list : await doc.paragraphs(index);
      const number = now === list ? block?.index : meant && whereIs(meant, now);
      const target = now.find((one) => one.index === number);
      if (what === 'choose') {
        dispatch({ type: 'EDIT_CHOOSE', block: target ? { page: index, paragraphIndex: target.index } : null });
        return;
      }
      if (!target) return;
      const lines = target.lineCount > 1 ? await doc.text_lines(index).catch(onlyLogged('measuring the lines of a text')) : [];
      setOpened({ number: target.index, lines: linesIn(target, lines ?? []), clicked });
      dispatch({ type: 'EDIT_OPEN', page: index, paragraphIndex: target.index });
    });
  };

  /* --------------------------------------------------------------- moving */

  const lift = (block: ParagraphData, hold: Hold): number => {
    const already = liftedAs.get(block.index);
    if (already && lifts.get(already.id)) {
      lifts.change(already.id, (one) => takeAgain(one, hold));
      return already.id;
    }
    // A press becomes a drag a moment later, and the page may have caught up in between with where the words were put
    // before: they are taken up from where it has them by now. From where they were when it was pressed they could be
    // carried off the page, by as much as that move had been (row D8, 2026-12-31).
    const now = newest.current ?? { list, at: -1 };
    const meant = { text: block.text, box: already ? placeNow(already.lift) : block };
    const number = now.list === list ? block.index : whereIs(meant, now.list);
    const found = now.list.find((one) => one.index === number) ?? block;
    const others = now.list.filter((one) => one !== found);
    const picture = canvas.current && pictureOf(canvas.current, found, others, sheet, scale);
    return lifts.add(takeUp(found, now.at, hold), picture);
  };

  /** Let go: what this hold did is one change to the file, and one step for Undo. */
  const letGo = async (id: number) => {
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

  const sayPlace = ({ x, y }: ParagraphBox) => {
    const mm = (points: number) => Math.round((points * 25.4) / 72);
    setSaid(t('edit.placeNow', { x: mm(x), y: mm(y) }));
  };

  /** `block` as something a hand carries: off its page from the moment it is taken up. */
  const inHand = (block: ParagraphData): Carriable => {
    let id = liftedAs.get(block.index)?.id ?? null;
    const now = () => (id === null ? null : lifts.get(id));
    return {
      held: () => now()?.held ?? null,
      take(hold) {
        if (id !== null && now()?.held) lifts.change(id, (one) => ({ ...one, held: hold }));
        else id = lift(block, hold);
      },
      carry(by) {
        const one = now();
        if (id === null || !one) return NO_SHIFT;
        const kept = keepOnPage(by, shifted(one.block, one.from), sheet, one.block.reach);
        lifts.change(id, (was) => carry(was, kept));
        return kept;
      },
      sofar() {
        const one = now();
        return one ? carried(one) : NO_SHIFT;
      },
      from() {
        const one = now();
        return one ? shifted(one.block, one.from) : block;
      },
      keep: () => void (id !== null && letGo(id)),
      back() {
        if (id !== null) lifts.goBack(id, (was) => ({ ...was, held: null, by: was.from }));
        setSaid('');
      },
      onStep() {
        const one = now();
        if (one) sayPlace(placeNow(one));
      },
    };
  };

  /** Nothing holds it any more: for a change that is not a move. */
  const outOfHand = (block: ParagraphData) => {
    hand.stop();
    return liftedAs.get(block.index)?.id ?? null;
  };

  /* ------------------------------------------- its size, and taking it away */

  const resize = async (block: ParagraphData, way: 1 | -1) => {
    const size = nextSize(sizing?.block === block ? sizing.size : block.fontSize, way);
    if (size === null) return;
    setSizing({ block, size });
    goOn.current = true;
    const id = outOfHand(block);
    const as = takeUp(block, shown?.at ?? -1, 'hand');
    const has = await text.resize(() => (id === null ? as : (lifts.get(id) ?? as)), way);
    if (has === null) setSizing(null);
  };

  const remove = async (block: ParagraphData) => {
    outOfHand(block);
    const id = lift(block, 'hand');
    lifts.change(id, takeAway);
    // The words are gone from under the keyboard: it goes to the page, where Undo and the arrows still work.
    if (layer.current) scrollerOf(layer.current)?.focus({ preventScroll: true });
    const has = await text.remove(() => lifts.get(id));
    if (has === null) lifts.goBack(id, refused);
    else lifts.change(id, (was) => made(was, has));
  };

  /* ------------------------------------------------------- its words */

  const apply = (block: ParagraphData, words: string, also: WithWords): Promise<boolean> => {
    goOn.current = !also.leave;
    setSwaps(true);
    return commitParagraph({ page: index, paragraphIndex: block.index, before: block.text, after: words }, also);
  };
  const applyNew = (words: NewText): Promise<boolean> => {
    goOn.current = true;
    setSwaps(true);
    return addText(index, words);
  };

  /* ---------------------------------------------------- the keyboard */

  // The keyboard goes on from where the hand left off: from the tools of what
  // was just added, moved or changed, unless the person has gone elsewhere.
  const isElsewhere = placing || edit.adding !== null || edit.editing !== null;
  useEffect(() => {
    if (isElsewhere) goOn.current = false;
  }, [isElsewhere]);
  useEffect(() => {
    // While new words are on their way into the file they are in their box still, and what was deleted
    // before them may only now be gone from it: the keyboard's turn comes when the box has closed.
    const move = isElsewhere ? null : layer.current?.querySelector<HTMLElement>(':scope > .block-tools .block-tools-move');
    if (!goOn.current || !move) return;
    goOn.current = false;
    const active = window.document.activeElement;
    const nowhere = !active || active === window.document.body || active.matches('.viewer, .edit-box');
    if (nowhere) move.focus({ preventScroll: true });
  }, [shown, lifted, isElsewhere]);

  // With nothing in particular focused (a page dragged on in Safari, which
  // gives a pressed button no focus), the keys are still about the chosen
  // text. A click anywhere else on the pages lets go of it.
  const keysFromNowhere = useEffectEvent((event: globalThis.KeyboardEvent) => {
    const view = layer.current && scrollerOf(layer.current);
    if (event.defaultPrevented || !chosenBlock || held || isCovered() || (event.target !== window.document.body && event.target !== view)) return;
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
    const isElsewhere = ({ target }: Event) => target instanceof Element && !target.closest('.edit-box, .edit-field, .block-tools, .paragraph-editor');
    // The click that ended the typing of new text can arrive when that text is
    // already the chosen one: only a press made since then lets go of it. And
    // only one that began elsewhere: slid off a button of the tools, a press
    // was thought better of.
    let pressed = false;
    const onPress = (event: Event) => {
      pressed = isElsewhere(event);
    };
    const onViewClick = (event: Event) => {
      if (pressed && isElsewhere(event)) letGoOfChosen();
      pressed = false;
    };
    const onKey = (event: globalThis.KeyboardEvent) => keysFromNowhere(event);
    view.addEventListener('pointerdown', onPress, true);
    view.addEventListener('click', onViewClick);
    window.addEventListener('keydown', onKey);
    return () => {
      view.removeEventListener('pointerdown', onPress, true);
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
    const movable = canMove(block);
    if (movable) setByItself(true);
    // Words that cannot be moved stay where they are, and are chosen all the same: their tools say why.
    hand.press(event, movable ? inHand(block) : STAYS, {
      // Under a finger, text that is not the chosen one scrolls the page until it is held.
      holdFirst: event.pointerType === 'touch' && block.index !== chosen,
      onStart: () => aim('choose', block),
    });
  };
  const onMouseDown = () => {
    // The focus follows at once, before anything else can happen.
    pressing.current = true;
    setTimeout(() => {
      pressing.current = false;
    });
  };
  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    const block = blockAt(event);
    if (block) aim('open', block, event.detail > 0 ? { x: event.clientX, y: event.clientY } : null);
  };
  const onFocus = (event: FocusEvent<HTMLDivElement>) => {
    const block = blockAt(event);
    if (!block || pressing.current || block.index === chosen) return;
    goOn.current = false;
    aim('choose', block);
  };
  /** Keys on the chosen block and on its tools; the arrows are Move's, and are used by then. */
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as Element;
    if (event.defaultPrevented || !chosenBlock || isCovered() || !target.closest('.edit-box, .block-tools')) return;
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      void remove(chosenBlock);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      const box = layer.current?.querySelector<HTMLElement>(`.edit-box[data-block="${chosenBlock.index}"]`);
      aim('choose', null);
      // Its tools are about to go: the keyboard stays on the text itself, without choosing it again.
      pressing.current = true;
      box?.focus({ preventScroll: true });
      pressing.current = false;
    }
  };

  /** Turns a click inside the overlay into page points. */
  const pointAt = (event: MouseEvent<HTMLDivElement>) => {
    const box = layer.current?.getBoundingClientRect();
    if (!box) return null;
    return { x: (event.clientX - box.left) / scale, y: (event.clientY - box.top) / scale };
  };

  const seen = new Map<string, number>();
  return (
    <div
      className="edit-layer"
      ref={layer}
      onPointerDown={onPointerDown}
      onMouseDown={onMouseDown}
      onClick={onClick}
      onFocus={onFocus}
      onKeyDown={onKeyDown}
    >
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
            dispatch({ type: 'EDIT_ADD_AT', page: index, x: sheet.width / 2, y: sheet.height / 2 });
          }}
        />
      )}
      {typing && (
        <AddTextEditor
          key={`${typing.x} ${typing.y}`}
          at={typing}
          others={list}
          size={addSize}
          sheet={sheet}
          scale={scale}
          layer={layer}
          settled={adding === null}
          onCommit={applyNew}
          onCancel={() => dispatch({ type: 'EDIT_CANCEL' })}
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
          const known = opened?.number === editing ? opened : null;
          return (
            <ParagraphEditor
              key={key}
              document={document}
              page={index}
              paragraph={paragraph}
              others={list}
              lines={known?.lines ?? []}
              clicked={known?.clicked ?? null}
              sheet={sheet}
              scale={scale}
              layer={layer}
              canvas={canvas}
              settled={edit.editing === null}
              arrives={!swaps}
              onCommit={(words, also) => apply(paragraph, words, also)}
              onCancel={() => {
                goOn.current = true;
                setSwaps(true);
                dispatch({ type: 'EDIT_CANCEL' });
              }}
              onDelete={() => {
                dispatch({ type: 'EDIT_CANCEL' });
                void remove(paragraph);
              }}
              onPlace={sayPlace}
            />
          );
        }
        const carriedAs = liftedAs.get(paragraph.index);
        const off = carriedAs?.lift;
        if (off?.gone) return null;
        // From where this list has it: the page may have caught up with an earlier move while it is in the hand again.
        const at = off ? placeNow(off) : paragraph;
        const [dx, dy] = [at.x - paragraph.x, at.y - paragraph.y];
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
              <BlockTools
                block={paragraph}
                list={list}
                lift={off ?? null}
                scale={scale}
                sheet={sheet}
                size={sizing?.block === paragraph ? sizing.size : paragraph.fontSize}
                away={held === 'hand' && byItself}
                arrives={!swaps}
                onMovePress={(event) => {
                  setByItself(false);
                  hand.press(event, inHand(paragraph));
                }}
                onMoveClick={(event) => hand.follow(event, inHand(paragraph))}
                onMoveKey={(event) => hand.key(event, inHand(paragraph))}
                // Gone on with something else: it stays where the arrows took it.
                onMoveBlur={() => {
                  if (off?.held === 'keys' && carriedAs) void letGo(carriedAs.id);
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
