import { describe, expect, it } from 'vitest';
import type { ParagraphBox } from '../edit/geometry';
import { keptIn, linesIn, settingOf } from './textBox';
import { askedFor, newWords, wordsAgain } from './typedBox';
import type { Before, Words } from './typedBox';

/** Every letter half as wide as it is high. */
const half = (text: string) => [...text].length * 0.5;
const page = { width: 600, height: 800 };
const HELVETICA = 4;
const box = (x: number, y: number, width: number, height: number): ParagraphBox => ({ x, y, width, height });

const latin = (text: string, width: number | null = null): Words => ({ text, size: 12, setting: settingOf('a', HELVETICA), widthOf: half, rtl: false, width });
const arabic = (text: string, width: number | null = null): Words => ({ ...latin(text, width), setting: settingOf('ن', HELVETICA), rtl: true });
const click = (x: number, y = 400) => ({ left: x, right: x, y });

/** What was typed, as a text that is opened again. */
function made(words: Words, at = click(100)): Before {
  return { text: words.text, size: words.size, setting: words.setting, widthOf: half, rtl: words.rtl, box: newWords(words, at, page).box, angle: 0, side: words.rtl ? 1 : 0 };
}

describe('new words on a page', () => {
  it('end at the click when they are a number beside Arabic, whose lines start at their left all the same', () => {
    const number = latin('0501234567');
    const { start, box: file } = newWords(number, click(300), page, 1);
    // Ten digits, each half as wide as it is high.
    expect(start).toBe(300 - 60);
    expect(file.x + file.width).toBeCloseTo(300, 6);
    expect(newWords(number, click(300), page).start).toBe(300);
    // Too near the start of the page for all of it: moved, and still whole.
    const near = newWords(number, click(20), page, 1);
    expect(near.start).toBeGreaterThanOrEqual(0);
    expect(near.box.width).toBe(file.width);
  });

  it('start at the click, and the middle of their letters is on it', () => {
    const { start, top, box: file } = newWords(latin('Nora'), click(100), page);
    expect(start).toBe(100);
    expect(file.x).toBe(100);
    // The baseline is a third of a letter under the click.
    expect(top + 0.945 * 12).toBeCloseTo(400 + 0.35 * 12, 6);
    expect(file.width).toBeGreaterThan(4 * 6);
  });

  it('in Arabic run left from it', () => {
    const { start, box: file } = newWords(arabic('نورة'), click(300), page);
    expect(start).toBe(300);
    expect(file.x + file.width - 2).toBeCloseTo(300, 6);
    expect(300 - file.x).toBeGreaterThan(4 * 6);
  });

  it('go on to a next line at the edge of the page, and still start at the click', () => {
    const long = Array(40).fill('word').join(' ');
    const full = newWords(latin(long), click(300), page);
    expect(full.start).toBe(300);
    expect(full.box.x).toBe(300);
    expect(full.box.x + full.box.width).toBeLessThanOrEqual(600);
    // 40 words of 30 points each, and 292 points of room.
    expect(full.box.height).toBeCloseTo(5 * 1.169 * 12 + 0.5, 6);
    const back = newWords(arabic(Array(40).fill('كلمة').join(' ')), click(300), page);
    expect(back.start).toBeCloseTo(300, 6);
    expect(back.box.x).toBeGreaterThanOrEqual(0);
    expect(back.box.height).toBeGreaterThan(4 * 1.758 * 12);
  });

  it('move in from the edge only as far as a short line of them needs', () => {
    const near = newWords(latin('Nora'), click(590), page);
    expect(near.start).toBeLessThan(590);
    expect(near.box.x + near.box.width).toBeLessThanOrEqual(600);
    expect(near.start).toBeGreaterThan(560);
    const long = newWords(latin(Array(40).fill('word').join(' ')), click(590), page);
    expect(long.box.width).toBeGreaterThan(130);
    expect(long.box.x + long.box.width).toBeLessThanOrEqual(600);
  });

  it('go up when lines are added at the foot of the page', () => {
    const one = newWords(latin('one'), click(100, 792), page);
    const three = newWords(latin('one\ntwo\nthree'), click(100, 792), page);
    expect(three.top).toBeLessThan(one.top - 15);
    expect(three.box.y + three.box.height).toBeCloseTo(800, 6);
  });

  it('run as wide as was dragged, from the side they start at', () => {
    const dragged = { left: 100, right: 160, y: 300 };
    const text = 'five words of a line';
    const one = newWords(latin(text, 60), dragged, page);
    expect([one.start, one.most, one.kept]).toEqual([100, 60, true]);
    expect(one.box.height).toBeGreaterThan(20);
    expect(one.box.width).toBeLessThan(75);
    expect(newWords(arabic('خمس كلمات في سطر واحد', 60), dragged, page).start).toBe(160);
    // Dragged near the edge, they are where that was, and not where a click would have moved them to.
    expect(newWords(latin(text, 60), { left: 520, right: 580, y: 300 }, page).start).toBe(520);
  });
});

describe('what a press on the page asks for', () => {
  it('a click, or a hand that shook, says where the words start', () => {
    expect(askedFor({ x: 100, y: 200 }, { x: 100, y: 200 }, 12)).toEqual({ at: { left: 100, right: 100, y: 200 }, width: null });
    expect(askedFor({ x: 100, y: 200 }, { x: 118, y: 240 }, 12).width).toBeNull();
  });

  it('a drag along a blank line says how far they run, from either end of it', () => {
    const line = { at: { left: 100, right: 260, y: 203 }, width: 160 };
    expect(askedFor({ x: 100, y: 200 }, { x: 260, y: 206 }, 12)).toEqual(line);
    expect(askedFor({ x: 260, y: 206 }, { x: 100, y: 200 }, 12)).toEqual(line);
  });

  it('a drag over a box has the first line at its top', () => {
    const { at, width } = askedFor({ x: 300, y: 500 }, { x: 100, y: 400 }, 10);
    expect([at, width]).toEqual([{ left: 100, right: 300, y: 406 }, 200]);
  });
});

describe('a text typed again', () => {
  it('that nothing changed is where it was, to the last decimal', () => {
    for (const words of [latin('Nora Saleh'), latin('one\ntwo'), arabic('نورة صالح')]) {
      const was = made(words);
      const now = wordsAgain(words, was, page);
      expect(now.kept).toBe(false);
      for (const side of ['x', 'y', 'width', 'height'] as const) expect(now.box[side]).toBeCloseTo(was.box[side], 6);
      expect(now.start).toBeCloseTo(newWords(words, click(100), page).start, 6);
    }
  });

  it('grows from where its lines start', () => {
    const was = made(latin('Nora'));
    const longer = wordsAgain(latin('Nora Saleh'), was, page);
    expect(longer.box.x).toBeCloseTo(was.box.x, 6);
    expect(longer.box.y).toBeCloseTo(was.box.y, 6);
    expect(longer.box.width).toBeGreaterThan(was.box.width + 30);

    const name = made(arabic('نورة'), click(300));
    const more = wordsAgain(arabic('نورة صالح'), name, page);
    expect(more.box.x + more.box.width).toBeCloseTo(name.box.x + name.box.width, 6);
    expect(more.start).toBeCloseTo(300, 6);
  });

  it('keeps its width when its lines wrap, and takes the height they need', () => {
    const text = 'five words of a line that go on';
    const was = made(latin(text, 60));
    const shorter = wordsAgain(latin('five words of'), was, page);
    expect(shorter.kept).toBe(true);
    expect(shorter.box.width).toBeCloseTo(was.box.width, 6);
    expect(shorter.box.height).toBeLessThan(was.box.height);
    expect(wordsAgain(latin(`${text} and on and on`), was, page).box.height).toBeGreaterThan(was.box.height);
  });

  it('is as wide as the person makes it', () => {
    const text = 'five words of a line that go on';
    const was = made(latin(text));
    const narrow = wordsAgain(latin(text, 70), was, page);
    expect(narrow.box.width).toBeLessThan(85);
    expect(narrow.box.height).toBeGreaterThan(3 * 12);
    expect(narrow.box.x).toBeCloseTo(was.box.x, 6);
  });

  it('stays in the middle of its box, or at its end, and never moves the box', () => {
    for (const side of [0.5, 1] as const) {
      const was: Before = { ...made(latin('Nora')), box: box(100, 300, 200, 16), side };
      const now = wordsAgain(latin('Nora Saleh'), was, page);
      expect(now.kept).toBe(true);
      expect(now.box.x).toBeCloseTo(100, 6);
      expect(now.box.width).toBeCloseTo(200, 6);
      const lines = linesIn(was.box, 12, was.setting, side);
      expect(now.start).toBeCloseTo(lines.x, 6);
      expect(now.most).toBeCloseTo(lines.width, 6);
    }
  });

  it("keeps a larger box that another app made, and one of ours follows its words", () => {
    const words = latin('Nora');
    const tall: Before = { ...made(words), box: box(100, 300, 200, 90) };
    expect(wordsAgain(latin('Nora Saleh'), tall, page).box.height).toBe(90);
    const two = made(latin('one\ntwo'));
    expect(wordsAgain(latin('one'), two, page).box.height).toBeLessThan(two.box.height);
  });

  it('stands at its side when Arabic takes the place of Latin letters, and is typed where it will be', () => {
    const was = made(latin('Nora'));
    const now = wordsAgain(arabic('نورة صالح العتيبي'), was, page);
    // It stands at the left of its box, so its right edge moves as it grows.
    expect(now.box.x).toBeCloseTo(was.box.x, 6);
    const right = now.box.x + 2 + half('نورة صالح العتيبي') * 12;
    expect(now.start).toBeCloseTo(right, 6);
  });

  it('turned, keeps the corner its lines start from', () => {
    const was: Before = { ...made(latin('Nora')), angle: 90 };
    const now = wordsAgain(latin('Nora Saleh'), was, page);
    const corner = ({ x, y, width, height }: ParagraphBox) => [x + width / 2 + height / 2, y + height / 2 - width / 2];
    expect(corner(now.box)[0]).toBeCloseTo(corner(was.box)[0]!, 6);
    expect(corner(now.box)[1]).toBeCloseTo(corner(was.box)[1]!, 6);
  });

  it('is read back as what it was made from', () => {
    const wrapped = made(latin('five words of a line that go on', 60));
    expect(keptIn({ text: wrapped.text, size: 12, box: wrapped.box, atStart: true }, wrapped.setting, half)).not.toBeNull();
    const free = made(latin('five words'));
    expect(keptIn({ text: free.text, size: 12, box: free.box, atStart: true }, free.setting, half)).toBeNull();
  });
});
