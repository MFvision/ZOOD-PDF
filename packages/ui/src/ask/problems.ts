import type { TKey } from '../i18n/messages';

/** A failure as the island says it: what happened, and under it what to do where the first line does not say. */
export interface Problem {
  message: TKey;
  hint?: TKey;
}

/**
 * What the host and the engine report, for the person. Theirs are for the
 * log: English in an Arabic card, and words like "tokens" and "null result
 * from llama cpp". One that is not known here is never shown as it came
 * (`uiLog` has it); it gets the plain line and what to try.
 */
const KNOWN: ReadonlyArray<readonly [RegExp, Problem]> = [
  [/E_MODEL_MISSING/, { message: 'ask.problem.models' }],
  [/E_MIC/, { message: 'ask.problem.mic', hint: 'ask.problem.micHint' }],
  [/E_CANCELLED/, { message: 'ask.problem.stopped' }],
  [/E_TIMEOUT/, { message: 'ask.problem.timeout' }],
  [/E_TOO_BIG/, { message: 'ask.problem.tooBig' }],
  [/E_TOO_LONG/, { message: 'ask.problem.tooLong' }],
  [/E_SCREEN/, { message: 'ask.problem.screen' }],
  [/E_ACCESS/, { message: 'ask.problem.access' }],
  [/E_AI_CPU/, { message: 'ai.device.fail.cpu' }],
  [/engine has stopped/i, { message: 'ask.problem.engine' }],
  // Before "cannot load": a model that found no room says both.
  [/out of memory|out of bounds|failed to allocate|unable to allocate|bad_alloc|E_NO_MEMORY|NoKvCacheSlot/i, { message: 'ask.problem.memory' }],
  [/cannot load the (?:model|projector)/i, { message: 'ask.problem.noStart' }],
  [/os error (?:28|39|112)\b|no space left|not enough space/i, { message: 'ask.problem.full' }],
  [/no files were selected|nothing is selected|selection has no folder/, { message: 'ask.problem.noFiles' }],
  [/not there any more|E_IO: not a file/, { message: 'ask.problem.fileGone' }],
  [/has no window open|ZOOD PDF did not answer|editor was closed/, { message: 'ask.problem.editor' }],
  [/E_NET/, { message: 'ask.check.web.offline' }],
];

export function problemWords(error: unknown): Problem {
  const text = error instanceof Error ? error.message : String(error);
  return KNOWN.find(([said]) => said.test(text))?.[1] ?? { message: 'ask.problem.failed', hint: 'ask.problem.tryAgain' };
}

/** Problems that are put right in Settings › AI: a button goes there. */
export const IN_SETTINGS: ReadonlySet<TKey> = new Set<TKey>(['ask.problem.models', 'ask.problem.tooBig', 'ask.problem.noStart']);
