import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { AArrowDown, AArrowUp, Ellipsis, Link2, MessageSquare, Palette, Stamp, Unlink } from 'lucide-react';
import { useEffect, useEffectEvent, useImperativeHandle, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, Ref, RefObject } from 'react';
import { flushSync } from 'react-dom';
import { ContextMenu } from '../components/ContextMenu';
import type { ContextMenuItem } from '../components/ContextMenu';
import { Icon } from '../components/Icon';
import { useToolbarKeyboard } from '../components/useToolbarKeyboard';
import { inPx, nextSize, NO_SHIFT, shifted } from '../edit/blockGeometry';
import type { Shift } from '../edit/blockGeometry';
import { DeleteButton, shownSize, SizeButton } from '../edit/BlockTools';
import type { Hold } from '../edit/lift';
import { MoveButton, ToolCard, useMoveNote } from '../edit/ToolCard';
import { useHand, useNow } from '../edit/useHand';
import type { Carriable } from '../edit/useHand';
import { useI18n } from '../i18n/useT';
import { focusPages, runCommand } from './embedControl';
import { around, isOn, scaledFrom, settingOf, wordsIn } from './textBox';
import { changeTextBox, choose, deleteTextBox, isLinked, markOf, sideOf, takeTextBox, textsBeside, textToolOn } from './textBoxes';
import type { Sheet, TextObject } from './textBoxes';
import { isForPages, showHeld, textBoxAt, wordsOn } from './textView';

/** What the press that chose a text is handed to: held down, the same press goes on to drag it. */
export interface Grip {
  press: (event: PointerEvent) => void;
}

/** In the hand: what holds it, and how far it has been carried, in points. */
interface Carried {
  hold: Hold;
  by: Shift;
}

interface ChosenTextProps {
  ref: Ref<Grip>;
  registry: PluginRegistry;
  sheet: Sheet;
  object: TextObject;
  layer: RefObject<HTMLElement | null>;
  /** Its tools come in by themselves; false where they take the place of those beside the box it was typed in. */
  arrives: boolean;
  onOpen: (clicked: { x: number; y: number } | null) => void;
}

/**
 * The chosen text of a page in the reading view: a line round it, its tools
 * beside it, and the hand that carries it, the same as a text in Edit
 * (`EditLayer`, `BlockTools`). Pressed and dragged it moves; clicked, it
 * opens with its words.
 *
 * The words themselves are the viewer's drawing, and stay it while they are
 * carried: this only says how far.
 */
export function ChosenText({ ref, registry, sheet, object, layer, arrives, onOpen }: ChosenTextProps) {
  const { t, dir } = useI18n();
  const { id } = object;
  const { scale } = sheet;
  const mark = markOf(object, sheet);
  const setting = settingOf(mark.text, mark.font);
  const words = wordsIn(mark.box, mark.size, setting, mark.alignment === 'start', mark.rtl);

  /* --------------------------------------------------------------- moving */

  const hand = useHand(layer, scale);
  const drag = useRef<ReturnType<typeof takeTextBox> | null>(null);
  const [carried, getCarried, setCarried] = useNow<Carried | null>(null);
  const [returning, setReturning] = useState(false);
  /** The text itself is in the hand, and not its Move. */
  const [byItself, setByItself] = useState(false);
  const [said, setSaid] = useState('');
  const hold = carried?.hold ?? null;
  const [dx, dy] = carried?.by ?? NO_SHIFT;

  const letGo = (kept: boolean) => {
    const [taken, by] = [drag.current, getCarried()?.by ?? NO_SHIFT];
    drag.current = null;
    if (!taken) return;
    if (kept && (by[0] !== 0 || by[1] !== 0)) {
      // In one drawing of the screen: the words and the line round them land together.
      flushSync(() => {
        taken.keep();
        setCarried(null);
      });
      showHeld(id, 'landing');
      return;
    }
    showHeld(id, 'returning');
    taken.back();
    setReturning(true);
    setCarried(null);
    setSaid('');
  };

  const inHand: Carriable = {
    held: () => getCarried()?.hold ?? null,
    take(by) {
      const now = getCarried();
      // Passed from the pointer to the arrow keys, it goes on from where it is.
      if (drag.current && now) return setCarried({ ...now, hold: by });
      drag.current = takeTextBox(registry, sheet, object);
      showHeld(id, 'held');
      setReturning(false);
      setCarried({ hold: by, by: NO_SHIFT });
    },
    carry(by) {
      const [went, now] = [drag.current?.carry(by) ?? NO_SHIFT, getCarried()];
      // The viewer draws the words where they are now at once; the line round them is not a moment behind.
      if (now) flushSync(() => setCarried({ ...now, by: went }));
      return went;
    },
    sofar: () => getCarried()?.by ?? NO_SHIFT,
    from: () => around(mark.box, mark.angle),
    keep: () => letGo(true),
    back: () => letGo(false),
    onStep() {
      const mm = (points: number) => Math.round((points * 25.4) / 72);
      const at = shifted(words, getCarried()?.by ?? NO_SHIFT);
      setSaid(t('edit.placeNow', { x: mm(at.x), y: mm(at.y) }));
    },
  };

  useImperativeHandle(ref, () => ({
    press(event) {
      setByItself(true);
      // Under a finger, a text that was not the chosen one scrolls the page until it is held.
      hand.press({ button: event.button, nativeEvent: event }, inHand, { holdFirst: event.pointerType === 'touch' });
    },
  }));
  // Gone while it was in the hand (undone, or its file closed): nothing of the move stays behind.
  useEffect(
    () => () => {
      drag.current?.back();
      drag.current = null;
    },
    [],
  );

  /* ------------------------------------------- its size, and taking it away */

  const [smaller, larger] = [nextSize(mark.size, -1), nextSize(mark.size, 1)];
  const [noRoom, setNoRoom] = useState(false);
  const grown = (size: number) => scaledFrom(mark.box, mark.angle, size / mark.size, setting.pad, sideOf(mark));
  // One that reached over the edge of the page as it was may do so still.
  const canGrow = larger !== null && (isOn(sheet.size, grown(larger), mark.angle) || !isOn(sheet.size, mark.box, mark.angle));
  const resize = (size: number | null, possible: boolean) => {
    setNoRoom(!possible && size === larger);
    if (possible && size !== null) changeTextBox(registry, sheet, object, { fontSize: size }, { box: grown(size), angle: mark.angle });
  };

  const remove = () => {
    if (drag.current) letGo(false);
    deleteTextBox(registry, object);
    // The words are gone from under the keyboard: it goes to the pages, where Undo and the arrows still work.
    focusPages();
  };

  /* ---------------------------------------------------- the keyboard */

  // Heard before anyone else does: with the keyboard nowhere, or on the pages, these keys are about the chosen text.
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    const { key } = event;
    if (!['Delete', 'Backspace', 'Escape', 'Enter', 'Tab'].includes(key)) return;
    if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    // In the hand, the hand says what a key does (`followPress`, `useHand`).
    if (hold === 'hand' || hold === 'pointer' || !isForPages(registry, event, layer.current)) return;
    const done = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    if (key === 'Delete' || key === 'Backspace') {
      done();
      remove();
      return;
    }
    if (hold !== null) return;
    const path = event.composedPath();
    const onTools = layer.current !== null && path.includes(layer.current);
    if (key === 'Escape') {
      done();
      choose(registry, null);
      focusPages();
    } else if (key === 'Enter' && !onTools) {
      done();
      onOpen(null);
    } else if (key === 'Tab' && !event.shiftKey && textBoxAt(path) === id) {
      // Reached with the keyboard: its tools come next.
      done();
      layer.current?.querySelector<HTMLElement>('.block-tools-move')?.focus({ preventScroll: true });
    }
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKey(event);
    window.addEventListener('keydown', listener, true);
    return () => window.removeEventListener('keydown', listener, true);
  }, []);

  /** Out of the tools by either end the keyboard goes on from the text, which is far from them among all that is on the pages. */
  const leaveTools = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Tab' || event.defaultPrevented) return;
    const stops = [...(layer.current?.querySelectorAll<HTMLElement>('button') ?? [])];
    const text = event.target === stops.at(event.shiftKey ? 0 : -1) ? wordsOn(id) : null;
    if (!text) return;
    text.focus({ preventScroll: true });
    // Backwards it stops at the text; forwards the browser takes it from there to what comes after.
    if (event.shiftKey) event.preventDefault();
  };

  /* ------------------------------------------------------------ what is shown */

  const toolbarKeys = useToolbarKeyboard(dir);
  const { note, id: noteId, setByKeyboard } = useMoveNote({ fixed: null, held: hold });
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; from: HTMLElement } | null>(null);
  const linked = menu !== null && isLinked(registry, object);
  const more: ContextMenuItem[] = [
    {
      id: 'comment',
      label: t('edit.comment'),
      icon: <Icon of={MessageSquare} size={14} />,
      onSelect: () => runCommand(registry, 'annotation:toggle-comment'),
    },
    {
      id: 'link',
      label: t(linked ? 'edit.linkRemove' : 'edit.linkAdd'),
      icon: <Icon of={linked ? Unlink : Link2} size={14} />,
      onSelect: () => runCommand(registry, 'annotation:toggle-link'),
    },
    {
      id: 'stamp',
      label: t('edit.stampMake'),
      icon: <Icon of={Stamp} size={14} />,
      onSelect: () => runCommand(registry, 'stamp:create-from-selected'),
    },
  ];

  const seen = shifted(mark.angle === 0 ? words : around(mark.box, mark.angle), [dx, dy]);
  const others = useMemo(() => textsBeside(registry, sheet, object.id), [registry, sheet, object]);
  const middle = { x: mark.box.x + mark.box.width / 2 - words.x, y: mark.box.y + mark.box.height / 2 - words.y };
  const placed = [
    dx !== 0 || dy !== 0 ? `translate3d(${dx * scale}px, ${dy * scale}px, 0)` : '',
    mark.angle === 0 ? '' : `rotate(${mark.angle}deg)`,
  ].join(' ');
  return (
    <>
      <button
        type="button"
        className="edit-box"
        data-chosen=""
        data-held={hold ?? undefined}
        data-returning={returning || undefined}
        aria-label={t('edit.changeText', { text: mark.text.replaceAll('\n', ' ') })}
        title={t('edit.changeLabel')}
        style={{
          insetInlineStart: words.x * scale,
          insetBlockStart: words.y * scale,
          inlineSize: words.width * scale,
          blockSize: words.height * scale,
          transform: placed.trim() || undefined,
          transformOrigin: `${middle.x * scale}px ${middle.y * scale}px`,
        }}
        onPointerDown={(event) => {
          setByItself(true);
          hand.press(event, inHand);
        }}
        onClick={(event) => onOpen(event.detail > 0 ? { x: event.clientX, y: event.clientY } : null)}
        onKeyDown={leaveTools}
      />
      <ToolCard
        beside={() => inPx(seen, scale)}
        others={others}
        goesOn={textToolOn(registry)}
        direction={mark.rtl ? 'rtl' : 'ltr'}
        carried={hold === 'hand' || hold === 'pointer' ? [dx * scale, dy * scale] : null}
        away={hold === 'hand' && byItself}
        arrives={arrives}
        note={hold === null && noRoom ? { id: noteId, words: t('edit.noRoomToGrow') } : note}
      >
        <div
          className="block-tools-row"
          role="toolbar"
          aria-label={t('edit.tools')}
          onKeyDown={(event) => {
            toolbarKeys(event);
            leaveTools(event);
          }}
        >
          <MoveButton
            movable
            held={hold !== null}
            noteId={note ? noteId : undefined}
            onPress={(event) => {
              setByItself(false);
              hand.press(event, inHand);
            }}
            onFollow={(event) => hand.follow(event, inHand)}
            onKey={(event) => hand.key(event, inHand)}
            onKeyboard={setByKeyboard}
            // Gone on with something else: it stays where the arrows took it.
            onLeave={() => {
              if (getCarried()?.hold === 'keys') letGo(true);
            }}
          />
          <span className="block-tools-divider" aria-hidden="true" />
          <SizeButton label={t('edit.smaller')} icon={AArrowDown} possible={smaller !== null} onPress={() => resize(smaller, smaller !== null)} />
          <output className="block-tools-size" aria-label={t('edit.sizeNow', { size: shownSize(mark.size) })}>
            {shownSize(mark.size)}
          </output>
          <SizeButton label={t('edit.larger')} icon={AArrowUp} possible={canGrow} onPress={() => resize(larger, canGrow)} />
          <span className="block-tools-divider" aria-hidden="true" />
          <button
            type="button"
            className="icon-btn"
            aria-label={t('edit.fontColour')}
            title={t('edit.fontColour')}
            onClick={() => runCommand(registry, 'annotation:toggle-annotation-style')}
          >
            <Icon of={Palette} />
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label={t('edit.moreTools')}
            title={t('edit.moreTools')}
            aria-haspopup="menu"
            aria-expanded={menu !== null}
            onClick={(event) => {
              const box = event.currentTarget.getBoundingClientRect();
              setMenu({ at: { x: box.left, y: box.bottom + 4 }, from: event.currentTarget });
            }}
          >
            <Icon of={Ellipsis} />
          </button>
          <span className="block-tools-divider" aria-hidden="true" />
          <DeleteButton onPress={remove} />
        </div>
      </ToolCard>
      <ContextMenu at={menu?.at ?? null} label={t('edit.moreTools')} items={more} onClose={() => setMenu(null)} returnTo={menu?.from} />
      <p className="sr-only" role="status">
        {said}
      </p>
    </>
  );
}
