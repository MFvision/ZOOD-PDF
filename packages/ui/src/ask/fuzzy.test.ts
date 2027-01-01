import { describe, expect, it } from 'vitest';
import { fuzzyOffers, fuzzyPick } from './fuzzy';
import { settingAsked } from './settingsBook';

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
  // A choice's own name, in a sentence about something else: "my flight was long" put every tool in the sidebar.
  it('changes none when the sentence is about something else', () => {
    for (const words of [
      'my flight was long', 'nothing really', 'my car is red', 'the light is on', 'I like green', 'the book is good', 'I read a book', 'a glass of water', 'blue is nice', 'the sky is blue', 'she wears pink', 'orange juice',
      'the library is closed', 'my library card', 'what a concept', 'I need a glass', 'make a book', 'I bought a purple shirt', 'كاس زجاج', 'البيت اسود', 'برتقالي حلو', 'النظام طايح', 'مجموعات الواتس', 'القوائم المالية جاهزة', 'قميصي أزرق', 'ابي شاي اخضر',
      // A choice's name that is a request of its own: "open documents" had the AI read every open file (the third judge).
      'open documents', 'open documents please', 'all open', 'رجع الملفات', 'اختار بنفسي',
      'open documents from yesterday', 'library', 'المكتبة', 'my library', 'ابي اختار بنفسي', 'ابي نظام يمشي مع الفريق كله', 'ابي نظام يمشي', 'ابي نظام', 'the system', 'I want a green garden', 'ابي فستان اخضر', 'I want a system that works for the whole team',
    ]) {
      const asked = settingAsked(words) ?? null;
      const picked = fuzzyPick(words, []);
      const ask = asked ?? (picked?.kind === 'setting' ? picked.ask : null);
      expect.soft(ask && ask.value !== null ? `${words}: ${ask.entry.id}=${ask.value}` : '', words).toBe('');
    }
    for (const words of ['forget it', 'forget that', 'just forget it', 'hold on', 'drop it']) expect.soft(fuzzyOffers(words, []).length, words).toBe(0);
  });
  it('still finds what the AI reads, when that is named', () => {
    for (const [words, to] of [['what the AI reads: my library', 'aiScope=library'], ['the AI reads open documents', 'aiScope=open'], ['open files as tabs', 'openIn=tabs'], ['open files as separate windows', 'openIn=windows']] as const) {
      const asked = settingAsked(words);
      expect.soft(asked ? `${asked.entry.id}=${asked.value}` : null, words).toBe(to);
    }
  });
  it('and does when the choice is all that was said, or asked for', () => {
    for (const [words, to] of [
      ['light', 'theme=light'], ['red please', 'accent=red'], ['make it green', 'accent=green'], ['أزرق', 'accent=blue'], ['خله اخضر', 'accent=green'], ['I want purple', 'accent=purple'], ['ابي الزجاج', 'look=glass'], ['make it graphite', 'accent=graphite'], ['use pink', 'accent=pink'],
    ] as const) {
      const picked = fuzzyPick(words, []);
      expect.soft(picked?.kind === 'setting' ? `${picked.ask.entry.id}=${picked.ask.value}` : null, words).toBe(to);
    }
  });
});
