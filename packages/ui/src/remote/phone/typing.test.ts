import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PcControl } from '../protocol';
import { ERASE_PER_MESSAGE, GIVE_UP_AFTER, TEXT_PER_MESSAGE, TypingQueue, change, parts, units } from './typing';
import type { TypingState } from './typing';
import wire from './typing.wire.json';

type Sent = PcControl & { from: string; n: number };

/** A queue, and a PC that answers when told to. */
function phone() {
  const sent: Sent[] = [];
  const states: TypingState[] = [];
  const link = { up: true, doubts: 0 };
  const queue = new TypingQueue(
    (message) => {
      if (!link.up) return false;
      sent.push(message as Sent);
      return true;
    },
    (state) => states.push(state),
    () => (link.doubts += 1),
  );
  const answer = (message = sent.at(-1)!) => queue.answered(message.from, message.n);
  return { queue, sent, states, link, answer, last: () => states.at(-1) ?? { waiting: false, lost: null, missed: false } };
}

const typed = (sent: Sent[]) => sent.map((m) => (m.k === 'text' ? m.text : '')).join('');

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('what changed in the typing field', () => {
  it('is the letters added', () => {
    expect(change('', 'م')).toEqual({ erase: 0, text: 'م' });
    expect(change('مرح', 'مرحبا')).toEqual({ erase: 0, text: 'با' });
  });

  it.each(['😀', '👨‍👩‍👧', '🇸🇦', '👍🏽', '❤️', '1️⃣', '🏴󠁧󠁢󠁥󠁮󠁧󠁿'])('is one deletion for %s, never the letter before it too', (emoji) => {
    expect(units(emoji)).toEqual([emoji]);
    expect(change(`ab${emoji}`, 'ab')).toEqual({ erase: 1, text: '' });
  });

  it('never sends half an emoji: 😀 and 😁 begin with the same half', () => {
    expect(change('a😀', 'a😁')).toEqual({ erase: 1, text: '😁' });
    expect(change('👍', '👍🏽')).toEqual({ erase: 1, text: '👍🏽' });
  });

  it('leaves out half an emoji, which a keyboard may put in the field before the other half', () => {
    expect(change('', '\ud83d')).toEqual({ erase: 0, text: '' });
    expect(change('a', 'a\ud83d')).toEqual({ erase: 0, text: '' });
    expect(change('a\ud83d', 'a😀')).toEqual({ erase: 0, text: '😀' });
    expect(change('a\ude01b', 'a')).toEqual({ erase: 1, text: '' });
  });

  it('counts a vowel mark apart from its letter, as Backspace does', () => {
    expect(change('كتَ', 'ك')).toEqual({ erase: 2, text: '' });
    expect(change('كتَ', 'كت')).toEqual({ erase: 1, text: '' });
  });

  it('is every deletion, however many', () => {
    expect(change('x'.repeat(1300), 'x')).toEqual({ erase: 1299, text: '' });
  });
});

describe('a long text', () => {
  it('goes in parts the PC takes whole, with no emoji cut', () => {
    const text = 'abc👨‍👩‍👧'.repeat(300);
    const all = parts(text);
    expect(all.join('')).toBe(text);
    for (const part of all) {
      expect([...part].length).toBeLessThanOrEqual(TEXT_PER_MESSAGE);
      expect(part).not.toMatch(/^\u200D|\u200D$/);
    }
  });

  it('does not stall on a chain of emoji longer than a message', () => {
    const chain = `😀${'\u200D😀'.repeat(900)}`;
    expect(parts(chain).join('')).toBe(chain);
    expect(Math.max(...parts(chain).map((part) => [...part].length))).toBeLessThanOrEqual(TEXT_PER_MESSAGE);
  });
});

describe('the way to the PC', () => {
  it('says exactly what the PC reads', () => {
    const { queue, sent } = phone();
    queue.opened();
    queue.edit({ erase: 0, text: 'Hello مرحبا 😀' });
    queue.edit({ erase: 2, text: '' });
    queue.press({ t: 'pc', k: 'key', key: 'enter' });
    queue.press({ t: 'pc', k: 'key', key: 'left' });
    queue.press({ t: 'pc', k: 'shortcut', key: 'paste' });
    expect(sent.map((m) => ({ ...m, from: 'run' }))).toEqual(wire.sent);
  });

  it('keeps letters typed while the link is down, says so, and sends them in order', () => {
    const { queue, sent, last } = phone();
    queue.edit({ erase: 0, text: 'on' });
    queue.edit({ erase: 0, text: 'e' });
    queue.edit({ erase: 1, text: '' });
    queue.press({ t: 'pc', k: 'key', key: 'enter' });
    expect(sent).toEqual([]);
    expect(last()).toMatchObject({ waiting: true, lost: null });
    queue.opened();
    expect(sent.map((m) => m.k)).toEqual(['text', 'erase', 'key']);
    expect(typed(sent)).toBe('one');
    expect(last().waiting).toBe(false);
  });

  it('sends what was not answered again with the same number, and adds nothing to it', () => {
    const { queue, sent, answer } = phone();
    queue.opened();
    queue.edit({ erase: 0, text: 'a' });
    queue.closed();
    queue.edit({ erase: 0, text: 'b' });
    queue.opened();
    expect(sent.map((m) => [m.n, m.k === 'text' && m.text])).toEqual([[1, 'a'], [1, 'a'], [2, 'b']]);
    answer();
    expect(queue.idle).toBe(true);
  });

  it('notices a PC that stopped answering: says so, asks after the link, sends again', () => {
    const { queue, sent, link, last, answer } = phone();
    queue.opened();
    queue.edit({ erase: 0, text: 'a' });
    vi.advanceTimersByTime(3000);
    expect(last().waiting).toBe(true);
    expect(link.doubts).toBe(1);
    expect(sent).toHaveLength(2);
    answer();
    expect(last()).toMatchObject({ waiting: false, lost: null });
  });

  it('waits for answers in a very long text, and all of it goes', () => {
    const { queue, sent } = phone();
    queue.opened();
    const text = 'x'.repeat(100_000);
    queue.edit({ erase: 3 * ERASE_PER_MESSAGE, text });
    expect(sent.length).toBeLessThan(60);
    for (let i = 0; i < sent.length; i += 1) queue.answered(sent[i]!.from, sent[i]!.n);
    expect(typed(sent)).toBe(text);
    expect(new Set(sent.map((m) => m.n)).size).toBe(sent.length);
    expect(queue.idle).toBe(true);
  });

  it('gives up after a minute, says what did not arrive, and never types it later', () => {
    const { queue, sent, last, answer } = phone();
    queue.edit({ erase: 0, text: 'الاجتماع 😀' });
    queue.edit({ erase: 1, text: '' });
    vi.advanceTimersByTime(GIVE_UP_AFTER + 1000);
    expect(last()).toMatchObject({ waiting: false, lost: 'الاجتماع ' });
    queue.opened();
    expect(sent).toEqual([]);
    // The next letters are a new run of numbers: the PC does not wait for the lost ones.
    queue.edit({ erase: 0, text: 'b' });
    answer();
    expect(last()).toMatchObject({ waiting: false, lost: null });
  });

  it('a phone that slept past the minute types nothing old when it wakes', () => {
    const { queue, sent, last } = phone();
    queue.edit({ erase: 0, text: 'old' });
    // Asleep: the clock moves, no timer runs.
    vi.setSystemTime(Date.now() + 10 * GIVE_UP_AFTER);
    queue.opened();
    expect(sent).toEqual([]);
    expect(last().lost).toBe('old');
  });

  it('gives up at once when the PC takes no typing any more', () => {
    const { queue, last } = phone();
    queue.edit({ erase: 0, text: 'abc' });
    queue.drop();
    expect(last()).toMatchObject({ waiting: false, lost: 'abc' });
    expect(queue.idle).toBe(true);
  });
});

describe('a click among the letters', () => {
  const click = { t: 'pc', k: 'click', b: 'left' } as const;
  const kinds = (sent: Sent[]) => sent.map((m) => (m.k === 'text' ? m.text : m.k));
  const type = (queue: TypingQueue, text: string) => [...text].forEach((letter) => queue.edit({ erase: 0, text: letter }));

  it('keeps its place: after the letters before it, however many are on their way', () => {
    const { queue, sent } = phone();
    queue.opened();
    queue.edit({ erase: 0, text: 'x'.repeat(30_000) });
    queue.button(click);
    queue.edit({ erase: 0, text: 'next box' });
    for (let i = 0; i < sent.length; i += 1) queue.answered(sent[i]!.from, sent[i]!.n);
    expect(kinds(sent).slice(-2)).toEqual(['click', 'next box']);
    expect(queue.idle).toBe(true);
  });

  it('lost with the link: the letters before it go, the ones after it never land in the first box', () => {
    const { queue, sent, last, answer } = phone();
    queue.edit({ erase: 0, text: 'name' });
    expect(queue.button(click)).toBe(false);
    expect(last()).toEqual({ waiting: true, lost: null, missed: true });
    type(queue, 'surnamee');
    queue.edit({ erase: 1, text: '' });
    queue.opened();
    answer();
    expect(kinds(sent)).toEqual(['name']);
    expect(last()).toEqual({ waiting: false, lost: 'surname', missed: true });

    // Clicked again, typed again.
    queue.button(click);
    queue.edit({ erase: 0, text: 'surname' });
    expect(kinds(sent)).toEqual(['name', 'click', 'surname']);
    answer();
    expect(last()).toEqual({ waiting: false, lost: null, missed: false });
    expect(queue.idle).toBe(true);
  });

  it('is lost the same way when it was on its way as the link was cut, and is not done later', () => {
    const { queue, sent, last } = phone();
    queue.opened();
    queue.edit({ erase: 0, text: 'name' });
    queue.button(click);
    queue.edit({ erase: 0, text: 'sur' });
    queue.closed();
    expect(last()).toEqual({ waiting: true, lost: 'sur', missed: true });
    queue.edit({ erase: 0, text: 'name' });
    queue.press({ t: 'pc', k: 'key', key: 'enter' });
    sent.length = 0;
    queue.opened();
    expect(kinds(sent)).toEqual(['name']);
    expect(last().lost).toBe('surname');
  });

  it('typing is said to be refused first, and taken after a pause by one who clicked on the PC itself', () => {
    const { queue, sent, last } = phone();
    queue.button(click);
    queue.opened();
    // However long ago the click was, the first letters are never typed unseen.
    vi.advanceTimersByTime(20_000);
    type(queue, 'ab');
    expect(sent).toEqual([]);
    expect(last().lost).toBe('ab');
    vi.advanceTimersByTime(3_000);
    type(queue, 'ab');
    expect(typed(sent)).toBe('ab');
    expect(last().missed).toBe(false);
  });

  it('letting the button go loses nothing', () => {
    const { queue, sent, last } = phone();
    queue.button({ t: 'pc', k: 'release' });
    queue.edit({ erase: 0, text: 'a' });
    queue.opened();
    expect(typed(sent)).toBe('a');
    expect(last().missed).toBe(false);
  });
});
