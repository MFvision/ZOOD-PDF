import type { PcControl } from '../protocol';

/**
 * Typing on the phone, on its way to the PC.
 *
 * Two things live here, outside React so they can be tested: what changed
 * in the phone's typing field, as deletions and letters; and the queue that
 * carries them. The PC answers every piece of typing with its number
 * (`typed`), so nothing is taken for typed that was not: letters typed while
 * the link is down wait and go when it is back, in order and once, and the
 * ones that waited too long are given up on and said to be.
 */

/** The most characters in one message (`MAX_TEXT` in `remote/input.rs`, which counts the same way). */
export const TEXT_PER_MESSAGE = 500;
/** The most deletions in one message (`MAX_ERASE` in `remote/input.rs`). */
export const ERASE_PER_MESSAGE = 500;
/** Messages on their way at once. The PC drops what comes faster than its `MAX_PER_SECOND`; waiting for its answers keeps well under it. */
const IN_FLIGHT = 40;
/** No answer for this long: said to be waiting, and sent again. */
const ANSWER_WAIT = 2_000;
/**
 * Typing that has waited this long is given up on. The person has moved on,
 * and the PC may show another window by now: letters must not turn up there.
 */
export const GIVE_UP_AFTER = 60_000;
const TICK = 500;

/**
 * What one press of Backspace takes on a computer: an emoji whole, however
 * many characters it is made of; anything else one character at a time (an
 * Arabic letter's vowel mark goes before the letter does).
 */
const UNITS =
  /\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3|\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]?[\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]?)*|[\s\S]/gu;

/** Half an emoji is nothing the PC can read: some keyboards put one in the field for a moment, before the other half. */
const HALVES = /\p{Surrogate}/gu;

export function units(text: string): string[] {
  return text.replace(HALVES, '').match(UNITS) ?? [];
}

export interface Change {
  /** How many times Backspace is pressed. */
  erase: number;
  /** What is typed after. */
  text: string;
}

/** What turns `before` into `now` on the PC, whose cursor stands at the end of `before`. */
export function change(before: string, now: string): Change {
  // The usual case, a letter more, needs no look at the whole text.
  if (before === '') return { erase: 0, text: now.replace(HALVES, '') };
  const old = units(before);
  const next = units(now);
  let same = 0;
  while (same < old.length && same < next.length && old[same] === next[same]) same += 1;
  return { erase: old.length - same, text: next.slice(same).join('') };
}

/** `text` in parts one message may carry, never cut inside an emoji. */
export function parts(text: string): string[] {
  const out: string[] = [];
  let part = '';
  let count = 0;
  const add = (piece: string, size: number) => {
    if (count + size > TEXT_PER_MESSAGE && part) {
      out.push(part);
      part = '';
      count = 0;
    }
    part += piece;
    count += size;
  };
  for (const unit of units(text)) {
    const characters = [...unit];
    // A made-up chain longer than a message is cut between its characters.
    if (characters.length > TEXT_PER_MESSAGE) characters.forEach((character) => add(character, 1));
    else add(unit, characters.length);
  }
  if (part) out.push(part);
  return out;
}

type Typing = Extract<PcControl, { k: 'text' | 'erase' | 'key' | 'shortcut' }>;
/**
 * The mouse button. A click says where the letters after it go, so it takes
 * its place among them. It is for now only: once the link is gone it is
 * never done late, because the pointer may be over something else by then.
 */
export type Button = Extract<PcControl, { k: 'click' | 'press' | 'release' }>;
const isButton = (message: Typing | Button): message is Button => message.k === 'click' || message.k === 'press' || message.k === 'release';

interface Waiting {
  /** The run of numbers `n` belongs to. */
  from: string;
  n: number;
  at: number;
  /** Gone out at least once: the PC may have done it, so it is not changed any more. */
  sent: boolean;
  message: Typing | Button;
}

export interface TypingState {
  /** Something typed has not reached the PC for a while, or the link is down. */
  waiting: boolean;
  /** What was last given up on (the letters; empty for keys alone), until something typed arrives. */
  lost: string | null;
  /** A click did not reach the PC, so what is typed next would land in the wrong place. */
  missed: boolean;
}

/** What the letters in `text` are after one more piece of typing. */
function after(text: string, message: Typing | Button): string {
  if (message.k === 'text') return text + message.text;
  if (message.k === 'erase') return units(text).slice(0, -message.times).join('');
  return text;
}

/** After a lost click, typing is taken again once it was said, and the person paused this long. */
const PAUSE = 2_000;

/** A name for one run of numbers, so the PC counts each page's typing by itself. */
const newName = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');

export class TypingQueue {
  private queue: Waiting[] = [];
  /** How many of the queue's first are on their way. */
  private flying = 0;
  private next = 1;
  private from = newName();
  private open = false;
  /** When the PC last answered, or the first thing after a quiet time was typed. */
  private moved = 0;
  /** When the first one on its way was last sent. */
  private asked = 0;
  /** The PC has not answered in time. */
  private late = false;
  private timer: ReturnType<typeof setInterval> | undefined;
  private lost: string | null = null;
  /** The first number after what was last lost: only its answer takes the note away. */
  private since = 0;
  private missed = false;
  /** When typing was last refused because of the lost click, or 0. */
  private refused = 0;
  private told: TypingState = { waiting: false, lost: null, missed: false };

  constructor(
    private readonly send: (message: PcControl) => boolean,
    private readonly tell: (state: TypingState) => void,
    /** The PC stopped answering: look at the link now, not at its next beat. */
    private readonly doubt: () => void = () => undefined,
  ) {}

  get idle(): boolean {
    return this.queue.length === 0;
  }

  /** The phone's field changed. */
  edit({ erase, text }: Change): void {
    if (erase === 0 && text === '') return;
    for (let left = erase; left > 0; left -= ERASE_PER_MESSAGE) this.add({ t: 'pc', k: 'erase', times: Math.min(left, ERASE_PER_MESSAGE) });
    for (const part of parts(text)) this.add({ t: 'pc', k: 'text', text: part });
    this.pump();
  }

  /** A key or a shortcut, after the letters typed before it. */
  press(message: Extract<PcControl, { k: 'key' | 'shortcut' }>): void {
    this.add(message);
    this.pump();
  }

  /** The mouse button, after the letters typed before it. False when it cannot get there: it is not done later. */
  button(message: Button): boolean {
    // Letting go puts the cursor nowhere, and the PC lets go by itself when a phone is cut off.
    const places = message.k !== 'release';
    if (!this.open) {
      if (places) this.miss();
      this.show();
      return false;
    }
    if (places) {
      this.missed = false;
      this.refused = 0;
    }
    this.add(message);
    this.pump();
    return true;
  }

  /** The PC let this phone in (again): what it has not answered goes again. */
  opened(): void {
    this.open = true;
    this.flying = 0;
    this.giveUp();
    this.pump();
  }

  closed(): void {
    this.open = false;
    this.flying = 0;
    // A click on its way may not have got there: neither it nor what was
    // typed after it is sent again. The letters before it still are.
    const button = this.queue.findIndex(({ message }) => isButton(message) && message.k !== 'release');
    if (button >= 0) {
      this.miss();
      if (this.queue.slice(button).some(({ message }) => !isButton(message))) this.refused = Date.now();
      this.cut(button);
    }
    this.show();
  }

  /** The PC has done everything up to number `n`. */
  answered(from: string, n: number): void {
    // Everything goes in order, so what stands before it is done too.
    const done = this.queue.reduce((count, waiting, index) => (waiting.from === from && waiting.n <= n ? index + 1 : count), 0);
    if (done === 0) return;
    this.queue.splice(0, done);
    this.flying = Math.max(0, this.flying - done);
    this.moved = Date.now();
    this.asked = this.moved;
    this.late = false;
    if (n >= this.since) this.lost = null;
    this.pump();
  }

  /** Gives up on what waits: the PC takes no typing from this phone now, or it waited too long. */
  drop(): void {
    if (this.queue.length === 0) return;
    this.cut(0);
    this.late = false;
    this.show();
  }

  /** Gives up on the queue from `index` on, and keeps what its letters were. */
  private cut(index: number): void {
    const gone = this.queue.splice(index);
    // The PC would wait for the numbers given up on: the next ones are a new run.
    this.from = newName();
    this.flying = Math.min(this.flying, index);
    if (gone.some(({ message }) => !isButton(message))) this.lose(gone.reduce((text, { message }) => after(text, message), ''));
  }

  private lose(text: string): void {
    this.lost = text;
    this.since = this.next;
  }

  private miss(): void {
    this.missed = true;
    this.refused = 0;
  }

  /**
   * After a lost click the PC's cursor is not where the person put it. What
   * they type is refused and said to be, until they click again; or, for one
   * who clicks with the PC's own mouse, until they stop, and so have seen it.
   */
  private refuses(message: Typing): boolean {
    if (!this.missed) return false;
    const now = Date.now();
    if (this.open && this.refused > 0 && now - this.refused > PAUSE) {
      this.missed = false;
      this.refused = 0;
      return false;
    }
    this.lose(after(this.refused > 0 ? (this.lost ?? '') : '', message));
    this.refused = now;
    return true;
  }

  private add(message: Typing | Button): void {
    if (!isButton(message) && this.refuses(message)) return;
    const last = this.queue.at(-1);
    // Not gone out yet: the same message carries more, so a sentence typed
    // while the link is down is not a message for every letter.
    if (last && !last.sent) {
      const had = last.message;
      if (message.k === 'text' && had.k === 'text' && [...had.text].length + [...message.text].length <= TEXT_PER_MESSAGE) {
        last.message = { ...had, text: had.text + message.text };
        return;
      }
      if (message.k === 'erase' && had.k === 'erase' && had.times + message.times <= ERASE_PER_MESSAGE) {
        last.message = { ...had, times: had.times + message.times };
        return;
      }
    }
    if (this.queue.length === 0) this.moved = Date.now();
    this.queue.push({ from: this.from, n: this.next, at: Date.now(), sent: false, message });
    this.next += 1;
    this.timer ??= setInterval(() => this.tick(), TICK);
  }

  private pump(): void {
    if (this.flying === 0) this.asked = Date.now();
    while (this.open && this.flying < Math.min(this.queue.length, IN_FLIGHT)) {
      const waiting = this.queue[this.flying];
      if (!waiting || !this.send({ ...waiting.message, from: waiting.from, n: waiting.n })) break;
      waiting.sent = true;
      this.flying += 1;
    }
    this.show();
  }

  private tick(): void {
    this.giveUp();
    if (this.open && this.flying > 0 && Date.now() - this.asked > ANSWER_WAIT) {
      // Lost on the way, or its answer was: from the first one again. The PC
      // knows the numbers it has done, and does none of them twice.
      this.flying = 0;
      this.late = true;
      this.doubt();
      this.pump();
    }
  }

  private giveUp(): void {
    const first = this.queue[0];
    if (first && Date.now() - Math.max(first.at, this.moved) > GIVE_UP_AFTER) this.drop();
  }

  private show(): void {
    if (this.queue.length === 0) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    const state = { waiting: this.queue.length > 0 && (!this.open || this.late), lost: this.lost, missed: this.missed };
    if (state.waiting === this.told.waiting && state.lost === this.told.lost && state.missed === this.told.missed) return;
    this.told = state;
    this.tell(state);
  }
}
