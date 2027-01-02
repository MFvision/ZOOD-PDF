import { useEffect, useEffectEvent, useImperativeHandle, useLayoutEffect, useRef } from 'react';
import type { ChangeEvent, CSSProperties, ReactNode, Ref } from 'react';
import type { TextAlignment, TextDirection } from '../core/types';
import type { Shift } from './blockGeometry';
import type { ParagraphBox } from './geometry';
import { swapped } from './numbers';
import type { KeptNumbers, Swap } from './numbers';
import type { Typeset } from './typeset';

/** From the words to the line round them, in px: as far as the line round a chosen text is. */
const PAD = 4;
/** So that a rounding, or the caret at the end of a line, never sends its last word to the next. */
const SPARE = 2;

/** How much wider than its words the box is, in px. */
export const ROUND_WORDS = 2 * PAD + SPARE;

/** What the box a person types in can be asked. */
export interface Typed {
  /** The words' own box as they are typed so far, in px on the page's layer, before any move. */
  box: () => ParagraphBox | null;
  /** The keyboard to the words: the caret by the letter at a place on the screen, or at their end. */
  focus: (at?: { x: number; y: number } | null) => void;
}

interface TypingBoxProps {
  ref: Ref<Typed>;
  className: string;
  text: string;
  onText: (text: string) => void;
  /** The numbers of the text, to be seen as they are whatever is typed beside them; `null` until they are known. */
  numbers?: KeptNumbers | null;
  label: string;
  describedBy?: string;
  placeholder?: string;
  direction: TextDirection;
  /**
   * The way its words run, where that is not the box's: an English sentence in
   * the place of an Arabic one starts at the right edge still, and its full
   * stop is seen after its last word.
   */
  runs?: TextDirection;
  alignment?: TextAlignment;
  /** Where its lines start and its top, in px on the layer: the start is the right edge of Arabic. */
  start: number;
  top: number;
  /** The width of the layer, in px. */
  across: number;
  /**
   * The narrowest and the widest its lines may be, in px: between them it is
   * as wide as its words. A word longer than a line is not broken, and the box
   * is as wide as that.
   */
  least: number;
  most: number;
  /** What the words are set in, as CSS has it. */
  face: Pick<CSSProperties, 'fontFamily' | 'fontWeight' | 'fontStyle' | 'fontKerning' | 'fontVariantLigatures' | 'textAlign'>;
  set: Typeset;
  /** Carried so far, in px. */
  by?: Shift;
  /** On its way to the page: the words stay where they are, and nothing more is typed. */
  still: boolean;
  children?: ReactNode;
}

/**
 * The box a person types in, over the page: the words lie where the page has
 * them or will have them, in the same size, and the box grows with them. It
 * is as wide as its longest line up to `most`, and then goes on to the next
 * line, as the core will: at a space.
 *
 * A plain `<textarea>` cannot be as wide as its words, so the same words are
 * set once more under it, unseen, and they give the box its size.
 */
export function TypingBox(props: TypingBoxProps) {
  const { ref, text, onText, numbers, placeholder, direction, alignment = 'start', start, top, across, least, most, set, by = [0, 0], still } = props;
  const frame = useRef<HTMLDivElement | null>(null);
  const line = useRef<HTMLDivElement | null>(null);
  const mirror = useRef<HTMLDivElement | null>(null);
  const area = useRef<HTMLTextAreaElement | null>(null);
  // Beyond the end of a line; on both sides of a centred one, so that it stays centred.
  const before = alignment === 'end' ? SPARE : alignment === 'center' ? SPARE / 2 : 0;

  const turned = props.runs !== undefined && props.runs !== direction;
  // What lies at the start of its lines and at their end, for words that run their own way.
  const ends = (first: number, last: number) => (turned ? `${last}px ${first}px` : `${first}px ${last}px`);
  const turn: CSSProperties | undefined = turned
    ? { textAlign: alignment === 'start' ? 'end' : alignment === 'end' ? 'start' : alignment, textAlignLast: alignment === 'justify' ? 'end' : undefined }
    : undefined;

  useImperativeHandle(ref, () => ({
    box() {
      if (!frame.current) return null;
      // Where it is put is known; how large it is, only the browser says. In
      // parts of a px: whole ones made a step of the width a third too short.
      const size = frame.current.getBoundingClientRect();
      const width = size.width - ROUND_WORDS;
      return { x: direction === 'rtl' ? start - width : start, y: top, width, height: size.height - 2 * PAD };
    },
    focus(at) {
      const [words, typing] = [mirror.current, area.current];
      if (!words || !typing) return;
      typing.focus({ preventScroll: at !== null && at !== undefined });
      const caret = (at && letterAt(words, typing, at.x, at.y)) ?? typing.value.length;
      typing.setSelectionRange(caret, caret);
    },
  }), [direction, start, top]);

  useLayoutEffect(() => {
    const [box, sample, words, typing] = [frame.current, line.current, mirror.current, area.current];
    if (!box || !sample?.firstElementChild || !words || !typing) return;
    // Where in a line its letters stand is asked, not worked out: browsers
    // round it, each its own way, and the words jumped by a px or two as they
    // were put on the page.
    const stands = sample.firstElementChild.getBoundingClientRect().bottom - sample.getBoundingClientRect().top;
    box.style.setProperty('--rise', `${set.baseline - stands}px`);
    // Lines that go on to the next do so at the same width in both: what is
    // spare at their end would keep a word there that the page has no room for.
    const full = words.getBoundingClientRect().width > most - 0.1;
    typing.style.paddingInline = full ? ends(PAD + before, PAD + SPARE - before) : '';
    // Should the two ever break their lines differently, no line of what is typed is cut off.
    words.style.minBlockSize = '';
    const has = typing.clientHeight - set.lineHeight;
    typing.style.blockSize = '0';
    const over = typing.scrollHeight - has;
    typing.style.blockSize = '';
    if (over > 1) words.style.minBlockSize = `${words.offsetHeight + over}px`;
  });

  /* ------------------------------------------- numbers that stay as seen */

  /** What it puts right itself is no news. */
  const putting = useRef(false);
  const put = (swaps: readonly Swap[]) => {
    const typing = area.current;
    if (!typing || swaps.length === 0) return;
    const { selectionStart, selectionEnd, selectionDirection } = typing;
    const right = swapped(typing.value, swaps);
    putting.current = true;
    for (const swap of swaps) {
      typing.setSelectionRange(swap.from, swap.to);
      // As if it was typed, so that undo takes it back together with what was; that needs the keyboard here.
      const typedIn = window.document.activeElement === typing && window.document.execCommand('insertText', false, swap.text);
      if (!typedIn) typing.setRangeText(swap.text);
    }
    putting.current = false;
    typing.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
    onText(right);
  };
  const putRight = () => {
    if (numbers && area.current) put(numbers.changed(area.current.value));
  };
  // Typed before they were known. Not in the effect itself: what is typed there React takes back.
  const onKnown = useEffectEvent(putRight);
  useEffect(() => queueMicrotask(() => onKnown()), [numbers]);

  const onChange = ({ target, nativeEvent }: ChangeEvent<HTMLTextAreaElement>) => {
    // Always said: React puts back what it was not told of.
    onText(target.value);
    const { inputType, isComposing } = nativeEvent as InputEvent;
    const step = inputType === 'historyUndo' ? 'undo' : inputType === 'historyRedo' ? 'redo' : null;
    if (putting.current || !numbers || isComposing) return;
    if (step === null) putRight();
    else if (!numbers.wentBack(target.value)) {
      // The rest of the step, once this is over: a browser begins none within another.
      queueMicrotask(() => window.document.execCommand(step) || putRight());
    }
  };

  // From the side its own lines start at: the inset of a right-to-left box is from the right of the layer.
  const edge = (direction === 'rtl' ? across - start : start) - PAD - before;
  return (
    <div
      ref={frame}
      className="typing-box"
      dir={direction}
      // For both: a face can draw the same letters another way in Arabic text.
      lang={(props.runs ?? direction) === 'rtl' ? 'ar' : undefined}
      data-still={still || undefined}
      style={
        {
          insetInlineStart: edge,
          insetBlockStart: top - PAD,
          fontSize: set.fontSize,
          lineHeight: `${set.lineHeight}px`,
          textAlign: alignment,
          ...props.face,
          transform: by[0] !== 0 || by[1] !== 0 ? `translate3d(${by[0]}px, ${by[1]}px, 0)` : undefined,
          '--least': `${least}px`,
          '--most': `${most + SPARE}px`,
          '--line': `${set.lineHeight}px`,
          '--bleed': `${Math.ceil(set.bleed) + 1}px`,
        } as CSSProperties
      }
    >
      <div ref={line} className="typing-line" aria-hidden="true">
        <span />
      </div>
      {/* The space without width gives an empty last line its height. */}
      <div ref={mirror} className="typing-words" dir={props.runs} aria-hidden="true" style={{ marginInline: ends(before, SPARE - before), ...turn }}>
        {`${text === '' ? (placeholder ?? '') : text}\u200b`}
      </div>
      <textarea
        ref={area}
        className={`typing-area ${props.className}`}
        dir={props.runs ?? direction}
        style={turn}
        aria-label={props.label}
        aria-describedby={props.describedBy}
        placeholder={placeholder}
        value={text}
        readOnly={still}
        rows={1}
        spellCheck={false}
        onChange={onChange}
        onCompositionEnd={putRight}
      />
      {props.children}
    </div>
  );
}

/**
 * The letter of `words` at a point of the screen, as an offset into them;
 * `null` when the point is not on them. The typing area lies over the same
 * words set once more, and a browser tells only of what is on top: for a
 * moment, between two drawings of the screen, that is the copy.
 */
function letterAt(words: HTMLElement, area: HTMLTextAreaElement, x: number, y: number): number | null {
  words.dataset.asked = '';
  area.style.pointerEvents = 'none';
  try {
    const place = document.caretPositionFromPoint?.(x, y);
    const range = place ? null : document.caretRangeFromPoint?.(x, y);
    const [node, offset] = place ? [place.offsetNode, place.offset] : [range?.startContainer, range?.startOffset];
    return node && offset !== undefined && words.contains(node) ? Math.min(offset, area.value.length) : null;
  } finally {
    delete words.dataset.asked;
    area.style.pointerEvents = '';
  }
}
