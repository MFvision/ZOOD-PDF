import { describe, expect, it } from 'vitest';
import { CoreClientError } from '../core/client';
import type { ParagraphData } from '../core/types';
import { canMove, keptTo, textFailure, whereIs } from './textBlocks';

const block = (index: number, text: string, x: number, y: number, extra: Partial<ParagraphData> = {}): ParagraphData => ({
  index, text, x, y, width: 100, height: 20, direction: 'ltr', alignment: 'start', fontSize: 12, lineCount: 1, ...extra,
});

describe('which block the person means', () => {
  it('the one with the words, whatever its number has become', () => {
    const list = [block(0, 'Name', 80, 40), block(1, 'Title', 80, 100), block(2, 'Total', 80, 160)];
    expect(whereIs({ text: 'Name', box: { x: 80, y: 600, width: 100, height: 20 } }, list)).toBe(0);
    expect(whereIs({ text: 'Gone', box: { x: 80, y: 40, width: 100, height: 20 } }, list)).toBeNull();
  });

  it('of several with the same words, the nearest: a form says "Date" in many places', () => {
    const list = [block(0, 'Date', 80, 100), block(1, 'Date', 400, 100), block(2, 'Date', 80, 700)];
    expect(whereIs({ text: 'Date', box: { x: 390, y: 110, width: 100, height: 20 } }, list)).toBe(1);
    expect(whereIs({ text: 'Date', box: { x: 100, y: 650, width: 100, height: 20 } }, list)).toBe(2);
  });
});

describe('how far the lines of a block run', () => {
  it('is what the engine says, and null where they run on into the free room', () => {
    expect(keptTo(block(0, 'a', 0, 0, { run: 240 }))).toBe(240);
    expect(keptTo(block(0, 'a\nb', 0, 0, { run: null, lineCount: 2 }))).toBeNull();
  });

  it('from a core that does not say, several lines keep their width and one runs on', () => {
    expect(keptTo(block(0, 'a b', 0, 0, { lineCount: 2 }))).toBe(100);
    expect(keptTo(block(0, 'a', 0, 0))).toBeNull();
  });
});

describe('words that cannot be moved', () => {
  it('are the ones the engine says so of; a core that does not say means they can', () => {
    expect(canMove(block(0, 'a', 0, 0, { movable: false }))).toBe(false);
    expect(canMove(block(0, 'a', 0, 0, { movable: true }))).toBe(true);
    expect(canMove(block(0, 'a', 0, 0))).toBe(true);
  });

  it('say why when the engine is the one to refuse, and any other failure says what it left', () => {
    expect(textFailure(new CoreClientError('E_PICTURE', 'E_PICTURE: a scan'))).toBe('edit.notMovable');
    // The desktop host hands back the engine's line alone.
    expect(textFailure(new Error('E_PICTURE: a scan'))).toBe('edit.notMovable');
    expect(textFailure(new Error('E_PICTURE: a scan'), 'text.scale')).toBe('edit.notMovable');
    // Taken away they are painted over, and over a photograph that cannot be done.
    expect(textFailure(new CoreClientError('E_PICTURE', 'E_PICTURE: a photograph'), 'text.delete')).toBe('edit.notErasable');
    expect(textFailure(new CoreClientError('E_EDIT', 'E_EDIT: no'), 'text.delete')).toBe('edit.failed');
    expect(textFailure(new CoreClientError('E_EDIT', 'E_EDIT: off the page'))).toBe('edit.failed');
    expect(textFailure('boom')).toBe('edit.failed');
    expect(textFailure(null)).toBe('edit.failed');
  });
});
