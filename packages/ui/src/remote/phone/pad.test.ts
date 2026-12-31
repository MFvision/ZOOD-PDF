import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PcControl } from '../protocol';
import { Pad } from './pad';

let sent: PcControl[];
let taps: string[];
let pad: Pad;
beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  taps = [];
  pad = new Pad((message) => sent.push(message), (button) => taps.push(button), () => undefined);
});
afterEach(() => vi.useRealTimers());

const kinds = () => sent.map((message) => message.k);
const across = () => sent.reduce((sum, message) => sum + (message.k === 'move' ? message.dx : 0), 0);

it('moves the pointer under a slow, careful finger', () => {
  // A third of a pixel at a time, a hundred times: each was rounded away.
  pad.down(1, 60, 60);
  for (let i = 1; i <= 100; i += 1) {
    vi.advanceTimersByTime(16);
    pad.move(1, 60 + i * 0.3, 60);
  }
  pad.up(1);
  expect(across()).toBeGreaterThanOrEqual(30);
  // And it did not turn into a drag, nor a click.
  expect(kinds()).not.toContain('press');
  expect(taps).toEqual([]);
});

it('clicks where the pointer is, though the tapping finger shakes', () => {
  pad.down(1, 60, 60);
  vi.advanceTimersByTime(40);
  pad.move(1, 62, 61);
  vi.advanceTimersByTime(40);
  pad.up(1);
  expect(sent).toEqual([]);
  expect(taps).toEqual(['left']);
  pad.down(1, 60, 60);
  pad.down(2, 120, 60);
  pad.up(1);
  pad.up(2);
  expect(taps).toEqual(['left', 'right']);
});

it('does not click for a touch the phone takes away', () => {
  pad.down(1, 60, 60);
  pad.stop();
  pad.up(1);
  vi.advanceTimersByTime(1000);
  expect(taps).toEqual([]);
  expect(sent).toEqual([]);
});

it('drags with a held touch, and lets the button go however it ends', () => {
  pad.down(1, 60, 60);
  vi.advanceTimersByTime(500);
  pad.move(1, 90, 60);
  pad.up(1);
  expect(kinds()).toEqual(['press', 'move', 'release']);
  sent = [];
  pad.down(1, 60, 60);
  vi.advanceTimersByTime(500);
  pad.stop();
  pad.stop();
  expect(kinds()).toEqual(['press', 'release']);
});

it('scrolls with two fingers, by whole steps', () => {
  pad.down(1, 60, 60);
  pad.down(2, 120, 60);
  for (let i = 1; i <= 10; i += 1) {
    pad.move(1, 60, 60 + i * 3);
    pad.move(2, 120, 60 + i * 3);
  }
  pad.up(1);
  pad.up(2);
  expect(sent).toEqual([{ t: 'pc', k: 'scroll', dx: 0, dy: -1 }, { t: 'pc', k: 'scroll', dx: 0, dy: -1 }]);
  expect(taps).toEqual([]);
});
