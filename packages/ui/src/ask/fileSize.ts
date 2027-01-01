import { translate } from '../i18n/messages';
import { sizeWords } from './checks';

/**
 * "Is this file under 5 MB?", «كم حجم الملف؟»: the size of the files chosen,
 * or of the one open in ZOOD PDF, answered from the file itself. No model is
 * asked. None was ever told a size, and the lighter one said "yes, it is
 * under 5 MB" of a file nobody had measured (the computer extra judge,
 * 2027-01-01).
 *
 * A question about size in words this does not know still goes to a model,
 * with each size beside its file (`withSizes`), so it has no need to guess.
 */

/** A file and its size; null when it could not be read (a folder, a file that has gone). No name: the open document, when ZOOD PDF did not answer. */
export interface SizedFile {
  name: string;
  bytes: number | null;
}

export interface SizeQuestion {
  /** The size it is held to; null when only the size is asked. */
  limit: { bytes: number; way: 'under' | 'atMost' | 'over' } | null;
  /** The file is only "it" or "this": that may be something else when no file is chosen. */
  loose: boolean;
  /** The one chosen file the question names. */
  only: string | null;
}

/** The words as they are compared: small letters, one alef, Western figures, no marks. The point in "2.5" is kept. */
function flat(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u064B-\u0652\u0640\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, '')
    .replace(/[٠-٩]/g, (figure) => String(figure.charCodeAt(0) - 0x660))
    .replace(/٫/g, '.')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/['’]/g, ' ')
    .replace(/[?؟!،,;:"«»“”]+|\.(?!\d)/g, ' ')
    .replace(/(\d)(?=[a-zء-ي])/g, '$1 ')
    .replace(/\s+/g, ' ')
    .trim();
}

const NUMBERS: Readonly<Record<string, number>> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, ten: 10, twenty: 20,
  واحد: 1, اثنين: 2, ثلاثه: 3, ثلاث: 3, اربعه: 4, اربع: 4, خمسه: 5, خمس: 5, عشره: 10, عشر: 10, عشرين: 20,
};
const NUMBER = String.raw`(?<number>\d{1,9}(?:\.\d{1,3})?|${Object.keys(NUMBERS).join('|')})`;
const UNIT = String.raw`(?<unit>[kmg]b|megs?|megas?|(?:kilo|mega|giga)bytes?|(?:ميجا|ميقا|ميغا|كيلو|جيجا|قيقا|غيغا)(?: ?بايت)?)`;
const SIZE = `(?:${NUMBER} )?${UNIT}`;

const FILE_EN = String.raw`(?:this|the|my|that|these|those)(?: (?:chosen|selected|open|attached))? (?:files?|pdfs?|documents?|docs?)`;
const IT_EN = '(?<loose>it|this|that|they|these|those)';
const THING_EN = String.raw`(?:(?:the )?(?:file )?size of )?(?:${FILE_EN}(?: s)?(?: size)?|${IT_EN}|its size|the size)`;
const WAY_EN = String.raw`(?:(?<under>under|below|less than|smaller than|lighter than)|(?<atMost>no (?:more|bigger|larger) than|at most|within|up to)|(?<over>over|above|more than|bigger than|larger than|heavier than))`;
const TAIL_EN = String.raw`(?: (?:in size|big|large|now|already|yet|or (?:not|no|more|less|over|under|above|below|bigger|smaller|larger)))*`;

const FILE_AR = String.raw`(?:هذا |هذي |هذه |ها)?(?:ال|ل)?(?:ملفات|ملف|مستندات|مستند|بي دي اف|pdf)(?:ي|نا|اتي)?(?: (?:هذا|هذي|هذه|المحدد|المحدده|المختار|المختاره|المفتوح))?`;
const THING_AR = String.raw`(?:(?:حجم|مساحه) )?${FILE_AR}(?: (?:حجمه|حجمها|مساحته))?|حجمه|حجمها|الحجم`;
const WAY_AR = String.raw`(?:(?<under>(?:اقل|اصغر|اخف) من|تحت|دون)|(?<atMost>(?:ما|لا) (?:يتعدي|يتجاوز|يزيد (?:عن|علي)))|(?<over>(?:اكثر|اكبر|اثقل|اعلي) من|فوق|يتعدي|يتجاوز|يزيد (?:عن|علي)))`;
const TAIL_AR = String.raw`(?<either> (?:ولا|او|ام) (?:لا|اكثر|اقل|اكبر|اصغر|فوق|تحت))?`;

/** Held to a size. `asked`: a question by its own words; the others need their question mark, or «الملف أقل من ٥ ميجا» is a wish. */
const HELD: ReadonlyArray<readonly [asked: boolean, form: RegExp]> = [
  [true, new RegExp(`^(?:is|are|isn t|aren t) (?:${THING_EN}) ${WAY_EN} ${SIZE}${TAIL_EN}$`, 'u')],
  [true, new RegExp(`^(?:tell me|check|see|do you know|can you (?:tell me|check|see)) (?:if|whether) (?:${THING_EN}) (?:is|are) ${WAY_EN} ${SIZE}${TAIL_EN}$`, 'u')],
  [false, new RegExp(`^(?:${THING_EN}) (?:(?:is|are|s) )?${WAY_EN} ${SIZE}${TAIL_EN}$`, 'u')],
  [true, new RegExp(`^و?(?:هل|(?:قل لي|قول لي|شيك|شوف|تاكد|تاكد لي)(?: (?:هل|اذا|ان))?)(?: كان)? (?:${THING_AR})(?: (?:هو|يكون|يعتبر))? ${WAY_AR} ${SIZE}${TAIL_AR}$`, 'u')],
  [false, new RegExp(`^(?:${THING_AR})(?: (?:هو|يكون|يعتبر))? ${WAY_AR} ${SIZE}${TAIL_AR}$`, 'u')],
];

const ASK_EN = '(?:(?:can|could) you )?(?:(?:tell|show|give) me |do you know |check )?';
/** Only the size asked. */
const HOW: readonly RegExp[] = [
  new RegExp(`^${ASK_EN}how (?:big|large|heavy) (?:(?:is|are) (?:${FILE_EN}|${IT_EN})|(?:${FILE_EN}) (?:is|are))$`, 'u'),
  new RegExp(`^${ASK_EN}(?:what(?: is| s| are)? )?(?:the )?(?:file )?sizes? (?:of|for) ${FILE_EN}(?: is| are)?$`, 'u'),
  new RegExp(`^${ASK_EN}what size (?:(?:is|are) (?:${FILE_EN}|${IT_EN})|${FILE_EN} (?:is|are))$`, 'u'),
  new RegExp(`^${ASK_EN}(?:what(?: is| s) )?${FILE_EN}(?: s)? size$`, 'u'),
  new RegExp(`^${ASK_EN}how (?:many|much) (?:[km]bs?|megs?|megabytes?|kilobytes?) (?:is|are|does|do) ${FILE_EN}(?: have| take(?: up)?)?$`, 'u'),
  new RegExp(String.raw`^و?(?:(?:كم|وش|ايش|شو|ما|ما هو|ماهو|قل لي|قول لي|عطني|اعطني) )+(?:حجم|مساحه) ${FILE_AR}$`, 'u'),
  new RegExp(String.raw`^و?(?:كم|وش|ايش) ${FILE_AR} (?:حجمه|حجمها|مساحته)$`, 'u'),
  new RegExp(String.raw`^و?كم (?:ميجا|ميقا|ميغا|كيلو|mb|kb) (?:حجم )?${FILE_AR}$`, 'u'),
  new RegExp(String.raw`^(?:حجم )?${FILE_AR} (?:(?:حجمه|حجمها|مساحته) )?(?:كم|وش|ايش)(?: (?:حجمه|حجمها|مساحته|ميجا|ميقا|ميغا|كيلو|mb|kb))?$`, 'u'),
];

/** The question is about the size of a file, when it is that and nothing else. `names`: the files chosen. */
export function sizeAsked(words: string, names: readonly string[] = []): SizeQuestion | null {
  if (words.length > 300) return null;
  let said = ` ${flat(words)} `;
  const arabic = /[\u0600-\u06FF]/.test(words);
  // The longest name first: "a.pdf" is inside "data.pdf".
  const named = names
    .map((name) => ({ name, flat: flat(name) }))
    .filter((one) => one.flat && said.includes(` ${one.flat} `))
    .sort((a, b) => b.flat.length - a.flat.length)[0];
  if (named) said = said.replace(` ${named.flat} `, arabic ? ' الملف ' : ' this file ').replace(/ (?:the|my) this file /, ' this file ').replace(/ (?:الملف|ملف) الملف /, ' الملف ');
  said = said.trim();
  const only = named?.name ?? null;
  const question = /[?؟]\s*$/u.test(words.trim());
  for (const [asked, form] of HELD) {
    const found = form.exec(said)?.groups;
    if (!found || !(asked || question || found.either)) continue;
    const unit = found.unit ?? '';
    const size = /^(?:g|ج|ق|غ)/.test(unit) ? 1024 ** 3 : /^(?:k|ك)/.test(unit) ? 1024 : 1024 ** 2;
    const number = found.number === undefined ? 1 : (NUMBERS[found.number] ?? Number(found.number));
    return { limit: { bytes: number * size, way: found.under ? 'under' : found.atMost ? 'atMost' : 'over' }, loose: Boolean(found.loose), only };
  }
  for (const form of HOW) {
    const found = form.exec(said);
    if (found) return { limit: null, loose: Boolean(found.groups?.loose), only };
  }
  return null;
}

/** Words that may be about how big something is: a model asked about them is told the sizes. */
export function aboutSize(words: string): boolean {
  return /\b(?:sizes?|big|bigger|biggest|large|larger|largest|small|smaller|smallest|heavy|heavier|light|lighter|[kmg]bs?|megs?|(?:kilo|mega|giga)bytes?)\b|حجم|مساحه|ميجا|ميقا|ميغا|كبير|صغير|اكبر|اصغر|ثقيل|خفيف/.test(flat(words));
}

/** The files as a model is told them: each with its size, or that it is not known. */
export function withSizes(files: readonly SizedFile[]): string[] {
  return files.map(({ name, bytes }) => `${name || 'The open document'} (${bytes === null ? 'size not known' : sizeWords(bytes)})`);
}

/** A size beside the one it is held to: "5.02 MB", where "5.0 MB" would read as if it were 5. */
function besides(bytes: number, limit: number | null): string {
  const plain = sizeWords(bytes);
  if (limit === null || bytes === limit || plain !== sizeWords(limit)) return plain;
  const [unit, name] = limit < 1024 ** 2 ? ([1024, 'KB'] as const) : ([1024 ** 2, 'MB'] as const);
  const close = (bytes / unit).toFixed(2);
  return close === (limit / unit).toFixed(2) ? `${bytes.toLocaleString('en-US')} B` : `${close} ${name}`;
}

/** The answer, or why there is none. `known` is false when no size could be read. */
export function sizeAnswer(asked: SizeQuestion, files: readonly SizedFile[], language: 'ar' | 'en'): { say: string; known: boolean } {
  const these = asked.only === null ? files : files.filter((file) => file.name === asked.only);
  const measured = these.filter((file): file is { name: string; bytes: number } => file.bytes !== null);
  if (these.length === 0) return { say: translate(language, 'ask.size.none'), known: false };
  const away = these.find((file) => file.bytes === null);
  if (away) return { say: away.name ? translate(language, 'ask.size.unread', { name: away.name }) : translate(language, 'ask.size.unreadOpen'), known: false };
  const limit = asked.limit;
  const fits = (bytes: number) => !limit || (limit.way === 'under' ? bytes < limit.bytes : limit.way === 'atMost' ? bytes <= limit.bytes : bytes > limit.bytes);
  const largest = measured.reduce((most, file) => (file.bytes > most.bytes ? file : most));
  const right = measured.filter((file) => fits(file.bytes)).length;
  const yes = !limit ? '' : `${translate(language, right === measured.length ? 'ask.size.yes' : 'ask.size.no')} `;
  if (measured.length === 1) return { say: yes + translate(language, 'ask.size.one', { name: largest.name, size: besides(largest.bytes, limit?.bytes ?? null) }), known: true };
  const total = sizeWords(measured.reduce((sum, file) => sum + file.bytes, 0));
  const some = limit && right > 0 && right < measured.length ? `${translate(language, 'ask.size.some', { right, count: measured.length })} ` : '';
  return {
    say: (some || yes) + translate(language, 'ask.size.many', { count: measured.length, total, name: largest.name, size: besides(largest.bytes, limit?.bytes ?? null) }),
    known: true,
  };
}
