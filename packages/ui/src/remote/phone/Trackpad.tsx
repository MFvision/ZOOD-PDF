import { useEffect, useRef, useState } from 'react';
import { buzz } from './buzz';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ClipboardPaste,
  Copy,
  CornerDownLeft,
  Delete,
  Keyboard,
  Layers,
  Music,
  MousePointer2,
  Play,
  Redo2,
  Scissors,
  SkipBack,
  SkipForward,
  SquareDashedMousePointer,
  Undo2,
  Volume1,
  Volume2,
  VolumeX,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { PcControl } from '../protocol';
import { Pad } from './pad';
import { ps } from './strings';
import { change, units } from './typing';
import type { TypingQueue, TypingState } from './typing';

type Send = (message: PcControl) => boolean;
type Mode = 'pad' | 'keys' | 'media';
type ShortcutName = Extract<PcControl, { k: 'shortcut' }>['key'];

/** The typing field is emptied past this length: it only shows what was just typed. */
const FIELD_KEEPS = 2000;

/** What did not arrive, short enough to read: its end, which was typed last. */
function shorten(text: string): string {
  const all = units(text.trim());
  return all.length > 120 ? `…${all.slice(-120).join('')}` : all.join('');
}

/**
 * The Control tab: the PC's trackpad, keyboard and media keys on the phone,
 * three modes in one switch. The keyboard is the phone's own. The trackpad's
 * surface is a field of dots that light up around the finger. Gestures are
 * the laptop's own: one finger moves, a tap clicks, two fingers scroll, a
 * two-finger tap is a right-click, and a held touch drags. Under it, the
 * everyday shortcuts (copy, paste, undo, switch app) in the PC's own keys.
 */
export function Trackpad({
  send,
  enabled,
  mac = false,
  typingHere = 0,
  queue,
  onItsWay,
}: {
  send: Send;
  enabled: boolean;
  mac?: boolean;
  typingHere?: number;
  /** Letters, keys and clicks go through here: in order, and none lost with the link. */
  queue: Pick<TypingQueue, 'edit' | 'press' | 'button'>;
  onItsWay: TypingState;
}) {
  const surface = useRef<HTMLDivElement | null>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const [mode, setMode] = useState<Mode>('pad');
  const typing = mode === 'keys';
  const input = useRef<HTMLInputElement | null>(null);
  /** What the field held after the last input, to tell what the next one added or removed. */
  const typed = useRef('');
  /** The PC's cursor is no longer where the field's text ends: the field starts afresh. */
  const startAfresh = () => {
    if (input.current) input.current.value = '';
    typed.current = '';
  };
  // Letters given up on are not on the PC: deleting them here must not delete others there.
  const { lost, waiting, missed } = onItsWay;
  useEffect(() => {
    if (lost !== null) startAfresh();
  }, [lost]);

  // The dots: drawn once per size, the glow follows the fingers.
  const glow = useRef<{ x: number; y: number }[]>([]);
  const frame = useRef(0);

  useEffect(() => {
    const element = surface.current;
    const target = canvas.current;
    if (!element || !target) return;
    const draw = () => {
      frame.current = 0;
      const ratio = window.devicePixelRatio || 1;
      const width = element.clientWidth;
      const height = element.clientHeight;
      if (target.width !== Math.round(width * ratio)) target.width = Math.round(width * ratio);
      if (target.height !== Math.round(height * ratio)) target.height = Math.round(height * ratio);
      const context = target.getContext('2d');
      if (!context) return;
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, width, height);
      const gap = 18;
      for (let y = gap / 2; y < height; y += gap) {
        for (let x = gap / 2; x < width; x += gap) {
          let near = 0;
          for (const g of glow.current) near = Math.max(near, 1 - Math.hypot(g.x - x, g.y - y) / 110);
          const lit = Math.max(0, near);
          context.fillStyle = lit > 0 ? `rgba(174, 139, 102, ${0.25 + lit * 0.75})` : 'rgba(245, 241, 237, 0.10)';
          context.beginPath();
          context.arc(x, y, 1.6 + lit * 2.4, 0, Math.PI * 2);
          context.fill();
        }
      }
    };
    const request = () => {
      if (!frame.current) frame.current = requestAnimationFrame(draw);
    };
    request();
    const observer = new ResizeObserver(request);
    observer.observe(element);
    (element as HTMLDivElement & { redraw?: () => void }).redraw = request;
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame.current);
    };
  }, [enabled, mode]);

  const click = (b: 'left' | 'right') => {
    queue.button({ t: 'pc', k: 'click', b });
    startAfresh();
  };

  const [pad] = useState(() => ({ current: null as Pad | null }));
  useEffect(() => {
    // Leaving the trackpad, or the page, in the middle of a drag: the PC's
    // button was left held down.
    const leave = () => {
      if (document.visibilityState === 'hidden') pad.current?.stop();
    };
    document.addEventListener('visibilitychange', leave);
    return () => {
      document.removeEventListener('visibilitychange', leave);
      pad.current?.stop();
      pad.current = null;
    };
  }, [enabled, mode, pad]);

  /** One touch event, at its place on the pad; then the dots under the fingers light up. */
  const touch = (event: React.PointerEvent<HTMLDivElement>, act: (on: Pad, x: number, y: number) => void) => {
    const element = surface.current as (HTMLDivElement & { redraw?: () => void }) | null;
    if (!element) return;
    const on = (pad.current ??= new Pad(
      (message) => (message.k === 'press' || message.k === 'release' ? queue.button(message) : send(message)),
      (button) => {
        buzz(6);
        click(button);
      },
      () => buzz(20),
    ));
    const box = element.getBoundingClientRect();
    act(on, event.clientX - box.left, event.clientY - box.top);
    glow.current = [...on.fingers.values()].map((f) => ({ x: f.x, y: f.y }));
    element.redraw?.();
  };
  const down = (event: React.PointerEvent<HTMLDivElement>) => {
    surface.current?.setPointerCapture(event.pointerId);
    touch(event, (on, x, y) => on.down(event.pointerId, x, y));
  };
  const move = (event: React.PointerEvent<HTMLDivElement>) => touch(event, (on, x, y) => on.move(event.pointerId, x, y));
  const up = (event: React.PointerEvent<HTMLDivElement>) => touch(event, (on) => on.up(event.pointerId));
  const cancel = (event: React.PointerEvent<HTMLDivElement>) => touch(event, (on) => on.stop());

  if (!enabled) return <p className="phone-empty">{ps('pcOff')}</p>;

  const key = (k: Extract<PcControl, { k: 'key' }>['key']) => () => {
    buzz(6);
    queue.press({ t: 'pc', k: 'key', key: k });
    startAfresh();
  };

  /** Volume and music: now or not at all, never minutes later when the link is back. */
  const media = (k: Extract<PcControl, { k: 'key' }>['key']) => () => {
    buzz(6);
    send({ t: 'pc', k: 'key', key: k });
  };

  /** ⌫: the last letter goes, here and on the PC. */
  const erase = () => {
    buzz(6);
    queue.edit({ erase: 1, text: '' });
    typed.current = units(typed.current).slice(0, -1).join('');
    if (input.current) input.current.value = typed.current;
  };

  const shortcut = (name: ShortcutName) => () => {
    buzz(6);
    queue.press({ t: 'pc', k: 'shortcut', key: name });
    startAfresh();
  };

  const pick = (value: Mode) => {
    setMode(value);
    // Inside the tap, so the phone opens its own keyboard.
    if (value === 'keys') input.current?.focus();
  };
  const modeButton = (value: Mode, icon: React.ReactNode, label: string) => (
    <button type="button" role="tab" aria-selected={mode === value} className={`phone-mode${mode === value ? ' phone-mode-on' : ''}`} onClick={() => pick(value)}>
      {icon}
      <span>{label}</span>
    </button>
  );
  const modes = (
    <div className="phone-modes" role="tablist">
      {modeButton('pad', <MousePointer2 />, ps('modeTrackpad'))}
      {modeButton('keys', <Keyboard />, ps('modeKeyboard'))}
      {modeButton('media', <Music />, ps('modeMedia'))}
    </div>
  );

  // The shortcuts a phone keyboard lacks, in the PC's own keys.
  const chip = (name: ShortcutName, icon: React.ReactNode, label: string) => (
    <button type="button" className="phone-chip" onClick={shortcut(name)}>
      {icon}
      <span>{label}</span>
    </button>
  );
  const shortcuts = (
    <div className="phone-chips" aria-label={ps('shortcuts')}>
      {chip('copy', <Copy />, ps('scCopy'))}
      {chip('paste', <ClipboardPaste />, ps('scPaste'))}
      {chip('undo', <Undo2 />, ps('scUndo'))}
      {chip('switchApp', <Layers />, mac ? ps('scSwitchMac') : ps('scSwitch'))}
      {chip('cut', <Scissors />, ps('scCut'))}
      {chip('redo', <Redo2 />, ps('scRedo'))}
      {chip('selectAll', <SquareDashedMousePointer />, ps('scSelectAll'))}
      {chip('zoomIn', <ZoomIn />, ps('scZoomIn'))}
      {chip('zoomOut', <ZoomOut />, ps('scZoomOut'))}
    </div>
  );

  // The phone's own keyboard: a field kept focused, what changes in it typed on the PC.
  const field = (
    <input
      ref={input}
      className="phone-type"
      dir="auto"
      placeholder={ps('typeHere')}
      autoCapitalize="off"
      autoComplete="off"
      autoCorrect="off"
      spellCheck={false}
      enterKeyHint="send"
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          queue.press({ t: 'pc', k: 'key', key: 'enter' });
          startAfresh();
        } else if (event.key === 'Backspace' && event.currentTarget.value === '') {
          // Nothing left in the field to delete: the PC's character goes.
          queue.edit({ erase: 1, text: '' });
        }
      }}
      onInput={(event) => {
        // What changed since the last input, sent as keystrokes: this
        // also catches Android's word-at-a-time keyboards and dictation.
        const now = event.currentTarget.value;
        queue.edit(change(typed.current, now));
        typed.current = now;
        // Not in the middle of a word the phone's keyboard is still making.
        if (now.length > FIELD_KEEPS && !(event.nativeEvent as InputEvent).isComposing) startAfresh();
      }}
    />
  );

  const failed =
    lost !== null
      ? (lost.trim() ? ps(missed ? 'typingLostClick' : 'typingLost', { text: shorten(lost) }) : ps(missed ? 'typingLostKeysClick' : 'typingLostKeys'))
      : missed
        ? ps('clickLost')
        : null;
  const failure = failed !== null && (
    <p className="phone-note phone-type-lost" role="alert">
      {failed}
    </p>
  );

  return (
    <div className={`phone-pc phone-pc-${mode}`}>
      {modes}
      {/* One field in one place for every mode, so the tap that switches to the keyboard keeps it focused. */}
      <div className={typing ? 'phone-typing' : 'phone-type-hidden'}>
        {field}
        {typing && (
          <>
            {failure ? failure : waiting ? (
              <p className="phone-note" role="status">
                {ps('typingWaits')}
              </p>
            ) : typingHere > 0 ? (
              <p className="phone-note" role="status">
                {ps('typingHere')}
              </p>
            ) : (
              <p className="phone-muted">{ps('typeHint')}</p>
            )}
            <div className="phone-type-keys">
              <button type="button" className="phone-key phone-key-label" onClick={key('escape')}>Esc</button>
              <button type="button" className="phone-key phone-key-label" onClick={key('tab')}>Tab</button>
              <button type="button" className="phone-key" aria-label="⌫" onClick={erase}><Delete /></button>
              <button type="button" className="phone-key phone-key-wide" aria-label="↵" onClick={key('enter')}><CornerDownLeft /></button>
            </div>
            <div className="phone-arrows" aria-label={ps('arrows')}>
              <button type="button" className="phone-key phone-arrow-up" aria-label="↑" onClick={key('up')}><ArrowUp /></button>
              <button type="button" className="phone-key phone-arrow-left" aria-label="←" onClick={key('left')}><ArrowLeft /></button>
              <button type="button" className="phone-key phone-arrow-down" aria-label="↓" onClick={key('down')}><ArrowDown /></button>
              <button type="button" className="phone-key phone-arrow-right" aria-label="→" onClick={key('right')}><ArrowRight /></button>
            </div>
            {shortcuts}
          </>
        )}
      </div>
      {!typing && failure}
      {mode === 'pad' && (
        <>
          <div className="phone-pad" ref={surface} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={cancel}>
            <canvas ref={canvas} aria-hidden="true" />
            <p className="phone-pad-hint">{ps('trackpadHint')}</p>
          </div>
          <div className="phone-clicks">
            <button type="button" className="phone-click" onClick={() => click('left')}>
              {ps('left')}
            </button>
            <button type="button" className="phone-click" onClick={() => click('right')}>
              {ps('right')}
            </button>
          </div>
          {shortcuts}
        </>
      )}
      {mode === 'media' && (
        <div className="phone-media-deck">
          <div className="phone-media-main">
            <button type="button" className="phone-round" aria-label={ps('previous')} onClick={media('prev')}><SkipBack /></button>
            <button type="button" className="phone-round phone-round-big" aria-label={ps('play')} onClick={media('play')}><Play /></button>
            <button type="button" className="phone-round" aria-label={ps('next')} onClick={media('next')}><SkipForward /></button>
          </div>
          <div className="phone-volume">
            <button type="button" className="phone-key" aria-label={ps('volDown')} onClick={media('voldown')}><Volume1 /></button>
            <button type="button" className="phone-key" aria-label={ps('mute')} onClick={media('mute')}><VolumeX /></button>
            <button type="button" className="phone-key" aria-label={ps('volUp')} onClick={media('volup')}><Volume2 /></button>
          </div>
          <p className="phone-muted phone-media-hint">{ps('mediaHint')}</p>
          <div className="phone-arrows phone-arrows-slides" aria-label={ps('arrows')}>
            <button type="button" className="phone-key phone-arrow-left" aria-label="←" onClick={key('left')}><ArrowLeft /></button>
            <button type="button" className="phone-key phone-arrow-right" aria-label="→" onClick={key('right')}><ArrowRight /></button>
          </div>
        </div>
      )}
    </div>
  );
}
