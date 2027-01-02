import { describe, expect, it } from 'vitest';
import { followable, Places } from './linkJumps';

const link = (commitState?: string, target: unknown = { type: 'destination' }) => ({
  object: { id: 'a', type: 2, pageIndex: 0, target },
  ...(commitState ? { commitState } : {}),
});

describe('a click on a link', () => {
  it('follows a link that is in the file', () => {
    expect(followable([link('synced')], false)).not.toBeNull();
    expect(followable([link()], false)).not.toBeNull();
  });

  it('selects, as before, a link just drawn or changed, a link with nowhere to go, anything else, and anything while a tool is in hand', () => {
    expect(followable([link('new')], false)).toBeNull();
    expect(followable([link('dirty')], false)).toBeNull();
    expect(followable([link('synced', null)], false)).toBeNull();
    expect(followable([{ object: { id: 'b', type: 9, pageIndex: 0, target: {} }, commitState: 'synced' }], false)).toBeNull();
    expect(followable([link('synced'), link('synced')], false)).toBeNull();
    expect(followable([link('synced')], true)).toBeNull();
    expect(followable([], false)).toBeNull();
  });
});

describe('the places jumped from', () => {
  it('go back and forward again', () => {
    const places = new Places();
    places.jumped(1, 5);
    places.jumped(5, 12);
    expect(places.goBack(12)).toBe(5);
    expect(places.goBack(5)).toBe(1);
    expect(places.goBack(1)).toBeNull();
    expect(places.goForward(1)).toBe(5);
    expect(places.goForward(5)).toBe(12);
    expect(places.goForward(12)).toBeNull();
  });

  it('do not keep reading on to the next page', () => {
    const places = new Places();
    places.jumped(3, 4);
    places.jumped(4, 3);
    places.jumped(3, 3);
    expect(places.goBack(3)).toBeNull();
  });

  it('forget the way forward after a new jump, and are forgotten with the file', () => {
    const places = new Places();
    places.jumped(1, 5);
    expect(places.goBack(5)).toBe(1);
    places.jumped(1, 9);
    expect(places.goForward(9)).toBeNull();
    expect(places.goBack(9)).toBe(1);
    places.jumped(1, 7);
    places.clear();
    expect(places.goBack(7)).toBeNull();
  });

  it('keep the last fifty', () => {
    const places = new Places();
    for (let page = 1; page <= 120; page += 2) places.jumped(page, page + 2);
    let back = 0;
    let at = 121;
    for (;;) {
      const to = places.goBack(at);
      if (to === null) break;
      at = to;
      back += 1;
    }
    expect(back).toBe(50);
  });
});
