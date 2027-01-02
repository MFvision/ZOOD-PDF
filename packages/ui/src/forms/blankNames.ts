import { labelKey, nearestLabel, readLabel, readsWhole } from '../ai/profile/wallet';
import type { Proposal } from './formTypes';

/**
 * One name for each place on a scan, from the several times its page was
 * read (`findBlanks.ts`). A reading gets some labels right and others wrong
 * by a letter or altogether, and nothing in it says which; set side by side
 * they mostly do:
 *
 * - a reading in which the label names somebody else is believed over all
 *   others: a detail left out costs a moment, somebody else's phone filled
 *   with the person's own may be sent;
 * - then one whose every word is known, the one most readings agree on first.
 *   Two that ask for different details, or one that has a word more, leave
 *   the place `guessed`: what is offered there is shown and not ticked;
 * - then one a single letter away from a label that is known, `guessed` too;
 * - then what most readings agree on, or the cleanest: words of one alphabet.
 */

type Place = Omit<Proposal, 'id' | 'page'>;

const labelOf = (place: Place): string => (place.named === false ? '' : (place.tooltip || place.name).trim());
const isDetail = (label: string): boolean => {
  const reading = readLabel(label, {});
  return reading !== null && reading !== 'other' && reading !== 'unsure';
};

/** Whether every place that is written in has a label with every word known: another reading would add nothing. */
export function understood(places: readonly Place[]): boolean {
  return places.every((place) => place.kind === 'checkbox' || place.kind === 'signature' || (labelOf(place) !== '' && readsWhole(labelOf(place))));
}

/** How much a label looks like words: its letters, less for a word of two alphabets or with digits in it. */
function clean(label: string): number {
  const words = label.split(/\s+/).filter(Boolean);
  const good = words.filter((word) => /\p{L}{2}/u.test(word) && !/\d/.test(word) && !(/[؀-ۿ]/.test(word) && /[a-z]/i.test(word)));
  return words.length === 0 ? 0 : good.length / words.length;
}

/** The first of the largest by `rank`. */
function best<T>(all: readonly T[], rank: (one: T) => number): T | undefined {
  return all.reduce<T | undefined>((top, one) => (top === undefined || rank(one) > rank(top) ? one : top), undefined);
}

function chosen(place: Place, readings: readonly Place[]): Place {
  const named = readings.filter((reading) => labelOf(reading) !== '');
  if (named.length === 0) return readings[0] ?? place;
  const agree = (one: Place) => named.filter((other) => labelKey(labelOf(other)) === labelKey(labelOf(one))).length;

  const other = named.find((one) => readLabel(labelOf(one), {}) === 'other');
  if (other) return other;

  const details = named.filter((one) => isDetail(labelOf(one)));
  const whole = best(details.filter((one) => readsWhole(labelOf(one))), agree);
  // Words this does not know beside one it does: "Contact name".
  const open = named.filter((one) => readLabel(labelOf(one), {}) === 'unsure' && clean(labelOf(one)) === 1);
  if (whole) {
    const asked = new Set(details.map((one) => readLabel(labelOf(one), {})));
    // The two names of one person are one question: an Arabic label and its English.
    const names = [...asked].every((target) => target === 'nameAr' || target === 'nameEn');
    // One reading may have lost the word that says whose: "name" where another read "Contact name".
    const said = labelKey(labelOf(whole));
    const more = open.some((one) => {
      const key = ` ${labelKey(labelOf(one))} `;
      return key.includes(` ${said} `) && key.replace(` ${said} `, ' ').split(' ').some((word) => word.length > 4);
    });
    return (asked.size > 1 && !names) || more ? { ...whole, guessed: true } : whole;
  }
  if (details.length > 0) return { ...best([...open, ...details], (one) => clean(labelOf(one)) * 10 + agree(one))!, guessed: true };

  for (const one of named) {
    const guess = nearestLabel(labelOf(one));
    if (guess) return { ...one, name: guess, tooltip: guess, guessed: true };
  }
  return best(named, (one) => agree(one) * 10 + clean(labelOf(one)))!;
}

/**
 * `places` named after `readings`, each the same places as one reading of the
 * page named them. They are matched by where they stand: a row is listed from
 * the right or from the left, by what was read. No two get the same name, nor one in
 * `taken`: a field's name is what it is filled by.
 */
export function chosenNames(places: readonly Place[], readings: readonly (readonly Place[])[], taken: readonly string[]): Place[] {
  const used = new Set(taken);
  return places.map((place) => {
    const same = readings.flatMap((reading) => reading.find((one) => one.rect.every((side, k) => Math.abs(side - place.rect[k]!) < 1)) ?? []);
    const one = chosen(place, same);
    const base = labelOf(one) || one.name;
    let name = used.has(one.name) || labelOf(one) !== '' ? base : one.name;
    for (let n = 2; used.has(name); n += 1) name = `${base} ${n}`;
    used.add(name);
    return { ...one, name };
  });
}
