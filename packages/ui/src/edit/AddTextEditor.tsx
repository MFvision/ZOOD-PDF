import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, RefObject } from 'react';
import { useI18n } from '../i18n/useT';
import { shortcutLetter } from '../shell/shortcutEcho';
import { useAppState } from '../state/AppContext';
import type { NewTextPlace } from '../state/appReducer';
import { lineOnPage, othersOn, topAround, wayBeside } from './blockGeometry';
import type { Extent } from './blockGeometry';
import { editPreviewStack } from './editFont';
import { isOutside, scrollerOf } from './followPress';
import { fontForNewText } from './fontMatch';
import type { ParagraphBox } from './geometry';
import type { NewText } from './textBlocks';
import { ToolCard } from './ToolCard';
import { TypingBox } from './TypingBox';
import type { Typed } from './TypingBox';
import { directionOf, fromFirstWords, longestIn, typeset, useFace } from './typeset';
import { useNow } from './useHand';

/** From one line of new text to the next, in sizes of its letters. */
const LEADING = 1.2;

interface AddTextEditorProps {
  /** Where the page was clicked. */
  at: NewTextPlace;
  /** The text the page has already. */
  others: readonly (ParagraphBox & { text: string })[];
  /** Points, as chosen in the panel. */
  size: number;
  sheet: Extent;
  /** CSS px per PDF point at the current zoom. */
  scale: number;
  layer: RefObject<HTMLElement | null>;
  /** Its words are in the file, and the page is about to be drawn with them. */
  settled: boolean;
  /** False when they could not be put on the page. */
  onCommit: (words: NewText) => Promise<boolean>;
  onCancel: () => void;
}

/**
 * The box for new text, at the point that was clicked: the words are typed
 * where they will stand, in the face and the size they will have. The click
 * is the middle of the line's height and where the line starts: Arabic grows
 * leftwards from it and Latin rightwards, as the core has it.
 *
 * Enter puts the words on the page, and so does a press anywhere outside;
 * Shift+Enter starts another line, and Escape drops them.
 */
export function AddTextEditor({ at, others, size, sheet, scale, layer, settled, onCommit, onCancel }: AddTextEditorProps) {
  const { t, dir } = useI18n();
  const { font } = useAppState().edit;
  const [text, getText, setText] = useNow('');
  const [sent, setSent] = useState(false);
  const still = sent || settled;
  const root = useRef<HTMLDivElement | null>(null);
  const typed = useRef<Typed | null>(null);

  // Empty, or a number alone, it stands as the text nearest to it does, and on
  // a page with none, on the side the interface is read from. The digits
  // themselves are always read left to right.
  const beside = useMemo(() => wayBeside(at, others), [at, others]);
  const way = directionOf(text);
  const waits = beside ?? dir;
  const direction = text === '' ? waits : (way ?? 'ltr');
  const stands = way ?? waits;
  const stack = editPreviewStack(fontForNewText(font, text));
  const face = useFace(stack);
  const { line, word } = face ? longestIn(text, face.widthOf) : { line: 0, word: 0 };
  const { x: end, most, wraps } = lineOnPage(at.x, { line: line * size, word: word * size, size }, stands, sheet);
  // The core has a line of digits start at its left, wherever it is to stand.
  const x = stands === direction ? end : end - Math.min(line * size, most);
  const y = topAround(at.y, size, sheet);
  const around = useMemo(() => othersOn(others, null, scale), [others, scale]);

  const takeKeyboard = useEffectEvent(() => typed.current?.focus());
  useLayoutEffect(() => takeKeyboard(), []);

  const commit = async () => {
    if (still) return;
    const { words, above } = fromFirstWords(getText().trimEnd());
    if (words.trim() === '') return onCancel();
    setSent(true);
    if (layer.current) scrollerOf(layer.current)?.focus({ preventScroll: true });
    // A line that reached the end of its room went on to the next in the box, and does on the page.
    const made = await onCommit({ x, y: y + above * size * LEADING, size, text: words, width: wraps ? most : undefined });
    if (made) return;
    setSent(false);
    typed.current?.focus();
  };

  const onPressOutside = useEffectEvent((event: Event) => {
    if (isOutside(event, root.current)) void commit();
  });
  useEffect(() => {
    const listener = (event: Event) => onPressOutside(event);
    window.addEventListener('pointerdown', listener, true);
    return () => window.removeEventListener('pointerdown', listener, true);
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const mod = (event.metaKey || event.ctrlKey) && !event.altKey;
    const typing = event.target instanceof HTMLTextAreaElement;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    } else if (event.key === 'Enter' && typing && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      void commit();
    } else if (mod && !event.shiftKey && ['s', 'p'].includes(shortcutLetter(event))) {
      // Saved and printed with the words that are being typed: the key goes on to its command, which waits for them.
      void commit();
    }
  };

  return (
    <div ref={root} className="add-text-editor" data-unapplied={(!settled && text.trim() !== '') || undefined} onKeyDown={onKeyDown}>
      <TypingBox
        ref={typed}
        className="add-text-input"
        text={text}
        onText={setText}
        label={t('edit.addLabel')}
        placeholder={t('edit.addPlaceholder')}
        direction={direction}
        start={x * scale}
        top={y * scale}
        across={sheet.width * scale}
        least={0}
        most={most * scale}
        face={{ fontFamily: stack }}
        set={typeset(size, size * LEADING, 1, face, scale)}
        still={still}
      />
      <ToolCard beside={() => typed.current?.box() ?? null} others={around} direction={stands} carried={null} note={null}>
        <div className="block-tools-row" role="group" aria-label={t('edit.addLabel')}>
          <button type="button" className="icon-btn icon-btn-labeled" onClick={() => !still && onCancel()}>
            {t('edit.cancel')}
          </button>
          <button type="button" className="icon-btn icon-btn-labeled icon-btn-primary" onClick={() => void commit()}>
            {t('edit.apply')}
          </button>
        </div>
      </ToolCard>
    </div>
  );
}
