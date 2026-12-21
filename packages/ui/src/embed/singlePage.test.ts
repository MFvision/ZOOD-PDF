import { describe, expect, it } from 'vitest';
import { TURN_QUIET_MS, TURN_TRAVEL, canScroll, keyTurn, wheelPixels, wheelTurner } from './singlePage';

const key = (k: string, mods: Partial<{ shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; altKey: boolean }> = {}) => ({
  key: k,
  shiftKey: false,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  ...mods,
});

describe('one page at a time: the wheel and page keys', () => {
  it('Page Down and Space go on a page, Page Up and Shift+Space go back', () => {
    expect(keyTurn(key('PageDown'))).toBe(1);
    expect(keyTurn(key(' '))).toBe(1);
    expect(keyTurn(key('PageUp'))).toBe(-1);
    expect(keyTurn(key(' ', { shiftKey: true }))).toBe(-1);
  });

  it('leaves other keys, and the page keys with Ctrl, Cmd or Alt (tab switching), alone', () => {
    expect(keyTurn(key('ArrowDown'))).toBe(0);
    expect(keyTurn(key('a'))).toBe(0);
    expect(keyTurn(key('PageDown', { ctrlKey: true }))).toBe(0);
    expect(keyTurn(key('PageUp', { metaKey: true }))).toBe(0);
    expect(keyTurn(key(' ', { altKey: true }))).toBe(0);
  });

  it('a zoomed-in page taller than the window is scrolled to its end before the page turns', () => {
    const top = { scrollTop: 0, scrollHeight: 2000, clientHeight: 800 };
    const middle = { scrollTop: 600, scrollHeight: 2000, clientHeight: 800 };
    const bottom = { scrollTop: 1200, scrollHeight: 2000, clientHeight: 800 };
    expect(canScroll(top, 1)).toBe(true);
    expect(canScroll(top, -1)).toBe(false);
    expect(canScroll(middle, 1)).toBe(true);
    expect(canScroll(middle, -1)).toBe(true);
    expect(canScroll(bottom, 1)).toBe(false);
    expect(canScroll(bottom, -1)).toBe(true);
  });

  it('a page fitted to the window has no room either way: every wheel turns the page', () => {
    const fitted = { scrollTop: 0, scrollHeight: 800, clientHeight: 800 };
    expect(canScroll(fitted, 1)).toBe(false);
    expect(canScroll(fitted, -1)).toBe(false);
    // The few pixels of margin around a fitted page are no room either.
    expect(canScroll({ scrollTop: 0, scrollHeight: 805, clientHeight: 800 }, 1)).toBe(false);
    expect(canScroll({ scrollTop: 5, scrollHeight: 805, clientHeight: 800 }, -1)).toBe(false);
  });

  it('reads the wheel in pixels whether it counts pixels, lines or pages', () => {
    expect(wheelPixels({ deltaY: 100, deltaMode: 0 }, 800)).toBe(100);
    expect(wheelPixels({ deltaY: 3, deltaMode: 1 }, 800)).toBe(48);
    expect(wheelPixels({ deltaY: -1, deltaMode: 2 }, 800)).toBe(-800);
  });

  it('one notch of a mouse wheel turns one page, down or up', () => {
    const turner = wheelTurner();
    expect(turner(100, 0)).toBe(1);
    expect(turner(-100, 1000)).toBe(-1);
    expect(turner(100, 2000)).toBe(1);
  });

  it('a trackpad swipe and its momentum turn one page, not half the file', () => {
    const turner = wheelTurner();
    const turns: number[] = [];
    // Small steps every 16 ms for a second, as a swipe and its coasting send them.
    for (let t = 0; t <= 1000; t += 16) turns.push(turner(12, t));
    expect(turns.filter((turn) => turn !== 0)).toEqual([1]);
    // Once it has gone quiet, the next swipe turns the next page.
    let next = 0;
    for (let t = 1000 + TURN_QUIET_MS; t < 1400 + TURN_QUIET_MS && next === 0; t += 16) next = turner(12, t);
    expect(next).toBe(1);
  });

  it('a nudge too small to mean a page does nothing, and a change of direction starts the count again', () => {
    const turner = wheelTurner();
    expect(turner(TURN_TRAVEL - 10, 0)).toBe(0);
    expect(turner(-(TURN_TRAVEL - 10), 10)).toBe(0);
    expect(turner(-20, 20)).toBe(-1);
  });
});
