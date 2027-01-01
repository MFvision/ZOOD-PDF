import { describe, expect, it } from 'vitest';
import { fuzzyPick } from './fuzzy';

/**
 * Said in passing, and a setting was changed at once, with a tick (the third
 * judge, 2027-01-01): "do I say yes" and "say it again" set the page order,
 * "As the document *says*" being one of its choices.
 */
describe('a word that is in a choice, and names nothing by itself', () => {
  it('changes no setting', () => {
    for (const words of [
      'do I say yes', 'do I say no', 'say it again', 'say that', 'tell me more', 'one more', 'more please', 'never', 'nothing', 'nothing for me', 'only that', 'none of them', 'do I choose', 'I have a question', 'the whole of it', 'is it real',
      'ten', 'a hundred', 'without it', 'what is under it', 'type it', 'always', 'several', 'the original', 'the current one', 'it took too long',
      'كما هو', 'او لا', 'اكثر', 'كلها', 'ولا شي', 'بدون', 'اختار', 'دايما', 'عندما تقدر', 'خمس دقايق', 'هذا كلام', 'لحالها', 'اسألني', 'مية', 'طويلة',
    ]) {
      const picked = fuzzyPick(words, []);
      expect.soft(picked?.kind === 'setting' && picked.ask.value !== null ? `${words}: ${picked.ask.entry.id}=${picked.ask.value}` : '', words).toBe('');
    }
  });
  it('still tells which, with a word that names the setting', () => {
    for (const [words, to] of [
      ['never talk back', 'talkBack=never'], ['purple', 'accent=purple'], ['الزجاج', 'look=glass'], ['page order as the document says', 'readingDirection=document'], ['tabs at the top', 'tabPosition=top'], ['بنفسجي', 'accent=purple'], ['open in separate windows', 'openIn=windows'],
    ] as const) {
      const picked = fuzzyPick(words, []);
      expect.soft(picked?.kind === 'setting' ? `${picked.ask.entry.id}=${picked.ask.value}` : null, words).toBe(to);
    }
  });
});
