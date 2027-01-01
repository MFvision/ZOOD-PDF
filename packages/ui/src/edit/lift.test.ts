import { describe, expect, it } from 'vitest';
import type { ParagraphData } from '../core/types';
import { carried, carry, drawnAt, isOver, made, numberIn, placeNow, putBack, refused, setDown, takeAgain, takeAway, takeUp } from './lift';

const block = (index: number, text: string, x: number, y: number): ParagraphData => ({
  index, text, x, y, width: 60, height: 16, direction: 'ltr', alignment: 'start', fontSize: 14, lineCount: 1,
});
const name = block(3, 'Name', 80, 700);

describe('a block of text in the hand', () => {
  it('is carried, let go, and over once the page shows it there', () => {
    let lift = takeUp(name, 4, 'hand');
    lift = carry(carry(lift, [10, -5]), [40, -30]);
    // Each step says how far the hand has come, not how far since the step before.
    expect(placeNow(lift)).toMatchObject({ x: 120, y: 670 });
    expect(carried(lift)).toEqual([40, -30]);

    lift = setDown(lift);
    expect(isOver(lift)).toBe(false);
    lift = made(lift, 5);
    // The page is still the old picture: the place to cover is where it shows the words.
    expect(drawnAt(lift, 4)).toBe(lift);
    expect(lift.drawn).toEqual([0, 0]);
    lift = drawnAt(lift, 5);
    expect(lift.drawn).toEqual([40, -30]);
    expect(isOver(lift)).toBe(true);
  });

  it('goes back to where it was taken up when the person thinks better of it', () => {
    const lift = putBack(carry(takeUp(name, 4, 'hand'), [40, -30]));
    expect(placeNow(lift)).toMatchObject({ x: 80, y: 700 });
    expect(isOver(lift)).toBe(true);
  });

  it('taken up again before the page has caught up, it starts from where it was let go', () => {
    let lift = made(setDown(carry(takeUp(name, 4, 'hand'), [40, -30])), 5);
    lift = carry(takeAgain(lift, 'hand'), [0, -20]);
    expect(placeNow(lift)).toMatchObject({ x: 120, y: 650 });
    // What is asked for is this hold's own move: the engine already has the first.
    expect(carried(lift)).toEqual([0, -20]);
    // The first move is drawn while the second is still in the hand: now that is the place to cover.
    lift = drawnAt(lift, 5);
    expect(lift.drawn).toEqual([40, -30]);
    expect(isOver(lift)).toBe(false);
    // Put back, it goes to where the first move left it, not to where it began.
    expect(placeNow(putBack(lift))).toMatchObject({ x: 120, y: 670 });
    lift = drawnAt(made(setDown(lift), 6), 6);
    expect(isOver(lift)).toBe(true);
    expect(lift.drawn).toEqual([40, -50]);
  });

  it('a page drawn once for two moves shows both', () => {
    let lift = made(setDown(carry(takeUp(name, 4, 'keys'), [1, 0])), 5);
    lift = made(setDown(carry(takeAgain(lift, 'keys'), [1, 0])), 6);
    expect(isOver(drawnAt(lift, 6))).toBe(true);
    expect(drawnAt(lift, 6).drawn).toEqual([2, 0]);
  });

  it('a move the engine refuses leaves the words where they were', () => {
    const lift = refused(setDown(carry(takeUp(name, 4, 'hand'), [40, -30])));
    expect(placeNow(lift)).toMatchObject({ x: 80, y: 700 });
    expect(isOver(lift)).toBe(true);
  });

  it('a refusal while the words are in the hand again does not take them out of it', () => {
    let lift = setDown(carry(takeUp(name, 4, 'hand'), [40, -30]));
    lift = refused(carry(takeAgain(lift, 'hand'), [5, 5]));
    expect(lift.held).toBe('hand');
    expect(placeNow(lift)).toMatchObject({ x: 125, y: 675 });
    // All of the way from where they really are is now this hold's to ask for.
    expect(carried(lift)).toEqual([45, -25]);
  });

  it('deleted, it is over when the page is drawn without it, and back if that could not be done', () => {
    const lift = takeAway(takeUp(name, 4, 'keys'));
    expect(lift).toMatchObject({ gone: true, held: null });
    expect(isOver(drawnAt(made(lift, 5), 5))).toBe(true);
    expect(refused(lift)).toMatchObject({ gone: false });
  });
});

describe('its number in the page\'s list', () => {
  const others = [block(0, 'Title', 80, 40), block(1, 'Total', 80, 400)];
  it('is the one it had in the list it was taken from, and is found by its words in a later one', () => {
    let lift = made(setDown(carry(takeUp(name, 4, 'hand'), [0, -680])), 5);
    expect(numberIn(lift, [...others, name], 4)).toBe(3);
    // Moved to the top of the page it is listed first.
    const later = [block(0, 'Name', 80, 20), block(1, 'Title', 80, 40), block(2, 'Total', 80, 400)];
    expect(numberIn(lift, later, 5)).toBe(0);
    // Still so when it is in the hand again.
    lift = carry(takeAgain(lift, 'hand'), [0, 500]);
    expect(numberIn(lift, later, 5)).toBe(0);
  });

  it('of two blocks with the same words it is the one that was moved', () => {
    const lift = made(setDown(carry(takeUp(name, 4, 'hand'), [0, -300])), 5);
    const list = [block(0, 'Name', 80, 40), block(1, 'Name', 80, 400)];
    expect(numberIn(lift, list, 5)).toBe(1);
  });

  it('is none once the words are not there any more', () => {
    expect(numberIn(made(takeAway(takeUp(name, 4, 'keys')), 5), others, 5)).toBeNull();
  });
});
