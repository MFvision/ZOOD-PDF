import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, RefObject } from 'react';
import type { RemoteDocument } from '../core/client';
import { onlyLogged } from '../core/failures';
import type { ParagraphData } from '../core/types';
import { useT } from '../i18n/useT';
import { modKeyLabel } from '../shell/menuModel';
import { shortcutLetter } from '../shell/shortcutEcho';
import { useAppState } from '../state/AppContext';
import { keepOnPage, NO_SHIFT, othersOn, shifted } from './blockGeometry';
import type { Extent, Shift } from './blockGeometry';
import { pictureOf } from './blockPicture';
import { DeleteButton } from './BlockTools';
import { editPreviewStack } from './editFont';
import { isOutside, scrollerOf } from './followPress';
import { closestBundled, faceOf } from './fontMatch';
import type { ParagraphBox } from './geometry';
import { carried, carry, putBack, takeAgain, takeUp } from './lift';
import type { Lift } from './lift';
import { canMove, keptTo, widthAgain } from './textBlocks';
import type { TextRoom, WithWords } from './textBlocks';
import { MoveButton, ToolCard, useMoveNote } from './ToolCard';
import { KeptNumbers, swapped } from './numbers';
import type { TextNumbers } from './numbers';
import { ROUND_WORDS, TypingBox } from './TypingBox';
import type { Typed } from './TypingBox';
import { fromFirstWords, leadingOf, matchedTo, typeset, useFace, wayOf } from './typeset';
import type { SetLine } from './typeset';
import { useHand, useNow } from './useHand';
import type { Carriable } from './useHand';
import { WidthHandle } from './WidthHandle';

interface ParagraphEditorProps {
  document: RemoteDocument;
  /** 0-based page index. */
  page: number;
  paragraph: ParagraphData;
  /** The texts of the page, this one among them. */
  others: readonly ParagraphData[];
  /** The lines the page has it in, where they are several. */
  lines: readonly SetLine[];
  /** Where it was clicked, in px of the window: the caret goes there. `null` when the keyboard opened it. */
  clicked: { x: number; y: number } | null;
  sheet: Extent;
  /** CSS px per PDF point at the current zoom. */
  scale: number;
  layer: RefObject<HTMLElement | null>;
  /** The page as it is drawn: the paper and the ink are taken from it. */
  canvas: RefObject<HTMLCanvasElement | null>;
  /** Its change is made, and the page is about to be drawn with it: the words stay where they are until then. */
  settled: boolean;
  /** Its tools come in by themselves; false where they take the place of those of the chosen text. */
  arrives: boolean;
  /** False when the change could not be made. */
  onCommit: (text: string, also: WithWords) => Promise<boolean>;
  onCancel: () => void;
  onDelete: () => void;
  /** Moved by the arrow keys to here, in points. */
  onPlace: (box: ParagraphBox) => void;
}

/**
 * In-place editor over one paragraph.
 *
 * What is typed lies where the words on the page lie: in their direction,
 * alignment and size, on their own baseline, in the paper's colour and the
 * ink's, and in the face the change will be drawn in. It runs as far as the
 * core will let it (`text.room`) and wraps where the core will. `dir` comes
 * from the paragraph rather than the UI language, because a document's
 * direction is a property of the document.
 *
 * Move and Delete text stand beside Cancel and Apply. Dragged by its Move,
 * the text takes what was typed along, and both are one step for Undo; the
 * handle on its end edge says how wide the lines run. A move by the arrow
 * keys and a new width wait here for Apply.
 *
 * Escape cancels, Mod+Enter applies, and so does a press anywhere outside.
 */
export function ParagraphEditor(props: ParagraphEditorProps) {
  const { document, page, paragraph, others, lines, clicked, sheet, scale, layer, canvas, settled, arrives } = props;
  const { onCommit, onCancel, onDelete, onPlace } = props;
  const t = useT();
  const { font } = useAppState().edit;
  const [text, getText, setText] = useNow(paragraph.text);
  /** How wide the lines run, once the person has said; in points. */
  const [width, getWidth, setWidth] = useNow<number | null>(null);
  const [pulling, setPulling] = useState(false);
  const widthBefore = useRef<number | null>(null);
  /** Where the box is, from where the words are on the page. */
  const [lift, getLift, setLift] = useNow<Lift>({ ...takeUp(paragraph, 0, 'hand'), held: null });
  /** Asked for; and whether the person had gone on to something else by then. */
  const [sent, setSent] = useState<'stays' | 'left' | null>(null);
  const still = sent !== null || settled;
  const root = useRef<HTMLDivElement | null>(null);
  const typed = useRef<Typed | null>(null);
  const hand = useHand(layer, scale);
  const movable = canMove(paragraph);
  const { note, id: noteId, setByKeyboard, onRefused } = useMoveNote({ fixed: movable ? null : 'asked', held: lift.held });
  const oneLine = paragraph.lineCount < 2;
  const room = useSaid<TextRoom>(document, page, paragraph.index, 'text.room', 'asking how much room a text has');
  const turning = useSaid<TextNumbers>(document, page, paragraph.index, 'text.numbers', 'asking which numbers of a text turn round');
  const numbers = useMemo(() => turning && new KeptNumbers(turning.numbers, paragraph.text, paragraph.direction), [turning, paragraph]);

  /* ---------------------------------------------------- how it is set */

  // The preview is shaped in the face the commit will use, so what is typed
  // looks like what will be drawn. Automatic: the paragraph's own family when
  // the browser has it (the name is the core's, cut to letters, digits,
  // spaces and hyphens), then the closest face the app carries.
  const auto = font === 'auto';
  const stack = auto
    ? editPreviewStack(closestBundled(faceOf(paragraph), text, paragraph.direction), paragraph.fontFamily)
    : editPreviewStack(font);
  const weight = auto ? paragraph.fontWeight : undefined;
  const italic = auto && paragraph.fontItalic === true;
  const face = useFace(stack, weight, italic);
  const size = paragraph.fontSize;
  const matched = face ? matchedTo(oneLine ? [paragraph] : lines, size, face, auto && paragraph.ownFont === true) : 1;
  // Lines closer than this the core sets further apart.
  const leading = Math.max(leadingOf(paragraph.height, paragraph.lineCount, size), size * (oneLine ? 1.2 : 1.15));
  const set = typeset(size, leading, matched, face, scale);

  // Kept to a width, by the person or by the page; or running on into the free room beside it.
  const kept = width ?? keptTo(paragraph);
  const free = Math.max(paragraph.width, room?.width ?? 0);

  /** The words' box as typed so far and as it was moved `by`, in points. */
  const boxAt = (by: Shift): ParagraphBox | null => {
    const box = typed.current?.box();
    return box ? shifted({ x: box.x / scale, y: box.y / scale, width: box.width / scale, height: box.height / scale }, by) : null;
  };
  const around = useMemo(() => othersOn(others, paragraph, scale), [others, paragraph, scale]);
  const beside = (): ParagraphBox | null => {
    const box = typed.current?.box();
    return box ? shifted(box, [getLift().by[0] * scale, getLift().by[1] * scale]) : null;
  };

  // Typed in the page's own colours: a heading's white letters on its dark
  // band stay so. And the words on the page are gone while they are typed.
  const cover = useRef<HTMLDivElement | null>(null);
  const begin = useEffectEvent(() => {
    const beside = others.filter((one) => one !== paragraph);
    const picture = canvas.current && pictureOf(canvas.current, paragraph, beside, sheet, scale);
    if (picture) {
      root.current?.style.setProperty('--paper', picture.paper);
      root.current?.style.setProperty('--ink', picture.ink);
      cover.current?.replaceChildren(picture.cover);
      // In parts of the page, which is as large as the layer: right at every zoom.
      Object.assign(cover.current?.style ?? {}, {
        insetInlineStart: `${(picture.box.x / sheet.width) * 100}%`,
        insetBlockStart: `${(picture.box.y / sheet.height) * 100}%`,
        inlineSize: `${(picture.box.width / sheet.width) * 100}%`,
        blockSize: `${(picture.box.height / sheet.height) * 100}%`,
      });
    }
    typed.current?.focus(clicked);
  });
  useLayoutEffect(() => begin(), []);

  /* --------------------------------------------------- applying it */

  /** `leave`: the person has gone on to something else, and the text is not left chosen. */
  const commit = async (leave: boolean) => {
    if (still) return;
    setSent(leave ? 'left' : 'stays');
    // Undo and the arrows are about the page from here on.
    if (!leave && layer.current) scrollerOf(layer.current)?.focus({ preventScroll: true });
    // As it is seen in the box; where a word is still being composed there, as it will be.
    const text = swapped(getText(), numbers?.changed(getText()) ?? []);
    const { words, above } = movable ? fromFirstWords(text) : { words: text, above: 0 };
    const [dx, dy] = getLift().by;
    const again = words === paragraph.text ? undefined : widthAgain(paragraph, boxAt([dx, dy]), others, sheet);
    const made = await onCommit(words, { by: [dx, dy + above * leading], width: getWidth() ?? again, leave, asTyped: numbers !== null });
    if (made) return;
    // It has been said why. What was typed is still here, back where the words are.
    setSent(null);
    setLift({ ...getLift(), held: null, by: NO_SHIFT, from: NO_SHIFT });
    typed.current?.focus();
  };

  // `pointerdown` in the capture phase catches the canvas, the panes and the
  // toolbar alike, and the listener is installed after the click that opened
  // the editor has finished, so it cannot close itself.
  const onPressOutside = useEffectEvent((event: globalThis.PointerEvent) => {
    // The text is following the pointer: this press says where it goes (`followPointer`).
    if (!isOutside(event, root.current) || getLift().held === 'pointer') return;
    void commit(true);
  });
  useEffect(() => {
    const listener = (event: globalThis.PointerEvent) => onPressOutside(event);
    window.addEventListener('pointerdown', listener, true);
    return () => window.removeEventListener('pointerdown', listener, true);
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    // Move's own keys have been used by now.
    if (event.defaultPrevented) return;
    const mod = (event.metaKey || event.ctrlKey) && !event.altKey;
    const letter = mod ? shortcutLetter(event) : null;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    } else if (event.key === 'Enter' && mod) {
      event.preventDefault();
      event.stopPropagation();
      void commit(false);
    } else if (letter === 'z') {
      // Inside the editor, Mod+Z means "undo my typing", not "undo the last
      // committed paragraph". Done here, not left to the browser: a Mac webview
      // (and Chrome without its window) undoes typing only through a menu's
      // Undo, and the macOS menu bar's Undo is the document's until a field
      // reports typing to undo. Prevented, the key never reaches the menu.
      event.preventDefault();
      event.stopPropagation();
      window.document.execCommand(event.shiftKey ? 'redo' : 'undo');
    } else if ((letter === 's' || letter === 'p') && !event.shiftKey) {
      // Saved and printed as it reads now. The key goes on to its command, which waits for the change.
      void commit(false);
    }
  };

  /* ------------------------------------------------------ moving it */

  const inHand: Carriable = {
    held: () => getLift().held,
    take(hold) {
      const was = getLift();
      setLift(was.held ? { ...was, held: hold } : takeAgain(was, hold));
    },
    carry(by) {
      const was = getLift();
      const start = boxAt(was.from);
      const kept = start ? keepOnPage(by, start, sheet, paragraph.reach) : NO_SHIFT;
      setLift(carry(was, kept));
      return kept;
    },
    sofar: () => carried(getLift()),
    from: () => boxAt(getLift().from) ?? paragraph,
    keep() {
      const was = getLift();
      const [dx, dy] = carried(was);
      setLift({ ...was, held: null });
      // Let go where it was taken up: it is still open, and nothing was asked for.
      if (dx !== 0 || dy !== 0) void commit(false);
    },
    back: () => setLift(putBack(getLift())),
    onStep() {
      const box = boxAt(getLift().by);
      if (box) onPlace(box);
    },
  };

  const [cx, cy] = carried(lift);
  // Words, a new width or a move not in the file yet: closing the program asks first (`unsavedNow`).
  const unapplied = !settled && (text !== paragraph.text || width !== null || lift.by[0] !== 0 || lift.by[1] !== 0);
  return (
    <div ref={root} className="paragraph-editor" data-unapplied={unapplied || undefined} onKeyDown={onKeyDown}>
      <div ref={cover} className="edit-cover" aria-hidden="true" />
      <TypingBox
        ref={typed}
        className="paragraph-editor-area"
        text={text}
        onText={setText}
        numbers={numbers}
        label={t('edit.editorLabel', { index: paragraph.index + 1 })}
        describedBy="edit-editor-hint"
        direction={paragraph.direction}
        // As the core will set them; until it has said, as they are.
        runs={room && !room.runsAsSet ? wayOf(text, paragraph.direction) : paragraph.direction}
        alignment={paragraph.alignment}
        start={(paragraph.direction === 'rtl' ? paragraph.x + paragraph.width : paragraph.x) * scale}
        top={paragraph.y * scale}
        across={sheet.width * scale}
        least={(kept ?? paragraph.width) * scale}
        most={(kept ?? free) * scale}
        face={{ fontFamily: stack, fontWeight: weight, fontStyle: italic ? 'italic' : undefined }}
        set={set}
        by={[lift.by[0] * scale, lift.by[1] * scale]}
        still={still}
      >
        {!still && (
          <>
            {/* As far as the words may run, where they are not kept to a width. */}
            {(pulling || kept === null) && room && (
              <span className="typing-room" aria-hidden="true" style={{ '--room': `${free * scale + ROUND_WORDS}px` } as CSSProperties} />
            )}
            <WidthHandle
              layer={layer}
              scale={scale}
              sheet={sheet}
              direction={paragraph.direction}
              size={size}
              box={() => boxAt(getLift().by)}
              width={kept ?? paragraph.width}
              most={paragraph.direction === 'rtl' ? paragraph.x + paragraph.width + lift.by[0] : sheet.width - paragraph.x - lift.by[0]}
              onWidth={setWidth}
              onPull={(state) => {
                if (state === 'pulled') widthBefore.current = getWidth();
                else if (state === 'back') setWidth(widthBefore.current);
                setPulling(state === 'pulled');
              }}
            />
          </>
        )}
      </TypingBox>
      <span id="edit-editor-hint" className="sr-only">
        {t('edit.hintKeys', { mod: modKeyLabel() })}
      </span>
      {/* Applied, it stays until the tools of the text it is now take its place. */}
      {sent !== 'left' && (
        <ToolCard
          arrives={arrives}
          beside={beside}
          others={around}
          direction={paragraph.direction}
          carried={lift.held === 'hand' || lift.held === 'pointer' ? [cx * scale, cy * scale] : null}
          note={note}
        >
          <div className="block-tools-row" role="group" aria-label={t('edit.tools')}>
            <MoveButton
              movable={movable}
              held={lift.held !== null}
              noteId={note ? noteId : undefined}
              onPress={(event) => hand.press(event, inHand)}
              onFollow={(event) => hand.follow(event, inHand)}
              onKey={(event) => hand.key(event, inHand)}
              onKeyboard={setByKeyboard}
              onRefused={onRefused}
              // Gone on with something else in the editor: it stays where the arrows took it, until Apply.
              onLeave={() => getLift().held === 'keys' && setLift({ ...getLift(), held: null })}
            />
            <DeleteButton onPress={() => !still && onDelete()} />
            <span className="block-tools-divider" aria-hidden="true" />
            <button type="button" className="icon-btn icon-btn-labeled" onClick={() => !still && onCancel()}>
              {t('edit.cancel')}
            </button>
            <button type="button" className="icon-btn icon-btn-labeled icon-btn-primary" onClick={() => void commit(false)}>
              {t('edit.apply')}
            </button>
          </div>
        </ToolCard>
      )}
    </div>
  );
}

/** What the core says of a paragraph; `null` until it has. */
function useSaid<T extends object>(document: RemoteDocument, page: number, para: number, op: string, asking: string): T | null {
  const [said, setSaid] = useState<T | null>(null);
  useEffect(() => {
    let gone = false;
    void document
      .call<T>(op, { page, para })
      // Not known, the words are given the width they have, where a longer line wraps, and the core looks after the numbers.
      .then(({ result }) => result, onlyLogged(asking))
      .then((result) => {
        if (!gone && result) setSaid(result);
      });
    return () => {
      gone = true;
    };
  }, [document, page, para, op, asking]);
  return said;
}
