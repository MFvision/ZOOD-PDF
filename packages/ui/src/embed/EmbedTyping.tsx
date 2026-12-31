import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, RefObject } from 'react';
import { DeleteButton } from '../edit/BlockTools';
import { wayBeside } from '../edit/blockGeometry';
import { isOutside } from '../edit/followPress';
import type { ParagraphBox } from '../edit/geometry';
import { ToolCard } from '../edit/ToolCard';
import { TypingBox } from '../edit/TypingBox';
import type { Typed } from '../edit/TypingBox';
import { directionOf, fromFirstWords, useFace } from '../edit/typeset';
import { useNow } from '../edit/useHand';
import { WidthHandle } from '../edit/WidthHandle';
import { useI18n } from '../i18n/useT';
import { shortcutLetter } from '../shell/shortcutEcho';
import { needsShaping, settingOf } from './textBox';
import { addTextBox, changeTextBox, deleteTextBox, markOf, nextLook, putTextToolDown, sideOf, textBox, textsBeside, textsOn, textToolOn } from './textBoxes';
import type { Sheet, TextObject } from './textBoxes';
import { cssFor, widthsOf } from './textFace';
import { hideWords, onBarePage } from './textView';
import { newWords, wordsAgain } from './typedBox';
import type { Asked } from './typedBox';

/** What is typed on: an empty place, or a text that is there. */
export interface TypedOn {
  /** Another for each time a box is opened. */
  key: number;
  /** The viewer's name for the file it is on: no other gets the words. */
  document: string;
  page: number;
  /** The text whose words are typed again; `null` for a new one. */
  object: TextObject | null;
  /** Where a new one was asked for, in points of the page as it is seen; and how wide, when that was dragged. */
  at: Asked;
  width: number | null;
  /** Where the text was clicked, in px of the window: the caret goes there. */
  clicked: { x: number; y: number } | null;
}

interface EmbedTypingProps {
  registry: PluginRegistry;
  sheet: Sheet;
  on: TypedOn;
  layer: RefObject<HTMLElement | null>;
  /** Over. `left`: the person has pressed somewhere else, and the keyboard is theirs to put; `on` is that press when it was on an empty place. */
  onDone: (how: 'stays' | 'left', on?: PointerEvent) => void;
}

/** The keys that with Ctrl or Cmd are about the words in the box: every other letter is a command for the app, given with these words on the page. */
const OF_THE_WORDS = 'abciuvxyz';

/**
 * The box a person types in on a page of the reading view, open within the
 * click that asked for it, so that no letter is lost. The words are typed
 * where they will stand, in the face, the size and the lines the file will
 * have them in.
 *
 * Enter keeps them, and so does a press anywhere else; Shift+Enter starts
 * another line. Escape keeps them too, and puts the tool away; Cancel drops
 * them.
 */
export function EmbedTyping({ registry, sheet, on, layer, onDone }: EmbedTypingProps) {
  const { t, dir } = useI18n();
  const { object } = on;
  const { scale } = sheet;
  const mark = object && markOf(object, sheet);
  const [look] = useState(() => object ?? nextLook(registry));
  const [text, getText, setText] = useNow(mark?.text ?? '');
  /** How wide the lines run, once the person has said; in points. */
  const [width, getWidth, setWidth] = useNow(on.width);
  const widthBefore = useRef<number | null>(null);
  const root = useRef<HTMLDivElement | null>(null);
  const typed = useRef<Typed | null>(null);
  const over = useRef(false);
  const { fontSize: size, fontFamily: font } = look;

  // Empty, or a number alone, it stands as the text nearest to it does, and on
  // a page with none, on the side the interface is read from. The digits
  // themselves are always read left to right.
  const [beside] = useState(() => wayBeside({ x: (on.at.left + on.at.right) / 2, y: on.at.y }, textsOn(registry, sheet)));
  const waits = mark ? (mark.rtl ? 'rtl' : 'ltr') : (beside ?? dir);
  const directionFor = (words: string) => (words === '' ? waits : (directionOf(words) ?? 'ltr'));
  const standsAs = (words: string) => directionOf(words) ?? waits;
  const sideFor = (words: string) => (standsAs(words) === 'rtl' ? 1 : 0);
  /** Where `words` stand while they are typed, and the box the file gets for them. */
  const standing = (words: string, wide: number | null) => {
    const rtl = directionFor(words) === 'rtl';
    // Nothing typed is as high as what will be.
    const sample = words === '' ? (rtl ? '\u0646' : 'n') : words;
    const as = { text: words, size, setting: settingOf(sample, font), widthOf: widthsOf(sample, font), rtl, width: wide };
    const stands = mark
      ? wordsAgain(as, { ...mark, setting: settingOf(mark.text, mark.font), widthOf: widthsOf(mark.text, mark.font), side: sideOf(mark) }, sheet.size)
      : newWords(as, on.at, sheet.size, sideFor(words));
    return { ...stands, sample, rtl, setting: as.setting };
  };

  const now = standing(text, width);
  const { setting, rtl } = now;
  const direction = rtl ? 'rtl' : 'ltr';
  const side = mark ? sideOf(mark) : sideFor(text);
  const css = cssFor(now.sample, font);
  const face = useFace(css.fontFamily, css.fontWeight === 'bold' ? 700 : 400, css.fontStyle === 'italic');
  const shaped = needsShaping(now.sample);
  const [fontPx, linePx] = [size * scale, setting.leading * size * scale];

  /** The words' own box as typed so far, in points. */
  const box = (): ParagraphBox | null => {
    const at = typed.current?.box();
    return at ? { x: at.x / scale, y: at.y / scale, width: at.width / scale, height: at.height / scale } : null;
  };

  const take = useEffectEvent(() => typed.current?.focus(on.clicked));
  const changed = object?.id ?? null;
  // Cancel over a text typed before would be what a click on that text pressed.
  const others = useMemo(() => textsBeside(registry, sheet, changed), [registry, sheet, changed]);
  useLayoutEffect(() => {
    take();
    if (changed === null) return;
    // The words on the page are gone while they are typed.
    hideWords(changed);
    return () => hideWords(null);
  }, [changed]);

  /* ----------------------------------------------------- keeping it */

  const commit = (how: 'stays' | 'left', on?: PointerEvent) => {
    if (over.current) return;
    over.current = true;
    keep();
    onDone(how, on);
  };
  /** Over, and the page stays as it was. */
  const cancel = () => {
    over.current = true;
    onDone('stays');
  };
  const keep = () => {
    const wide = getWidth();
    const { words, above } = fromFirstWords(getText().trimEnd());
    // Emptied, a text is gone; and nothing typed is nothing on the page.
    if (words.trim() === '') {
      if (object) deleteTextBox(registry, object);
      return;
    }
    if (mark && words === mark.text && wide === on.width) return;
    const [asTyped, own] = [standing(getText(), wide), standing(words, wide)];
    const down = above * own.setting.leading * size;
    if (object && mark && textBox(registry, object.id)) {
      const angle = mark.angle;
      changeTextBox(registry, sheet, object, { contents: words }, { box: angle === 0 ? { ...own.box, y: own.box.y + down } : own.box, angle });
      return;
    }
    // The spaces after a last word, and an empty last line, are not kept; what stays does not move for that.
    const place = { ...own.box, x: own.box.x + asTyped.start - own.start, y: asTyped.box.y + down };
    addTextBox(registry, sheet, words, look, sideFor(words), { box: place, angle: 0 });
  };

  const onPress = useEffectEvent((event: PointerEvent) => {
    if (!isOutside(event, root.current)) return;
    // On an empty place it only ends the typing, and the text stays chosen,
    // with its tools beside it. With nothing typed the box goes there instead.
    const onEmpty = event.button === 0 && getText().trim() !== '' && onBarePage(event.composedPath());
    if (onEmpty) event.stopPropagation();
    commit('left', onEmpty ? event : undefined);
  });
  useEffect(() => {
    const listener = (event: PointerEvent) => onPress(event);
    window.addEventListener('pointerdown', listener, true);
    return () => window.removeEventListener('pointerdown', listener, true);
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const mod = (event.metaKey || event.ctrlKey) && !event.altKey;
    const letter = mod ? shortcutLetter(event) : '';
    const typing = event.target instanceof HTMLTextAreaElement;
    if (event.key === 'Escape') {
      event.preventDefault();
      // Enough typed: the words stay, as they do with a press beside them, and
      // the tool goes with the box (`markKeys.ts`). Only a text that was there
      // already, and is empty now, stays as it was.
      if (object && getText().trim() === '') cancel();
      else commit('stays');
      putTextToolDown(registry);
    } else if (event.key === 'Enter' && (mod || (typing && !event.shiftKey)) && !event.nativeEvent.isComposing) {
      event.preventDefault();
      commit('stays');
    } else if (letter === 'z') {
      // The typing's own Undo, as in the editor of a paragraph (`ParagraphEditor`).
      event.preventDefault();
      window.document.execCommand(event.shiftKey ? 'redo' : 'undo');
    } else if (mod && ((letter.length === 1 && letter >= 'a' && letter <= 'z' && !OF_THE_WORDS.includes(letter)) || event.key === 'Tab')) {
      // Saved, printed, or left for another file, with the words that are being typed.
      commit('stays');
    }
  };

  /** Where its lines stand, as the side they start from has it. */
  const alignment = side === 0.5 ? 'center' : (side === 1) === rtl ? 'start' : 'end';
  return (
    <div
      ref={root}
      className="add-text-editor"
      data-unapplied={text.trim() !== (mark?.text ?? '').trim() || (object !== null && width !== on.width) || undefined}
      data-splits={!shaped || undefined}
      style={{ '--ink': look.fontColor ?? 'black', '--paper': look.color ?? 'transparent' } as CSSProperties}
      onKeyDown={onKeyDown}
    >
      <TypingBox
        ref={typed}
        className="embed-text-input"
        text={text}
        onText={setText}
        label={t(object ? 'edit.changeLabel' : 'edit.addLabel')}
        placeholder={t('edit.addPlaceholder')}
        direction={direction}
        alignment={alignment}
        start={now.start * scale}
        top={now.top * scale}
        across={sheet.size.width * scale}
        least={now.kept ? now.most * scale : 0}
        most={now.most * scale}
        face={{
          ...css,
          // As the page shows them once they are kept (`wordsStyle`).
          fontKerning: shaped ? 'auto' : 'none',
          fontVariantLigatures: shaped ? 'normal' : 'none',
          textAlign: side === 0.5 ? 'center' : side === 1 ? 'right' : 'left',
        }}
        set={{
          fontSize: fontPx,
          lineHeight: linePx,
          baseline: setting.rise * fontPx,
          bleed: face ? Math.max(0, ((face.ascent + face.descent) * fontPx - linePx) / 2) : 0,
        }}
        still={false}
      >
        {alignment !== 'end' && (
          <WidthHandle
            layer={layer}
            scale={scale}
            sheet={sheet.size}
            direction={direction}
            size={size}
            box={box}
            width={now.kept ? now.most : now.box.width}
            most={rtl ? now.start : sheet.size.width - now.start}
            onWidth={setWidth}
            onPull={(state) => {
              if (state === 'pulled') widthBefore.current = getWidth();
              else if (state === 'back') setWidth(widthBefore.current);
            }}
          />
        )}
      </TypingBox>
      <ToolCard
        beside={() => typed.current?.box() ?? null}
        others={others}
        goesOn={textToolOn(registry)}
        direction={standsAs(text)}
        carried={null}
        arrives={object === null}
        note={null}
      >
        <div className="block-tools-row" role="group" aria-label={t(object ? 'edit.changeLabel' : 'edit.addLabel')}>
          {object && (
            <>
              <DeleteButton
                onPress={() => {
                  over.current = true;
                  deleteTextBox(registry, object);
                  onDone('stays');
                }}
              />
              <span className="block-tools-divider" aria-hidden="true" />
            </>
          )}
          <button type="button" className="icon-btn icon-btn-labeled" onClick={cancel}>
            {t('edit.cancel')}
          </button>
          <button type="button" className="icon-btn icon-btn-labeled icon-btn-primary" onClick={() => commit('stays')}>
            {t('edit.apply')}
          </button>
        </div>
      </ToolCard>
    </div>
  );
}
