import { describe, expect, it } from 'vitest';
import { linkProblem, linkedAnswers } from './fieldNames';
import type { FieldBox } from './fieldNames';

const [TICK, RADIO, LIST, TEXT] = [2, 3, 5, 6];
const box = (id: string, type: number, value: string, more: Partial<FieldBox> = {}): FieldBox => ({ id, pageIndex: 0, field: { name: id, type, value }, ...more });
const button = (id: string, type: number, exportValue: string, value: string) => box(id, type, value, { exportValue });
const list = (id: string, ...on: string[]): FieldBox => ({
  id,
  pageIndex: 0,
  field: { name: id, type: LIST, value: on[0] ?? '', options: ['A', 'B', 'C'].map((label) => ({ label, isSelected: on.includes(label) })) },
});
const values = (boxes: FieldBox[]) => boxes.map((one) => one.field.value);

describe('which fields can be one', () => {
  it('ticks that stand for the same answer, not ones that would put each other out', () => {
    expect(linkProblem([button('a', TICK, 'Yes', 'Off')], [button('b', TICK, 'Yes', 'Yes')])).toBeNull();
    expect(linkProblem([button('a', TICK, 'Yes', 'Off')], [button('b', TICK, 'On', 'Off')])).toBe('otherTicks');
  });
  it('radio buttons that stand for different answers, not ones that would light together', () => {
    expect(linkProblem([button('a', RADIO, 'red', 'Off')], [button('b', RADIO, 'cash', 'Off')])).toBeNull();
    expect(linkProblem([button('a', RADIO, 'cash', 'Off')], [button('b', RADIO, 'cash', 'Off')])).toBe('sameButtons');
  });
  it('any two of words', () => expect(linkProblem([box('a', TEXT, 'x')], [box('b', TEXT, 'y')])).toBeNull());
});

describe('the answer two fields hold once linked', () => {
  it('is that of the field joined, or this one’s when that is empty', () => {
    const [mine, theirs, empty] = [box('a', TEXT, 'Riyadh'), box('b', TEXT, 'Jeddah'), box('b', TEXT, '')];
    expect(values(linkedAnswers([mine, theirs], [mine], [theirs]))).toEqual(['Jeddah', 'Jeddah']);
    expect(values(linkedAnswers([mine, empty], [mine], [empty]))).toEqual(['Riyadh', 'Riyadh']);
  });
  it('is every tick on, or the one button that is chosen', () => {
    const ticks = [button('a', TICK, 'Yes', 'Off'), button('b', TICK, 'Yes', 'Yes')];
    expect(values(linkedAnswers(ticks, [ticks[0]!], [ticks[1]!]))).toEqual(['Yes', 'Yes']);
    const buttons = [button('a', RADIO, 'red', 'red'), button('b', RADIO, 'cash', 'card'), button('c', RADIO, 'card', 'card')];
    expect(values(linkedAnswers(buttons, [buttons[0]!], buttons.slice(1)))).toEqual(['Off', 'Off', 'card']);
    const none = [button('a', RADIO, 'red', 'red'), button('b', RADIO, 'cash', 'Off')];
    expect(values(linkedAnswers(none, [none[0]!], [none[1]!]))).toEqual(['red', 'Off']);
  });
  it('is all that was chosen in a list', () => {
    const [mine, theirs] = [list('a', 'C'), list('b', 'A', 'B')];
    const chosen = linkedAnswers([mine, theirs], [mine], [theirs]).map((one) => one.field.options!.filter((option) => option.isSelected).map((option) => option.label));
    expect(chosen).toEqual([['A', 'B'], ['A', 'B']]);
  });
});
