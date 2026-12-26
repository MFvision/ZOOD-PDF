import { describe, expect, it } from 'vitest';
import { checkRequired } from './requiredFields';

const widget = (name: string, flag: number, value = '', options?: { isSelected?: boolean }[]) => ({ type: 20, field: { name, flag, value, options } });

describe('required fields left empty', () => {
  it('names the required fields with no value, and counts what is filled', () => {
    const check = checkRequired([widget('name', 2, 'Sara'), widget('iban', 2), widget('note', 0), widget('city', 2, '', [{ isSelected: false }])]);
    expect(check).toEqual({ filled: 1, empty: ['iban', 'city'] });
  });

  it('a group of radio buttons is filled when any of them is on, and a tick box when ticked', () => {
    const check = checkRequired([widget('shift', 2, 'Off'), widget('shift', 2, 'Evening'), widget('agree', 2, 'Off')]);
    expect(check).toEqual({ filled: 1, empty: ['agree'] });
  });

  it('a value the author locked is not counted as filling', () => {
    expect(checkRequired([widget('fixed', 1, 'Head office'), widget('iban', 2)])).toEqual({ filled: 0, empty: ['iban'] });
  });

  it('an option chosen fills a list; comments and unnamed widgets are not fields', () => {
    const check = checkRequired([widget('level', 2, '', [{ isSelected: true }]), { type: 9 }, { type: 20, field: { flag: 2 } }]);
    expect(check).toEqual({ filled: 1, empty: [] });
  });
});
