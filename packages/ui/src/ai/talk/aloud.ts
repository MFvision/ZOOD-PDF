/**
 * What ZOOD says in a conversation, aloud: each stretch in the voice of its
 * own language, so an English name inside an Arabic question is read by an
 * English voice, and shown just as it is said.
 */
import type { Lang, TKey, TParams } from '../../i18n/messages';
import { languageOf } from '../../ask/plan';
import { onlyLogged } from '../../core/failures';
import { stopSpeaking, talk } from '../../ask/voice';
import { speechEngine } from '../../speech/engines';
import { splitSentences } from '../../speech/sentences';
import { pickVoice } from '../../speech/voices';
import type { Say } from './formTalk';

type T = (key: TKey, params?: TParams) => string;

/** The longest answer about a document read aloud, in characters: about a minute. The rest is on the screen. */
export const MAX_ALOUD = 900;

/** The line as it is shown. */
export const shownText = (say: readonly Say[], t: T): string => say.map((one) => t(one.key, one.params)).join(' ');

/** Stands in for a value while the sentence round it is split. */
const mark = (at: number) => String.fromCharCode(0xe000 + at);

/** The line in stretches, one a voice: words with no letters of their own go with the stretch before them. */
export function spokenPieces(say: readonly Say[], t: T, lang: Lang): string[] {
  const out: { text: string; lang: Lang }[] = [];
  const add = (text: string, own: Lang) => {
    if (!/[\p{L}\p{N}]/u.test(text)) return;
    const last = out.at(-1);
    if (last?.lang === own) last.text = `${last.text} ${text.trim()}`;
    else out.push({ text: text.trim(), lang: own });
  };
  for (const one of say) {
    const values = Object.entries({ ...one.params, ...one.spoken }).map(([, value]) => String(value));
    const params = Object.fromEntries(Object.keys({ ...one.params, ...one.spoken }).map((name, at) => [name, mark(at)]));
    for (const piece of t(one.key, params).split(/([\ue000-\ue00f])/)) {
      const at = piece.length === 1 ? piece.charCodeAt(0) - 0xe000 : -1;
      const value = at >= 0 && at < values.length ? values[at]! : null;
      if (value === null) add(piece, lang);
      else add(value, /\p{L}/u.test(value) ? languageOf(value) : lang);
    }
  }
  return out.map((piece) => piece.text);
}

/** The start of a long answer, whole sentences of it, and whether there is more. */
export function firstPart(text: string): { text: string; more: boolean } {
  if (text.length <= MAX_ALOUD) return { text, more: false };
  let out = '';
  for (const sentence of splitSentences(text)) {
    if (out && out.length + sentence.text.length > MAX_ALOUD) break;
    out = out ? `${out} ${sentence.text}` : sentence.text.slice(0, MAX_ALOUD);
  }
  return { text: out, more: true };
}

/** Whether this computer can say anything in `lang`. */
export async function hasVoice(lang: Lang): Promise<boolean> {
  try {
    const engine = await speechEngine();
    if (!engine) return false;
    return engine.kind === 'apple' || pickVoice(await engine.voices(), lang, null) !== null;
  } catch (error) {
    // The panel says that the words are only shown.
    onlyLogged('looking for a voice')(error);
    return false;
  }
}

let round = 0;

/** Says the stretches one after the other. Resolves when they have been said, or cut off. */
export async function sayAloud(pieces: readonly string[]): Promise<void> {
  const mine = (round += 1);
  for (const piece of pieces) {
    if (mine !== round) return;
    await talk(piece);
  }
}

/** Quiet, at once. */
export function hush(): void {
  round += 1;
  stopSpeaking();
}
