import { describe, expect, it } from 'vitest';
import { labelKey, targetFor } from '../ai/profile/wallet';
import { normalize } from '../ai/chat/commands';
import { pickByWords } from '../ask/choices';
import { EXACT, comparisonKey } from '../compare/normalize';
import { searchable } from '../settings/SettingsWindow';
import { foldForSearch } from '../shell/workbench';
import { fold } from '../support/search';

/**
 * A file can store ؤ, ئ, أ, إ and آ as the bare letter and a hamza or madda
 * after it. It looks the same on the page, so wherever words are compared the
 * two are the same word: the same rule as the engine's
 * (`join_two_part_letters` in `warraq-text/src/normalize.rs`).
 */
const PAIRS: readonly (readonly [one: string, two: string])[] = [
  ['شؤون', 'شو\u0654ون'],
  ['رئيس', 'ري\u0654يس'],
  // on the yaa without dots, which no canonical form joins
  ['رئيس', 'رى\u0654يس'],
  ['شاطئ', 'شاطی\u0654'],
  ['أحمد', 'ا\u0654حمد'],
  ['إدارة', 'ا\u0655دارة'],
  ['آخر', 'ا\u0653خر'],
  // the vowel before the hamza
  ['مُؤسسة', 'مُو\u064E\u0654سسة'],
];

const FOLDS: readonly (readonly [name: string, fold: (text: string) => string])[] = [
  ['My details labels', labelKey],
  ['commands', normalize],
  ['the Settings search', searchable],
  ['the tools search', foldForSearch],
  ['the Help search', fold],
  ['Compare', (text) => comparisonKey(text, { ignoreMarks: true, unifyLetters: false })],
];

describe('a letter stored as two characters', () => {
  it.each(FOLDS)('is the same letter in %s', (_, key) => {
    for (const [one, two] of PAIRS) expect(key(two), `${one} as ${[...two].length} characters`).toBe(key(one));
  });

  it('is the same letter to Compare with no option on, where the vowels count', () => {
    for (const [one, two] of PAIRS.slice(0, -1)) expect(comparisonKey(two, EXACT)).toBe(comparisonKey(one, EXACT));
  });

  it('still names another person in a form, so their name is not filled with yours', () => {
    for (const label of ['اسم الرئيس المباشر', 'اسم المسؤول']) {
      const two = label.replace('ئ', 'ى\u0654').replace('ؤ', 'و\u0654');
      expect(two).not.toBe(label);
      expect(targetFor(two, {})).toBe(targetFor(label, {}));
    }
  });

  it('is the same name when a file is chosen by its name', () => {
    // A Mac hands over file names with their letters in two.
    expect(pickByWords('شؤون الموظفين', ['عقد الايجار', 'شو\u0654ون الموظفين'])).toBe(1);
  });
});
