import { ordersIt } from './orders';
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
  /**
   * The size it is held to; null when only the size is asked. `beside`: a size
   * is named and what is asked of it is in other words ("does the contract
   * exceed 5 MB?"), so the two are set side by side, with no yes or no.
   * `email`: whether it can be sent by email, which names no size.
   */
  limit: { bytes: number; way: 'under' | 'atMost' | 'over' | 'beside' } | { bytes: null; way: 'email' } | null;
  /** The file is only "it" or "this": that may be something else when no file is chosen. */
  loose: boolean;
  /** The one file the question names: one of those chosen, or another. */
  only: string | null;
}

/** The words as they are compared: small letters, one alef, Western figures, no marks. The point in "2.5" is kept. */
export function flat(text: string): string {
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

// A question with a size in it, in words of any kind. The lighter model was given the file's size and still said "yes,
// 7.4 is under 2" (the computer extra judge, 2027-01-01): it is never left to compare two sizes.
const NAMED = new RegExp(`(?:^| )${NUMBER} ?${UNIT}(?= |$)`, 'gu');
const YES_OR_NO =
  /(?:^| )(?:is|are|isn t|aren t|does|do|doesn t|will|would|won t|can|could|should|has|have|if|whether|ok|okay)(?= |$)|(?:^| )و?(?:هل|يتعدي|يتجاوز|يزيد|يناسب|ينفع|يمشي|يقبل|مناسب|اقدر|ممكن|اذا|عادي)(?= |$)/;
const OF_A_FILE = /(?:^| )(?:it|this|that|these|those|they|my|files?|pdfs?|documents?|docs?|contracts?|reports?|letters?|invoices?|attachments?|cv)(?= |$)|ملف|مستند|عقد|تقرير|خطاب|فاتور|مرفق|وثيق|(?:^| )(?:هذا|هذي|هذه|حجمه|حجمها|ارسله|ارسلها|ارفعه|ارفعها|اتجاوزه|يتجاوزه|تتجاوزه)(?= |$)/;
/** Asks for something other than yes or no, or for something to be done. */
const NOT_THAT =
  /^(?:how|why|what|which|when|where|who|find|search|list|show|open)(?= |$)|(?:^| )(?:make|made|get|bring|reduce|reduced|compress|compressed|shrink|shrunk|cut|split|turn|convert|save|keep|memory|ram|download|screen)(?= |$)|(?:^| )(?:كيف|ليش|لماذا|متي|وين|اين|مين|دور|ابحث|افتح|خل|خلي)(?= |$)|صغر|ضغط|قلل|خفف|قسم|حول|ذاكر|تنزيل|نزل/;
/** About what is written in the file ("does this contract mention a 5 MB limit?"), not how big the file is. */
const WRITTEN_IN_IT =
  /(?:^| )(?:mentions?|includes?|contains?|says?|states?|stated|covers?|charges?|charged|bills?|costs?|lists?|allows? (?:me|us)|describes?|requires?|blocks?|bans?|forbids?|prohibits?|permits?|policy|policies|rules?|clauses?|articles?|there|about|per|data|storage|internet|plan|package|quota|(?:in|inside) (?:the|this|that|my|it))(?= |$)|(?:^| )(?:فيه|فيها|في(?! حدود)|ينص|تنص|يشمل|تشمل|يذكر|تذكر|مذكور|مكتوب|يتضمن|تتضمن|يحتوي|تحتوي|يتكلم|يمنع|تمنع|السياسه|سياسه|اللائحه|النظام|البند|الماده|الشروط|عن (?:باقه|حد|سعه)|لكل|شهريا|يوميا)(?= |$)|بيانات|انترنت|تخزين|باقه/;
/** Sets the file beside the size: one that is only named ("does this invoice bill us for 500 MB?", "this 5 MB file") is not asked about. */
const SET_BESIDE =
  /(?:^| )(?:exceeds?|over|above|under|below|beyond|past|pass|passes|than|fits?|within|through|limits?|max|maximum|cap|allowed|allows?|allowable|uploads?|uploaded|accepts?|accepted|takes?|weighs?|reach|reaches|enough|up to|at most|ok|okay|fine|alright|good)(?= |$)|(?:^| )و?(?:اقل|اكثر|اكبر|اصغر|اثقل|اخف|فوق|تحت|دون|يزيد|زايد|يتعدي|يعدي|اعدي|اتعدي|يتجاوز|يجتاز|اتجاوز|اتجاوزه|يتجاوزه|يوصل|يدخل|يناسب|مناسب|(?:ال|ب|ل)?حدود|(?:ال|ب)?حد|حده|اقصي|الاقصي|ينفع|يمشي|يقبل|يقبله|يسمح|مسموح|يكفي|ارفع|ارفعه|ارفعها)(?= |$)/;
/** Whether the words are about what is written in a file. */
export const writtenInIt = (words: string): boolean => WRITTEN_IN_IT.test(flat(words));
/** A form used beside others: its parts are not told apart. */
const unnamed = (form: string): string => form.replace(/\(\?<\w+>/g, '(?:');
/** "Is this 5 MB?", «هل حجم الملف ٥ ميجا؟» */
const IS_IT = new RegExp(`^(?:(?:is|are) (?:${unnamed(THING_EN)})(?: (?:around|exactly|really|still))?|(?:هل )?(?:${unnamed(THING_AR)})) ${unnamed(SIZE)}$`, 'u');
/** To be done, whatever size it names: "can you email this 5 MB file to Sara?", "can this be under 5 MB?", «هل تقدر تخليه …». */
const TO_BE_DONE = new RegExp(
  [
    String.raw`(?:^| )(?:can|could|would|will) (?:you|we)(?= |$)|(?:^| )(?:can|could|may) i (?:have|get)(?= |$)|(?:^| )(?:please|instead|way to|possible to)(?= |$)|(?:^| )(?:i|we) (?:want|need|d like|would like)(?= |$)`,
    `^(?:can|could|should) (?:${unnamed(THING_EN)}) be(?= |$)(?! (?:over|above|more|bigger|larger|up to|sent|e ?mailed|uploaded|attached|accepted|shared|submitted)(?= |$))`,
    // "Send this to Sara if it is under 5 MB": the rest of it is not to be forgotten.
    String.raw`(?:^| )(?:and|then) (?:then )?(?!(?:is|are|does|will|if|tell|say|the|it|this|my)(?= |$))\S+ (?:it|this|that|them)(?= |$)|(?:^| )(?:ثم|بعدين|وبعدين) `,
    `(?:^| )${unnamed(SIZE)} (?:files?|pdfs?|documents?|copy|version|one)(?= |$)`,
    String.raw`(?:^| )(?:تقدر|تقدرين|تقدرون|تستطيع|بامكانك|يمكنك|يمديك|لو سمحت|من فضلك|ابي|ابيه|ابغي|ابغاه|ابغا|اريد|اريده|ودي|اللي حجمه|الي حجمه)(?= |$)|(?:^| )(?:ممكن|يمكن) (?:ان )?(?:[تني])\S+`,
  ].join('|'),
  'u',
);
/** Asked to look, not to do: "can you tell me if…", «تقدر تقول لي اذا…». */
const TO_LOOK =
  /^(?:(?:please|zood|hey) )*(?:(?:can|could|would|will) you )?(?:(?:please )?(?:tell me|check|see|confirm|find out|let me know)|do you know)(?: (?:if|whether))? |^(?:(?:لو سمحت|ممكن|تقدر|يا زود|زود) )*(?:ت?(?:قول|قل|علمني|خبرني|شيك|تشيك|شوف|اكد|تاكد|تتاكد)(?: لي)?) (?:اذا|هل|لو|ان) /;
const BY_EMAIL = [
  /^(?:is|are) (?:this|the|my|it|that)(?: (?:file|pdf|document|contract|report|letter|one))? (?:(?:too|very) (?:big|large|heavy)|(?:small|light) enough|ok|okay|small) (?:to (?:be )?(?:e ?mail(?:ed)?|send|sent|attach(?:ed)?)|for (?:an )?e ?mail)(?: .{0,30})?$/,
  /^(?:هل )?(?:حجم )?(?:هذا )?(?:ال)?(?:ملف|مستند|عقد|تقرير)(?: هذا)?(?: حجمه)? (?:كبير|ثقيل|صغير|مناسب|خفيف)(?: (?:مره|جدا|كفايه|بما يكفي))? (?:علي |لل|ل|في |عشان )?(?:ارسله |ارساله |ينرسل )?(?:ب|ل|علي |في )?(?:ال)?(?:ايميل|بريد)(?: الالكتروني)?$/,
];

/** A file said by its name. */
const FILE_NAME = /([^\s"«»“”]+\.(?:pdf|docx?|xlsx?|pptx?|txt|png|jpe?g))(?=[\s?؟!.,،"»”]|$)/i;

const ASK_EN = '(?:(?:can|could) you )?(?:(?:tell|show|give) me |do you know |check )?';
/** Only the size asked. */
const HOW: readonly RegExp[] = [
  new RegExp(`^${ASK_EN}how (?:big|large|heavy) (?:(?:is|are) (?:${FILE_EN}|${IT_EN})|(?:${FILE_EN}) (?:is|are))$`, 'u'),
  new RegExp(`^${ASK_EN}(?:what(?: is| s| are)?|whats)? ?(?:the )?(?:file )?sizes? (?:of|for) ${FILE_EN}(?: is| are)?$`, 'u'),
  new RegExp(`^${ASK_EN}what size (?:(?:is|are) (?:${FILE_EN}|${IT_EN})|${FILE_EN} (?:is|are))$`, 'u'),
  new RegExp(`^${ASK_EN}(?:(?:what(?: is| s)|whats) )?${FILE_EN}(?: s)? size$`, 'u'),
  new RegExp(`^${ASK_EN}how (?:many|much) (?:[km]bs?|megs?|megabytes?|kilobytes?) (?:is|are|does|do) ${FILE_EN}(?: have| take(?: up)?)?$`, 'u'),
  new RegExp(String.raw`^و?(?:(?:كم|وش|ايش|شو|ما|ما هو|ماهو|قل لي|قول لي|عطني|اعطني|(?:(?:ابي|ابغي|ابغا|اريد|ودي) )?اعرف) )+(?:حجم|مساحه) ${FILE_AR}$`, 'u'),
  new RegExp(String.raw`^و?(?:كم|وش|ايش) ${FILE_AR} (?:حجمه|حجمها|مساحته)$`, 'u'),
  /^(?<loose>و?(?:كم|وش|ايش) (?:حجمه|حجمها|مساحته))$/,
  new RegExp(String.raw`^و?كم (?:ميجا|ميقا|ميغا|كيلو|mb|kb) (?:حجم )?${FILE_AR}$`, 'u'),
  new RegExp(String.raw`^(?:حجم )?${FILE_AR} (?:(?:حجمه|حجمها|مساحته) )?(?:كم|وش|ايش)(?: (?:حجمه|حجمها|مساحته|ميجا|ميقا|ميغا|كيلو|mb|kb))?$`, 'u'),
];

function bytesOf({ number, unit = '' }: Record<string, string | undefined>): number {
  // «قيقا» and «غيغا» are giga; «ميغا» begins with another letter.
  const size = /^(?:g|ج|ق|غ)/.test(unit) ? 1024 ** 3 : /^(?:k|ك)/.test(unit) ? 1024 : 1024 ** 2;
  return (number === undefined ? 1 : (NUMBERS[number] ?? Number(number))) * size;
}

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
  const other = named ? undefined : FILE_NAME.exec(words)?.[1];
  if (other) said = said.replace(` ${flat(other)} `, arabic ? ' الملف ' : ' this file ');
  said = said.trim();
  const only = named?.name ?? other ?? null;
  const question = /[?؟]\s*$/u.test(words.trim());
  for (const [asked, form] of HELD) {
    const found = form.exec(said)?.groups;
    if (!found || !(asked || question || found.either)) continue;
    return { limit: { bytes: bytesOf(found), way: found.under ? 'under' : found.atMost ? 'atMost' : 'over' }, loose: Boolean(found.loose), only };
  }
  for (const form of HOW) {
    const found = form.exec(said);
    if (found) return { limit: null, loose: Boolean(found.groups?.loose), only };
  }
  const yesOrNo = question || YES_OR_NO.test(said);
  if (!yesOrNo || NOT_THAT.test(said) || !(named || OF_A_FILE.test(said))) return null;
  // With nothing chosen these may be about anything: `loose`.
  const asked = said.replace(TO_LOOK, '');
  const beside = IS_IT.test(asked) || (!(asked === said && ordersIt(words)) && SET_BESIDE.test(asked) && !TO_BE_DONE.test(asked) && !WRITTEN_IN_IT.test(asked));
  const sizes = beside ? [...asked.matchAll(NAMED)] : [];
  // Two sizes ("over 5 MB or under 10?"): a model is told how the file stands to each.
  const size = sizes.length === 1 && sizes[0]?.groups ? bytesOf(sizes[0].groups) : null;
  // Gigabytes in a question about a contract are a phone plan's or a computer's.
  if (size !== null && size < 1024 ** 3) return { limit: { bytes: size, way: 'beside' }, loose: true, only };
  return BY_EMAIL.some((form) => form.test(said)) ? { limit: { bytes: null, way: 'email' }, loose: true, only } : null;
}

/** Words that may be about how big something is: a model asked about them is told the sizes. */
export function aboutSize(words: string): boolean {
  return /\b(?:sizes?|big|bigger|biggest|large|larger|largest|small|smaller|smallest|heavy|heavier|light|lighter|[kmg]bs?|megs?|(?:kilo|mega|giga)bytes?)\b|حجم|مساحه|ميجا|ميقا|ميغا|كبير|صغير|اكبر|اصغر|ثقيل|خفيف/.test(flat(words));
}

/**
 * The files as a model is told them: each with its size, or that it is not
 * known, and how it stands to every size the question names.
 */
export function withSizes(files: readonly SizedFile[], words = ''): string[] {
  const sizes = [...flat(words).matchAll(NAMED)].slice(0, 3).map((found) => bytesOf(found.groups ?? {}));
  return files.map(({ name, bytes }) => {
    if (bytes === null) return `${name || 'The open document'} (size not known)`;
    const stands = sizes.map((size) => `, ${bytes > size ? 'more than' : bytes < size ? 'less than' : 'exactly'} ${namedSize(size)}`).join('');
    return `${name} (${sizes.length ? besides(bytes, sizes[0]!) : sizeWords(bytes)}${stands})`;
  });
}

/** A size someone named, as they say it: "5 MB", not "5.0 MB". */
const namedSize = (bytes: number): string => sizeWords(bytes).replace('.0 ', ' ');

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
  const these = asked.only === null ? files : files.filter((file) => flat(file.name) === flat(asked.only ?? ''));
  const measured = these.filter((file): file is { name: string; bytes: number } => file.bytes !== null);
  if (these.length === 0 && asked.only !== null) return { say: translate(language, 'ask.size.other', { name: asked.only }), known: false };
  if (these.length === 0) return { say: translate(language, 'ask.size.none'), known: false };
  const away = these.find((file) => file.bytes === null);
  if (away) return { say: away.name ? translate(language, 'ask.size.unread', { name: away.name }) : translate(language, 'ask.size.unreadOpen'), known: false };
  const largest = measured.reduce((most, file) => (file.bytes > most.bytes ? file : most));
  const total = sizeWords(measured.reduce((sum, file) => sum + file.bytes, 0));
  /** What was measured, each size told apart from the one it is held to. */
  const sizes = (limit: number | null) =>
    measured.length === 1
      ? translate(language, 'ask.size.one', { name: largest.name, size: besides(largest.bytes, limit) })
      : translate(language, 'ask.size.many', { count: measured.length, total, name: largest.name, size: besides(largest.bytes, limit) });
  const limit = asked.limit;
  if (limit?.way === 'email') return { say: `${sizes(null)} ${translate(language, 'ask.size.email')}`, known: true };
  if (limit?.way === 'beside') {
    const more = measured.filter((file) => file.bytes > limit.bytes).length;
    const size = namedSize(limit.bytes);
    const stands =
      measured.length > 1
        ? translate(language, 'ask.size.moreOf', { right: more, count: measured.length, limit: size })
        : translate(language, more ? 'ask.size.more' : largest.bytes < limit.bytes ? 'ask.size.less' : 'ask.size.same', { limit: size });
    return { say: `${sizes(limit.bytes)} ${stands}`, known: true };
  }
  const fits = (bytes: number) => !limit || (limit.way === 'under' ? bytes < limit.bytes : limit.way === 'atMost' ? bytes <= limit.bytes : bytes > limit.bytes);
  const right = measured.filter((file) => fits(file.bytes)).length;
  const yes = !limit ? '' : `${translate(language, right === measured.length ? 'ask.size.yes' : 'ask.size.no')} `;
  const some = limit && right > 0 && right < measured.length ? `${translate(language, 'ask.size.some', { right, count: measured.length })} ` : '';
  return { say: (some || yes) + sizes(limit?.bytes ?? null), known: true };
}
