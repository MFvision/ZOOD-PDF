import { describe, expect, it } from 'vitest';
import { createFileCopies, sharedStart } from './fileCopies';

const file = (...parts: number[][]) => Uint8Array.from(parts.flat());
const original = Array.from({ length: 1000 }, (_, i) => i % 251);

describe('the copies Undo puts back', () => {
  it('hands back every copy byte for byte, longer or shorter than the one it shares', () => {
    const copies = createFileCopies();
    const states = [file(original, [1, 2, 3]), file(original, [1, 2, 3, 4, 5]), file(original), file(original, [9])];
    const ids = states.map((state) => copies.keep(state).snapshot);
    ids.forEach((id, index) => expect(copies.get(id)).toEqual(states[index]));
  });

  it('counts only what a copy adds to the one it begins as', () => {
    const copies = createFileCopies();
    expect(copies.keep(file(original)).bytes).toBe(1000);
    expect(copies.keep(file(original, [1, 2, 3])).bytes).toBe(3);
    // A file written anew shares nothing: it is kept whole, and the next ones share with it.
    const other = original.map((byte) => byte ^ 255);
    expect(copies.keep(file(other)).bytes).toBe(1000);
    expect(copies.keep(file(other, [7])).bytes).toBe(1);
  });

  it('hands back a buffer of its own: the engine takes over what it is given', () => {
    const copies = createFileCopies();
    const { snapshot } = copies.keep(file(original));
    copies.get(snapshot)!.fill(0);
    expect(copies.get(snapshot)).toEqual(file(original));
  });

  it('puts another file in a copy’s place, and lets go of those no longer named', () => {
    const copies = createFileCopies();
    const a = copies.keep(file(original)).snapshot;
    const b = copies.keep(file(original, [1])).snapshot;
    copies.swap(b, file(original, [2, 2]));
    expect(copies.get(b)).toEqual(file(original, [2, 2]));
    // The one the other was kept against goes: the other is still whole.
    copies.retain(new Set([b]));
    expect(copies.get(a)).toBeNull();
    expect(copies.get(b)).toEqual(file(original, [2, 2]));
    copies.swap(a, file(original));
    expect(copies.get(a), 'let go means let go').toBeNull();
  });

  it('knows where two files part', () => {
    expect(sharedStart(file([1, 2, 3]), file([1, 2, 4]))).toBe(2);
    expect(sharedStart(file([1, 2]), file([1, 2, 4]))).toBe(2);
    expect(sharedStart(file([]), file([1]))).toBe(0);
  });
});
