import { normalize } from '../ai/chat/commands';

/**
 * The language words are to be in, and whether what a model wrote is in it.
 *
 * The lighter model slips: «اكتب رسالة اعتذار قصيرة عن التأخير» was written
 * in English and pasted into the document, and "translate to Arabic: the
 * meeting moved to Monday" came back as it went in (the real model,
 * 2027-01-01). Only the letters are looked at, Arabic or Latin: they are
 * what can be told for certain.
 */

export type Language = 'ar' | 'en';

const ARABIC_LETTER = /[ء-ي]/g;
const LATIN_LETTER = /[A-Za-z]/g;

const AR = '(?:ال)?عرب(?:ي|يه)';
const EN = '(?:ال)?ان(?:جليزي|قليزي|كليزي|جلش|قلش)(?:ه)?';
/** What is asked for in a language: written, said or put into it. */
const PUTS_EN = /\b(?:translate|write|rewrite|draft|compose|reply|respond|answer|say|summari[sz]e|explain|put|turn|convert|type|give|make)\b/;
const PUTS_AR = /(?:^| )(?:و|ت|ا)?(?:ترجم|اكتب|كتب|صيغ|صغ|رد|جاوب|قل|قول|لخص|اشرح|حول|عطني|اعطني|سو|سوي|جهز)(?:ه|ها|لي|ي|لنا)?(?= |$)/;
const INTO_EN = /\b(?:to|into|in) (?:an? |the |plain |simple |formal |good |proper |modern |standard )*(arabic|english)\b(?! (?:contract|document|file|letter|email|text|version|class|teacher|team|speakers?)\b)/;
const INTO_AR = new RegExp(`(?:^| )(?:الي |لل|ل|ب|ال(?=ل))(?:(?:ال)?لغه )?(?:(${AR})|(${EN}))(?= |$)`);
/** Another language, or something written in one: the answer may be in it. */
const OTHER =
  /\b(?:arabic|english|french|spanish|german|urdu|hindi|turkish|translate|translation|formula|code|command|email address|link|url)\b|(?:انجليزي|انقليزي|انكليزي|الانجليزيه|عربي|العربيه|فرنسي|اردو|ترجم|ترجمه|معادله|كود|رابط)/;
/** "Can you translate to Arabic?": asked of ZOOD, with nothing to translate. */
const ONLY_ASKS = /^(?:can|could|do|does|is|are|will|would|هل|تقدر|ممكن|تعرف) [^:"«“]*[?؟]\s*$/i;
const A_THING = /\b(?:this|that|it|these|below|above)\b|(?:^| )(?:هذا|هذه|هذي|النص|الرساله|الايميل)(?= |$)/;

/** The language the request names for what is to be written, where it names Arabic or English. */
export function languageAsked(asked: string): Language | null {
  // What is quoted, or comes after a colon, is what is to be put into it, and may name a language itself.
  const whole = normalize(asked.replace(/["«“][^"»”]*["»”]/g, ' ').split(/[:\n]/)[0] ?? '');
  if (ONLY_ASKS.test(asked.trim()) && whole.split(' ').length <= 6 && !A_THING.test(whole)) return null;
  if (PUTS_EN.test(whole)) {
    const into = whole.match(INTO_EN)?.[1];
    if (into) return into === 'arabic' ? 'ar' : 'en';
  }
  if (PUTS_AR.test(whole)) {
    const into = whole.match(INTO_AR);
    if (into) return into[1] ? 'ar' : 'en';
  }
  return null;
}

const TRANSLATES = /\btranslat|(?:^| )(?:و|ت|ا)?ترجم|\bhow (?:do|would) (?:you|i|we) say\b/;

/** What is to be translated and into which language: the words given after a colon or in quotation marks, or none when it is what the window holds. */
export function translationAsked(asked: string): { into: Language; text: string } | null {
  const into = languageAsked(asked);
  if (!into || !TRANSLATES.test(normalize(asked))) return null;
  const text = asked.match(/["«“]([^"»”]+)["»”]/)?.[1] ?? asked.match(/[:\n]([\s\S]+)$/)?.[1] ?? '';
  return { into, text: text.trim() };
}

/** How many letters of each alphabet the words hold. */
function letters(text: string): { arabic: number; latin: number } {
  return { arabic: text.match(ARABIC_LETTER)?.length ?? 0, latin: text.match(LATIN_LETTER)?.length ?? 0 };
}

/** The share of Arabic letters in `text`: which of two answers is nearer the language it was to be in. */
export function arabicShare(text: string): number {
  const { arabic, latin } = letters(text);
  return arabic + latin === 0 ? 0 : arabic / (arabic + latin);
}

/** Whether `text` is in the other alphabet than `language`'s, once it holds `least` letters. */
function otherLetters(text: string, language: Language, least: number): boolean {
  const { arabic, latin } = letters(text);
  if (arabic + latin < least) return false;
  const share = arabic / (arabic + latin);
  return language === 'ar' ? share < 0.15 : share > 0.6;
}

/** The same for a language asked for by name: hardly a letter of it is there. «ترجمة "شكرًا" هي "Thank you"» is an answer, in two languages. */
function without(text: string, language: Language): boolean {
  const { arabic, latin } = letters(text);
  return arabic + latin >= 4 && (language === 'ar' ? arabic : latin) < 0.15 * (arabic + latin);
}

/**
 * The language an answer was to be in and is not; null when it is, or when
 * nobody can tell. A few words say little about it (a name, a shortcut, a
 * number), unless a language was asked for by name.
 */
export function wrongLanguage(written: string, asked: string, language: Language): Language | null {
  const named = languageAsked(asked);
  if (named) return without(written, named) ? named : null;
  if (OTHER.test(normalize(asked))) return null;
  return otherLetters(written, language, 80) ? language : null;
}

const POINTS = /\b(?:this|that|it|these|reply|respond|answer|above)\b|(?:^| )(?:هذا|هذه|هذي|ذا|رد|ردلي|جاوب|عليه|عليها|عليهم|النص|الرساله|الايميل|الكلام|(?:صحح|اختصر|عدل|رتب|حسن|كمل|لخص|صيغ)(?:ه|ها)?)(?= |$)/;

/**
 * The same for words that are to be pasted where the person writes, which
 * need fewer letters to tell: they are a text, not a name. A reply, or a
 * change to what is in the window (`window`), is in the window's language
 * whatever it was asked in, and words the person gave are theirs.
 */
export function writtenInAnother(written: string, asked: string, language: Language, window: string): Language | null {
  const named = languageAsked(asked);
  if (named) return without(written, named) ? named : null;
  if (OTHER.test(normalize(asked)) || !otherLetters(written, language, 16)) return null;
  if (POINTS.test(normalize(asked)) && otherLetters(window, language, 20)) return null;
  const given = new Set(normalize(asked).split(/[^\p{L}\p{N}]+/u));
  const words = normalize(written).split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 1 && otherLetters(word, language, 2));
  return words.filter((word) => given.has(word)).length * 2 >= Math.max(1, words.length) ? null : language;
}
