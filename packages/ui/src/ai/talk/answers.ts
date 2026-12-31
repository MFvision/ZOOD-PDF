/**
 * What a spoken answer means, in Arabic and in English: yes or no, a word to
 * the conversation itself ("skip", «ارجع»), a number said digit by digit or
 * as a number, an e-mail address said with "at" and "dot", a date, or one of
 * a list's choices.
 *
 * No model is asked: a model guesses, and a guess ends up in a form. What
 * cannot be read here is answered null, and the person is asked again or
 * types it. What was read is said back before it is written
 * (`formTalk.ts`), so a misheard digit is caught by the person.
 *
 * The words come from a microphone or a keyboard and are cut to `MAX_SAID`.
 */
import { isEmail, latinDigits } from '../profile/learn';
import { labelKey } from '../profile/wallet';

/** The longest answer read, in characters: a paragraph is not a form's answer. */
export const MAX_SAID = 400;

export type Word = 'yes' | 'no' | 'skip' | 'back' | 'repeat' | 'stop' | 'undo';

const SETS: Record<Word, readonly string[]> = {
  yes: [
    'yes', 'yeah', 'yea', 'yep', 'yup', 'yes please', 'yes it is', 'yes that s right', 'yes correct', 'yes that is correct', 'correct', 'that s correct', 'that is correct', 'right', 'that s right', 'that is right', 'exactly', 'sure', 'ok', 'okay', 'true', 'tick it', 'yes tick it', 'write it',
    // English said in the middle of Arabic, as the hearing model writes it.
    'يس', 'اوكيه', 'اوكى',
    'نعم', 'ايوه', 'ايوا', 'ايه', 'اي', 'اي نعم', 'ايه نعم', 'نعم صحيح', 'نعم صح', 'ايوه صح', 'ايه صح', 'صح', 'صحيح', 'اكيد', 'تمام', 'مضبوط', 'بالضبط', 'طيب', 'اوكي', 'اوك', 'نعم اكتبه', 'اكتبه', 'علمها', 'اجل', 'بلي',
  ],
  no: [
    'no', 'nope', 'nah', 'no thanks', 'no thank you', 'no it s not', 'no it isn t', 'not right', 'that s wrong', 'that s not right', 'that s not correct', 'no that s wrong', 'no that s not right', 'wrong', 'incorrect', 'no wrong', 'not correct', 'false', 'that is wrong', 'that is not right', 'that is not correct', 'it is wrong', 'it is not', 'no that is wrong', 'no that is not right', 'no that is not correct', 'no it is wrong', 'no it is not',
    'نو',
    'لا', 'لا لا', 'لا شكرا', 'لا غلط', 'غلط', 'خطا', 'لا خطا', 'مو صح', 'مو صحيح', 'لا مو صح', 'لا مو صحيح', 'ليس صحيحا', 'غير صحيح', 'لا غير صحيح', 'كلا', 'مب صحيح',
  ],
  skip: [
    'skip', 'skip it', 'skip this', 'skip that', 'skip this one', 'next', 'next one', 'next question', 'pass', 'leave it', 'leave it empty', 'leave it blank', 'leave this empty', 'leave this blank', 'leave empty', 'i don t know', 'don t know', 'i don t have it', 'i don t have one', 'not now',
    'تخطي', 'تخطيه', 'تخطيها', 'تخط', 'تجاوز', 'تجاوزه', 'تجاوزها', 'التالي', 'اللي بعده', 'اللي بعدها', 'السؤال التالي', 'اتركه', 'اتركها', 'اتركه فارغ', 'اتركه فارغا', 'خله فاضي', 'خليه فاضي', 'خلها فاضيه', 'اتركه فاضي', 'ما اعرف', 'لا اعرف', 'ما ادري', 'لا ادري', 'مدري', 'ما عندي', 'ليس لدي', 'مو الحين', 'بعدين',
  ],
  back: [
    'back', 'go back', 'previous', 'previous one', 'previous question', 'the previous one', 'the one before',
    'ارجع', 'ارجع للي قبل', 'رجوع', 'السابق', 'السؤال السابق', 'اللي قبل', 'اللي قبله', 'اللي قبلها',
  ],
  repeat: [
    'repeat', 'repeat it', 'repeat that', 'repeat the question', 'again', 'say it again', 'say that again', 'pardon', 'sorry', 'what', 'what did you say', 'what was that', 'come again',
    'اعد', 'اعده', 'اعد السؤال', 'عيد', 'عيده', 'عيد السؤال', 'كرر', 'كرره', 'مره ثانيه', 'مره اخري', 'وش قلت', 'ايش قلت', 'ماذا قلت', 'ايش', 'وش',
  ],
  stop: [
    'stop', 'stop it', 'stop now', 'stop here', 'finish', 'finished', 'i m done', 'done', 'that s all', 'that s it', 'enough', 'that s enough', 'cancel', 'quit', 'end', 'exit', 'never mind',
    'وقف', 'توقف', 'قف', 'خلاص', 'بس', 'بس كذا', 'خلصت', 'خلصنا', 'انتهينا', 'انتهيت', 'يكفي', 'كفايه', 'كفي', 'الغ', 'الغي', 'الغاء', 'انه',
  ],
  undo: [
    'undo', 'undo it', 'undo that', 'take it back', 'take that back', 'delete that', 'remove that',
    'تراجع', 'تراجع عنه', 'امسحه', 'امسحها', 'احذفه', 'احذفها', 'شيله', 'شيلها',
  ],
};
const WORDS = new Map<string, Word>((Object.entries(SETS) as [Word, readonly string[]][]).flatMap(([word, said]) => said.map((one) => [one, word] as const)));

/** The answer as it was heard, cut to size and without the full stop the hearing model ends it with. */
export const tidied = (words: string): string =>
  words
    .slice(0, MAX_SAID)
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\s.،,؛;!؟?]+$/u, '')
    .replace(/^[\s.،,؛;:]+/u, '');

/** "Zood, …", «يا زود …», "please", "um": said around an answer, never a part of it. */
const around = (key: string): string =>
  key
    .replace(/^(?:(?:um+|uh+|er+|hmm+|well|hey|zood|يا زود|زود|طيب يعني|يعني|اممم*|ااا*) )+/, '')
    .replace(/(?: (?:please|thanks|thank you|zood|لو سمحت|من فضلك|شكرا|يا زود|زود))+$/, '')
    .trim();

/** The one word the whole answer comes to, or null: "stop" is one, "Stop Street 5" is not. */
export function wordIn(words: string): Word | null {
  const key = around(labelKey(tidied(words)));
  return WORDS.get(key) ?? null;
}

/**
 * The answer to "is that right?": yes, no, or no with what it should be
 * ("No, it's 0501234567"). Null when it is neither.
 */
export function confirmation(words: string): { yes: true } | { yes: false; instead: string } | null {
  const said = tidied(words);
  const word = wordIn(said);
  if (word === 'yes') return { yes: true };
  if (word === 'no') return { yes: false, instead: '' };
  const no = /^(?:no|nope|nah|wrong|لا|غلط|كلا|خطأ)(?:[\s,،.:;-]+)(.+)$/isu.exec(said);
  if (no?.[1]) return { yes: false, instead: no[1].trim() };
  return null;
}

/* -------------------------------------------------------------- lead-ins */

const LEADS: readonly RegExp[] = [
  /^(?:um+|uh+|er+|well|so|okay|ok|اممم*|يعني|طيب)[\s,،]+/iu,
  /^(?:my|the|his|her|our|their)\s+(?:[\p{L}'-]+\s+){1,4}(?:is|are)\s+/iu,
  /^(?:it['’]?s|it\s+is|that['’]?s|that\s+is|this\s+is|i\s+am|i['’]m|i\s+live\s+in|i\s+work\s+(?:at|for|as)|(?:please\s+)?(?:put|write|enter|type|say))\s+/iu,
  /^(?:اسمي|رقمي|جوالي|هويتي|إقامتي|اقامتي|إيميلي|ايميلي|بريدي|عنواني|آيباني|ايباني|وظيفتي|جنسيتي|شركتي|مدينتي)(?:\s+(?:الكامل|الإلكتروني|الالكتروني|الوطني|الوظيفي))?(?:\s+(?:هو|هي))?\s+/u,
  /^(?:رقم|اسم|تاريخ|عنوان)\s+[\p{L}]+(?:ي|ه|ها)\s+(?:هو|هي)?\s*/u,
  /^(?:هو|هي|أنا|انا|اكتب|اكتبي|حط|حطي|خله|خليه)\s+/u,
];

/** The answer without what people say before one: "my name is", «رقم جوالي». Never nothing. */
export function withoutLead(words: string): string {
  let said = tidied(words);
  for (const lead of LEADS) {
    const rest = tidied(said.replace(lead, ''));
    if (rest) said = rest;
  }
  return said;
}

/* --------------------------------------------------------------- numbers */

const EN_UNITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const EN_TEENS = ['ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const EN_TENS = ['twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

type Item =
  | { k: 'num'; v: number; joins: boolean; ar: boolean }
  | { k: 'digits'; text: string }
  | { k: 'times'; by: 100 | 1000; joins: boolean }
  | { k: 'repeat'; n: number }
  | { k: 'plus' }
  | { k: 'point' }
  | { k: 'and' }
  | { k: 'filler' };

const NUMBER_WORDS = new Map<string, Omit<Extract<Item, { k: 'num' }>, 'joins'> | { k: 'times'; by: 100 | 1000 }>();
const num = (v: number, words: string, ar = true) => {
  for (const word of words.split(' ')) NUMBER_WORDS.set(word, { k: 'num', v, ar });
};
EN_UNITS.forEach((word, v) => num(v, word, false));
num(0, 'oh o nought', false);
num(4, 'for', false);
num(40, 'fourty', false);
EN_TEENS.forEach((word, at) => num(10 + at, word, false));
EN_TENS.forEach((word, at) => num(20 + at * 10, word, false));
num(0, 'صفر');
num(1, 'واحد واحده وحده');
num(2, 'اثنين اثنان ثنين اتنين اثنتين');
num(3, 'ثلاثه ثلاث تلاته');
num(4, 'اربعه اربع');
num(5, 'خمسه خمس');
num(6, 'سته ست');
num(7, 'سبعه سبع');
num(8, 'ثمانيه ثمان ثماني تمانيه');
num(9, 'تسعه تسع');
num(10, 'عشره عشر');
num(11, 'احدعش حدعش احدعشر');
num(12, 'اثنعش اثنعشر ثنعش');
num(13, 'ثلاثطعش ثلطعش ثلاثتعش');
num(14, 'اربعطعش اربعتعش');
num(15, 'خمسطعش خمستعش');
num(16, 'سطعش ستعش');
num(17, 'سبعطعش سبعتعش');
num(18, 'ثمنطعش ثمانتعش');
num(19, 'تسعطعش تسعتعش');
num(20, 'عشرين عشرون');
num(30, 'ثلاثين ثلاثون');
num(40, 'اربعين اربعون');
num(50, 'خمسين خمسون');
num(60, 'ستين ستون');
num(70, 'سبعين سبعون');
num(80, 'ثمانين ثمانون');
num(90, 'تسعين تسعون');
num(200, 'ميتين مئتين مائتين مئتان مائتان');
[3, 4, 5, 6, 7, 8, 9].forEach((v, at) => {
  const stem = ['ثلاث', 'اربع', 'خمس', 'ست', 'سبع', 'ثمان', 'تسع'][at]!;
  num(v * 100, ['ميه', 'مئه', 'مائه', 'مايه'].map((end) => stem + end).join(' '));
});
num(2000, 'الفين الفان');
for (const word of ['hundred', 'ميه', 'مئه', 'مائه', 'مايه']) NUMBER_WORDS.set(word, { k: 'times', by: 100 });
for (const word of ['thousand', 'الف', 'الفا', 'الاف']) NUMBER_WORDS.set(word, { k: 'times', by: 1000 });

const FILLERS = new Set([
  'the', 'number', 'is', 'it', 's', 'its', 'then', 'um', 'uh', 'er', 'a', 'dash', 'hyphen', 'space', 'رقم', 'الرقم', 'هو', 'هي', 'ثم', 'بعدين', 'بعدها', 'شرطه', 'داش', 'مسافه', 'يعني',
]);
const UNITS_OF_MONEY = new Set(['riyal', 'riyals', 'rial', 'rials', 'real', 'reals', 'reels', 'sar', 'sr', 'dollar', 'dollars', 'usd', 'percent', 'ريال', 'ريالات', 'سعودي', 'ر', 'دولار', 'بالميه', 'years', 'year', 'old', 'سنه', 'سنوات']);
/** «و» before a number joins it to the one before: «خمسة وعشرين» is 25, «خمسة عشرين» is 5 and 20. */
const EN_AND = 'and';

/** One word of a number, or null when it is no part of one. */
function itemOf(word: string, money: boolean): Item | null {
  if (/^\d+$/.test(word)) return { k: 'digits', text: word };
  const known = NUMBER_WORDS.get(word);
  if (known) return { ...known, joins: false } as Item;
  if (word === EN_AND || word === 'و') return { k: 'and' };
  if (word === '+' || word === 'plus' || word === 'زائد' || word === 'بلس') return { k: 'plus' };
  if (word === 'double' || word === 'دبل') return { k: 'repeat', n: 2 };
  if (word === 'triple' || word === 'تربل') return { k: 'repeat', n: 3 };
  if (money && (word === '.' || word === 'point' || word === 'فاصله')) return { k: 'point' };
  if (FILLERS.has(word) || (money && UNITS_OF_MONEY.has(word))) return { k: 'filler' };
  if (word.startsWith('و') && word.length > 2) {
    const joined = NUMBER_WORDS.get(word.slice(1));
    if (joined) return { ...joined, joins: true } as Item;
  }
  return null;
}

/** The words of an answer as numbers are looked up: Latin digits, one form of each Arabic letter. */
function numberWords(words: string, money: boolean): string[] {
  let text = latinDigits(words).toLowerCase();
  if (money) text = text.replace(/(\d)[,٬](?=\d{3}(?:\D|$))/g, '$1').replace(/(\d)[.٫](?=\d)/g, '$1 . ');
  return text
    .replace(/\+/g, ' + ')
    .replace(/[ً-ٰٟـ]/g, '')
    .replace(/[إأآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(money ? /[^\p{L}\p{N}+.]+/gu : /[^\p{L}\p{N}+]+/gu, ' ')
    .replace(/(\p{L})(\d)|(\d)(\p{L})/gu, '$1$3 $2$4')
    // «احد عشر», «اثنا عشر», «خمسة عشر»: one number in two words.
    .replace(/(^| )(?:احدي?|حدا) عشر(?= |$)/g, '$1احدعش')
    .replace(/(^| )اثن(?:ا|ي) عشر(?= |$)/g, '$1اثنعش')
    .replace(/(^| )(ثلاث|اربع|خمس|سبع|تسع)ه عشر(?= |$)/g, '$1$2طعش')
    .replace(/(^| )سته عشر(?= |$)/g, '$1سطعش')
    .replace(/(^| )ثمانيه عشر(?= |$)/g, '$1ثمنطعش')
    .split(' ')
    .filter((word) => word !== '' && word !== '.' || (money && word === '.'));
}

/**
 * The numbers said, each as its digits: "zero five five" is three of them,
 * "nineteen ninety" two and "two thousand five" one. Null when a word is no
 * part of a number, or when none was said.
 */
export function numbersIn(words: string, money = false): string[] | null {
  const out: string[] = [];
  let now: { v: number; room: number; ar: boolean } | null = null;
  let and = false;
  let times = 1;
  const flush = () => {
    if (now) out.push(String(now.v));
    now = null;
  };
  const start = (v: number, room: number, ar: boolean) => {
    flush();
    if (times > 1 && v < 10) {
      out.push(String(v).repeat(times));
    } else now = { v, room, ar };
    times = 1;
  };
  for (const word of numberWords(words, money)) {
    const item = itemOf(word, money);
    if (!item) return null;
    const before = now as { v: number; room: number; ar: boolean } | null;
    switch (item.k) {
      case 'filler':
        continue;
      case 'and':
        and = true;
        continue;
      case 'repeat':
        flush();
        times = item.n;
        break;
      case 'plus':
        flush();
        out.push('+');
        break;
      case 'point':
        flush();
        out.push('.');
        break;
      case 'digits':
        flush();
        // "5 hundred", "20 thousand": a number; "050": digits, zeros and all.
        if (/^[1-9]\d{0,2}$/.test(item.text) && times === 1) now = { v: Number(item.text), room: 0, ar: false };
        else out.push(item.text.repeat(item.text.length === 1 ? times : 1));
        times = 1;
        break;
      case 'num': {
        const joins = item.joins || and;
        const room = item.v >= 1000 ? 1000 : item.v >= 100 ? 100 : item.v >= 20 && !item.ar ? 10 : 0;
        // «خمسة وعشرين»: the units come first.
        const unitsFirst = before && item.ar && joins && item.v >= 20 && item.v < 100 && before.v % 100 > 0 && before.v % 100 < 10;
        if (before && unitsFirst) now = { v: before.v + item.v, room: 0, ar: true };
        else if (before && item.v > 0 && item.v < before.room && (item.ar ? joins : true)) now = { v: before.v + item.v, room: Math.min(room, before.room), ar: item.ar };
        else start(item.v, room, item.ar);
        break;
      }
      case 'times': {
        const joins = item.joins || and;
        if (item.by === 1000) {
          if (before && before.v > 0 && before.v < 1000 && !joins) now = { v: before.v * 1000, room: 1000, ar: before.ar };
          else start(1000, 1000, before?.ar ?? false);
        } else {
          const part: number = before ? before.v % 1000 : 0;
          if (before && joins && before.room > 100) now = { v: before.v + 100, room: 100, ar: before.ar };
          else if (before && part > 0 && part < 100 && !joins) now = { v: before.v - part + part * 100, room: 100, ar: before.ar };
          else start(100, 100, before?.ar ?? false);
        }
        break;
      }
    }
    and = false;
  }
  flush();
  return out.some((one) => /\d/.test(one)) ? out : null;
}

/** A phone number, an ID, a postcode: the digits said, one after the other, with the "+" they began with. */
export function digitsSaid(words: string): string | null {
  const said = numbersIn(words)?.join('');
  return said && /^\+?\d+$/.test(said) ? said : null;
}

/** Whether the letters and digits are a whole IBAN: its own two check digits tell a digit missed from one heard. */
export function wholeIban(code: string): boolean {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(code) || (code.startsWith('SA') && code.length !== 24)) return false;
  let rest = 0;
  for (const letter of code.slice(4) + code.slice(0, 4)) rest = Number(`${rest}${parseInt(letter, 36)}`) % 97;
  return rest === 1;
}

/** An amount or a count: "twelve hundred and fifty", "12.5", «ألف وخمسمية ريال». */
export function amountSaid(words: string): string | null {
  const said = numbersIn(tidied(words), true);
  if (!said) return null;
  const at = said.indexOf('.');
  const whole = at < 0 ? said : said.slice(0, at);
  // Two numbers side by side are not one amount: "five, no, six".
  if (whole.length !== 1) return null;
  const text = said.join('');
  return /^\d{1,15}(?:\.\d{1,6})?$/.test(text) ? text : null;
}

/** Letters by their names in Arabic, for an IBAN or a passport number: «إس أي». */
const LETTERS: Record<string, string> = { اس: 'S', اي: 'A', ايه: 'A', بي: 'B', سي: 'C', دي: 'D' };

/** An IBAN, a passport or a badge number: letters and digits run together, in capitals. */
export function codeSaid(words: string): string | null {
  const text = numberWords(words, false).filter((word) => !FILLERS.has(word) || /^[a-z]$/.test(word));
  let out = '';
  let run: string[] = [];
  const numbers = () => {
    if (run.length === 0) return true;
    const said = numbersIn(run.join(' '))?.join('') ?? null;
    run = [];
    if (said === null) return false;
    out += said;
    return true;
  };
  for (const word of text) {
    const letter = own(LETTERS, word) ?? (/^[a-z]$/.test(word) && word !== 'o' ? word.toUpperCase() : /^[a-z]{2,3}$/.test(word) && !NUMBER_WORDS.has(word) ? word.toUpperCase() : null);
    if (letter) {
      if (!numbers()) return null;
      out += letter;
    } else run.push(word);
  }
  if (!numbers()) return null;
  return /\d/.test(out) && /^[A-Z0-9]{3,34}$/.test(out) ? out : null;
}
const own = (map: Readonly<Record<string, string>>, key: string): string | undefined => (Object.hasOwn(map, key) ? map[key] : undefined);

/* ---------------------------------------------------------------- e-mail */

const MAIL_WORDS: readonly [RegExp, string][] = [
  [/\s*(?:\bat sign\b|\bat\b|(?<=^|\s)(?:آت|ات|أت|إت)(?=\s|$))\s*/giu, '@'],
  [/\s*(?:\bdot\b|\bpoint\b|(?<=^|\s)(?:نقطة|نقطه|دوت)(?=\s|$))\s*/giu, '.'],
  [/\s*(?:\bunderscore\b|\bunder score\b|(?<=^|\s)(?:اندرسكور|أندرسكور|شرطة سفلية|شرطه سفليه)(?=\s|$))\s*/giu, '_'],
  [/\s*(?:\bdash\b|\bhyphen\b|\bminus\b|(?<=^|\s)(?:شرطة|شرطه|داش)(?=\s|$))\s*/giu, '-'],
];
const MAIL_NAMES: Record<string, string> = { جيميل: 'gmail', جميل: 'gmail', هوتميل: 'hotmail', ياهو: 'yahoo', اوتلوك: 'outlook', كوم: 'com', نت: 'net', اورج: 'org', سا: 'sa', اس: 's', اي: 'a' };

/** "sara dot ali at gmail dot com", «… آت جيميل نقطة كوم»: the address, in small letters. */
export function emailSaid(words: string): string | null {
  let text = latinDigits(withoutLead(words)).replace(/[،,]/g, ' ').trim();
  if (isEmail(text) && /^[\x21-\x7e]+$/.test(text)) return text;
  for (const [said, sign] of MAIL_WORDS) text = text.replace(said, sign);
  text = text
    .split(/([@._\s-])/)
    .map((piece) => {
      const plain = piece.replace(/[إأآ]/g, 'ا');
      return own(MAIL_NAMES, plain) ?? (NUMBER_WORDS.has(plain.toLowerCase()) && plain.toLowerCase() !== 'for' && plain.toLowerCase() !== 'o' ? (digitsSaid(plain) ?? piece) : piece);
    })
    .join('')
    .replace(/\s+/g, '')
    .toLowerCase();
  return isEmail(text) && /^[a-z0-9._%+-]+@[a-z0-9.-]+$/.test(text) ? text : null;
}

/* ----------------------------------------------------------------- dates */

const MONTHS: readonly (readonly string[])[] = [
  ['january', 'jan', 'يناير', 'كانون الثاني'],
  ['february', 'feb', 'فبراير', 'شباط'],
  ['march', 'mar', 'مارس', 'اذار'],
  ['april', 'apr', 'ابريل', 'نيسان'],
  ['may', 'مايو', 'ايار'],
  ['june', 'jun', 'يونيو', 'يونيه', 'حزيران'],
  ['july', 'jul', 'يوليو', 'يوليه', 'تموز'],
  ['august', 'aug', 'اغسطس', 'اب'],
  ['september', 'sep', 'sept', 'سبتمبر', 'ايلول'],
  ['october', 'oct', 'اكتوبر', 'تشرين الاول'],
  ['november', 'nov', 'نوفمبر', 'تشرين الثاني'],
  ['december', 'dec', 'ديسمبر', 'كانون الاول'],
];
const HIJRI_MONTHS: readonly (readonly string[])[] = [
  ['محرم', 'muharram'],
  ['صفر', 'safar'],
  ['ربيع الاول', 'rabi al awwal'],
  ['ربيع الثاني', 'ربيع الاخر', 'rabi al thani'],
  ['جمادي الاولي', 'جمادي الاول', 'jumada al awwal'],
  ['جمادي الثانيه', 'جمادي الثاني', 'جمادي الاخره', 'jumada al thani'],
  ['رجب', 'rajab'],
  ['شعبان', 'shaban'],
  ['رمضان', 'ramadan'],
  ['شوال', 'shawwal'],
  ['ذو القعده', 'ذي القعده', 'dhul qadah'],
  ['ذو الحجه', 'ذي الحجه', 'dhul hijjah'],
];
const ORDINALS: Record<string, number> = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10, eleventh: 11, twelfth: 12, thirteenth: 13, fourteenth: 14, fifteenth: 15, sixteenth: 16, seventeenth: 17, eighteenth: 18, nineteenth: 19, twentieth: 20, thirtieth: 30,
  الاول: 1, الثاني: 2, الثالث: 3, الرابع: 4, الخامس: 5, السادس: 6, السابع: 7, الثامن: 8, التاسع: 9, العاشر: 10,
};

export interface Day {
  year: number;
  month: number;
  day: number;
}

const two = (n: number) => String(n).padStart(2, '0');
export const isoOf = ({ year, month, day }: Day): string => `${year}-${two(month)}-${two(day)}`;

/** A day that exists: 31 February is a mishearing. A Hijri month has at most 30 days. */
function real(day: Day, hijri: boolean): Day | null {
  if (hijri) return day.year >= 1300 && day.year <= 1500 && day.month >= 1 && day.month <= 12 && day.day >= 1 && day.day <= 30 ? day : null;
  if (day.year < 1900 || day.year > 2100) return null;
  const date = new Date(Date.UTC(day.year, day.month - 1, day.day));
  return date.getUTCMonth() === day.month - 1 && date.getUTCDate() === day.day ? day : null;
}

/**
 * The day said: "7 March 1990", "the seventh of March, nineteen ninety",
 * "7/3/1990" (the day first, as it is written here), «سبعة مارس ألف
 * وتسعمية وتسعين», "today". Null when it is not a whole date: a year or a
 * month left out is asked for again, never guessed.
 */
export function daySaid(words: string, today: Date, hijri = false): Day | null {
  let key = ` ${labelKey(latinDigits(withoutLead(words)))} `;
  if (!hijri) {
    const away = / (?:today|today s date|اليوم|تاريخ اليوم) /.test(key) ? 0 : / (?:tomorrow|بكره|بكرا|غدا) /.test(key) ? 1 : / (?:yesterday|امس) /.test(key) ? -1 : null;
    if (away !== null && key.trim().split(' ').length <= 3) {
      const day = new Date(today.getFullYear(), today.getMonth(), today.getDate() + away);
      return { year: day.getFullYear(), month: day.getMonth() + 1, day: day.getDate() };
    }
  }
  key = key.replace(/ (\d{1,2})(?:st|nd|rd|th) /g, ' $1 ').replace(/ (?:of|in|on|the|day|year|شهر|سنه|عام|يوم|من|في|ميلادي|هجري|هجريه|ه|م) /g, ' ').replace(/ (?:of|in|on|the|شهر|سنه|عام|يوم|من|في) /g, ' ');
  // The month by its name, taken out of the words; what is left are the day and the year.
  let month: number | null = null;
  let before = '';
  const names = (hijri ? HIJRI_MONTHS : MONTHS).flatMap((all, at) => all.map((name) => ({ name, at: at + 1 }))).sort((a, b) => b.name.length - a.name.length);
  for (const { name, at } of names) {
    const where = key.indexOf(` ${name} `);
    if (where < 0) continue;
    month = at;
    before = key.slice(0, where);
    key = `${before} | ${key.slice(where + name.length + 1)}`;
    break;
  }
  const numbersOf = (part: string): number[] | null => {
    const words = part.trim().split(' ').filter(Boolean);
    const plain = words.map((word) => {
      const ordinal = Object.hasOwn(ORDINALS, word) ? ORDINALS[word] : undefined;
      return ordinal === undefined ? word : String(ordinal);
    });
    // "twenty first": 20 and 1 are one number.
    const joined = plain.join(' ').replace(/\b(twenty|thirty) (\d)\b/g, (_, tens: string, unit: string) => String((tens === 'twenty' ? 20 : 30) + Number(unit)));
    if (joined.trim() === '') return [];
    return numbersIn(joined)?.map(Number) ?? null;
  };
  /** "nineteen ninety" and "twenty twenty six" are years in two numbers. */
  const yearOf = (parts: number[]): number | null => {
    if (parts.length === 1) return parts[0]!;
    if (parts.length === 2 && parts[0]! >= 13 && parts[0]! <= 20 && parts[1]! < 100) return parts[0]! * 100 + parts[1]!;
    return null;
  };
  const full = (year: number | null): number | null => {
    if (year === null) return null;
    if (year >= 100 || hijri) return year;
    // "90": 1990. The date is said back with its whole year.
    return year > (today.getFullYear() % 100) + 10 ? 1900 + year : 2000 + year;
  };
  if (month !== null) {
    const first = numbersOf(before);
    const last = numbersOf(key.slice(key.indexOf('|') + 1));
    if (!first || !last) return null;
    // "7 March 1990", "March 7, 1990", "1990 March 7".
    const [day, year] = first.length === 1 && first[0]! > 31 ? [last[0], yearOf(first)] : first.length === 1 ? [first[0], yearOf(last)] : first.length === 0 ? [last[0], yearOf(last.slice(1))] : [undefined, null];
    const whole = full(year);
    return day === undefined || whole === null ? null : real({ year: whole, month, day }, hijri);
  }
  const all = numbersOf(key);
  if (!all || all.length < 3) return null;
  if (all[0]! > 31) return all.length === 3 ? real({ year: all[0]!, month: all[1]!, day: all[2]! }, hijri) : null;
  const year = full(yearOf(all.slice(2)));
  if (year === null) return null;
  // The day comes first here; 3/25/1990 can only be March.
  const [day, at] = all[1]! > 12 && all[0]! <= 12 ? [all[1]!, all[0]!] : [all[0]!, all[1]!];
  return real({ year, month: at, day }, hijri);
}

/* --------------------------------------------------------------- choices */

/** The same choice in the other language: the answer is often said in one and the form written in the other. */
const SAME: readonly (readonly string[])[] = [
  ['yes', 'نعم'],
  ['no', 'لا'],
  ['male', 'man', 'ذكر', 'رجل'],
  ['female', 'woman', 'انثي', 'امراه'],
  ['married', 'متزوج', 'متزوجه'],
  ['single', 'unmarried', 'اعزب', 'عزباء', 'غير متزوج'],
  ['divorced', 'مطلق', 'مطلقه'],
  ['widowed', 'widow', 'ارمل', 'ارمله'],
  ['saudi', 'سعودي', 'سعوديه', 'saudi arabian'],
  ['saudi arabia', 'السعوديه', 'المملكه العربيه السعوديه', 'ksa'],
  ['other', 'اخري', 'اخر', 'غير ذلك'],
  ['riyadh', 'الرياض'],
  ['jeddah', 'جده'],
  ['makkah', 'mecca', 'مكه', 'مكه المكرمه'],
  ['madinah', 'medina', 'المدينه المنوره', 'المدينه'],
  ['dammam', 'الدمام'],
];

/** How many letters apart two short words are, stopping past `most`. */
function apart(a: string, b: string, most: number): number {
  if (Math.abs(a.length - b.length) > most) return most + 1;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)));
    row = next;
  }
  return row[b.length]!;
}

/**
 * Which of a list's choices was said: `sure` when it is that choice's own
 * words, otherwise the person is asked whether it was. Null when none fits,
 * or when more than one does.
 */
export function choiceSaid(words: string, choices: readonly string[]): { at: number; sure: boolean } | null {
  const keys = choices.map((choice) => labelKey(latinDigits(choice)));
  const only = (test: (key: string) => boolean): number | null => {
    const found = keys.flatMap((key, at) => (key && test(key) ? [at] : []));
    return found.length === 1 ? found[0]! : null;
  };
  for (const said of [tidied(words), withoutLead(words)]) {
    const key = around(labelKey(latinDigits(said)));
    if (!key) continue;
    const exact = only((one) => one === key);
    if (exact !== null) return { at: exact, sure: true };
    const same = SAME.find((all) => all.includes(key));
    const other = same ? only((one) => same.includes(one)) : null;
    if (other !== null) return { at: other, sure: true };
  }
  const key = around(labelKey(latinDigits(withoutLead(words))));
  if (!key) return null;
  // A choice that is a number: "five" for "5".
  const digits = digitsSaid(key);
  if (digits) {
    const number = only((one) => one === digits);
    if (number !== null) return { at: number, sure: true };
  }
  const within = only((one) => ` ${key} `.includes(` ${one} `) || ` ${one} `.includes(` ${key} `));
  if (within !== null) return { at: within, sure: false };
  // "the second one", «الثاني», "number two".
  const place = key.replace(/^(?:the|number|option|choice|رقم|الخيار|الاختيار) /, '').replace(/ (?:one|option|choice)$/, '');
  const nth = place === 'last' || place === 'الاخير' ? choices.length : ((Object.hasOwn(ORDINALS, place) ? ORDINALS[place] : undefined) ?? (place !== key ? Number(digitsSaid(place) ?? 0) : 0));
  if (nth >= 1 && nth <= choices.length) return { at: nth - 1, sure: false };
  // Asked back, so a letter or two misheard is worth offering: "Riad" for Riyadh, «أثنين» for the second.
  const second = /^ا?ثنين$/.test(place) && choices.length >= 2 ? 1 : null;
  if (second !== null) return { at: second, sure: false };
  if (key.length >= 4) {
    const most = Math.max(Math.floor(key.length / 4), key.length <= 6 ? 2 : 0);
    const near = only((one) => one.length <= 60 && apart(key, one, most) <= most);
    if (near !== null) return { at: near, sure: false };
  }
  return null;
}
