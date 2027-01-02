import { normalize } from '../ai/chat/commands';
import type { TKey } from '../i18n/messages';
import type { BookStep } from './book';
import { settingEntry } from './settingsBook';

/**
 * What a step of ZOOD's own takes away, and the words for it.
 *
 * The rule (2026-12-31): whatever resets, deletes or clears in ZOOD, asked
 * for by chat or by voice, first says exactly what it will do and waits for a
 * yes. A sentence can be misheard or misread, and "reset my phone" was once
 * taken for ZOOD's own settings. Two ways keep it:
 *
 * - Settings' own buttons that empty or reset (`leftToThePerson`) are never
 *   pressed from here: Settings opens at the button, what it does is said,
 *   and the button asks once more when the person presses it.
 * - A choice that keeps less than now, and a form made final (`takesAway`),
 *   are said first and done after a yes. A command's name that says it
 *   removes something asks as well (`asksFirst`, `guide.ts`'s `risky`).
 */

/** How many of each are kept now: a choice that keeps fewer loses the rest. */
export interface KeptNow {
  versions: number;
  recentLimit: number;
  undoSteps: number;
}

const KEEPS_FEWER: Readonly<Record<keyof KeptNow, TKey>> = {
  versions: 'ask.away.versions',
  recentLimit: 'ask.away.recentLimit',
  undoSteps: 'ask.away.undoSteps',
};

/** What the step would take away, to be said before it; null when it takes nothing. */
export function takesAway(step: BookStep, now: KeptNow): { key: TKey; vars: { n: string } } | null {
  if (step.id === 'flatten') return { key: 'ask.away.flatten', vars: { n: '' } };
  if (step.id !== 'setting' || !step.value || !Object.hasOwn(KEEPS_FEWER, step.setting ?? '')) return null;
  const which = step.setting as keyof KeptNow;
  if (!(Number(step.value) < now[which])) return null;
  // None kept from now on: the ones there stay, but nothing new can be gone back to.
  if (which === 'versions' && step.value === '0') return { key: 'ask.away.noVersions', vars: { n: '0' } };
  return { key: KEEPS_FEWER[which], vars: { n: step.value } };
}

/** What Settings' button does that only the person presses, as Settings says it; null for every other setting. */
export function leftToThePerson(setting: string): TKey | null {
  return settingEntry(setting)?.empties ?? null;
}

/** Whether a setting is asked to be shown ("open the theme setting", «وين إعداد اللغة»), and not to be changed. */
export function asksToSee(words: string): boolean {
  return /^(?:(?:please|can you|could you|لو سمحت|ممكن) )*(?:show|open|where|find|see|view|go to|take me|bring up|what|which|how|و?(?:اعرض|افتح|وين|فين|اين|ورني|وريني|ودني|وديني|اظهر|كيف|وش|ايش|ما هو|ما هي))(?= |$)/u.test(normalize(words));
}
