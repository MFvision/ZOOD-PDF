import { describe, expect, it } from 'vitest';
import { dictionaries } from '../i18n/messages';
import { problemWords } from './problems';

describe('what goes wrong, in words for the person', () => {
  it.each([
    ['E_MODEL_MISSING: the on-device model is not downloaded', 'ask.problem.models'],
    ['E_AI: the engine has stopped', 'ask.problem.engine'],
    ['E_AI: cannot load the model: null result from llama cpp', 'ask.problem.noStart'],
    ['E_AI: cannot load the model: failed to allocate buffer', 'ask.problem.memory'],
    ['E_TOO_LONG: the request is 21044 tokens; the window holds 8192 with the reply', 'ask.problem.tooLong'],
    ['E_IO: No space left on device (os error 28)', 'ask.problem.full'],
    ['E_IO: Access is denied. (os error 5)', 'ask.problem.failed'],
    ['E_ASK: no files were selected', 'ask.problem.noFiles'],
    ['E_ASK: ZOOD PDF has no window open', 'ask.problem.editor'],
    ['E_NET: the site answered 503', 'ask.check.web.offline'],
    ["Cannot read properties of null (reading 'ran')", 'ask.problem.failed'],
  ])('%s', (error, message) => {
    const problem = problemWords(new Error(error));
    expect(problem.message).toBe(message);
    expect(problemWords(error)).toEqual(problem);
    for (const language of ['en', 'ar'] as const) for (const key of [problem.message, problem.hint]) if (key) expect(dictionaries[language][key]).not.toMatch(/E_|engine|llama|token|os error/i);
  });
});
