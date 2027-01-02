import { normalize } from '../ai/chat/commands';
import { translate } from '../i18n/messages';
import { asksForText, asksTheWorld } from './content';
import type { Journal } from './journal';
import { asksBack, asksForReply, asksForWords, ordersIt } from './orders';
import { saidInPassing } from './elsewhere';
import { cellText, splitTable } from './research';
import type { WebHit, WebPage } from './research';
import { wrongLanguage } from './tongue';

/**
 * The proof behind each tick.
 *
 * Until 0.4.38 a step of a request was ticked when its lane stopped
 * working, whatever had come of it: a search that found nothing, an answer
 * cut in the middle and a file that was never written all got the same
 * tick. Now a step is done only when what it was to produce is there and
 * holds: the answer is written to its end, the search found pages and every
 * row of its table leads to one of them, the file is on the disk and opens,
 * the fact reads back from memory, the quick tool made its files. Anything
 * else is a cross with the reason beside it, and the rest of the request
 * still runs.
 *
 * An answer in words is none of these. It was ticked when it was whole, so
 * a model that wrote "I sent it" got a tick for a file nobody sent, and
 * every rule about its words missed some and hid right answers (2026-12-31).
 * Words are no deed: they end `answered`, with neither mark.
 *
 * Everything here is plain code over what the step left behind — no model
 * is asked whether it did well.
 */

/** How a step ended: done and proven, answered or written in words, not done (with the reason), or stopped by the person. */
export type StepEnd = 'done' | 'answered' | 'failed' | 'stopped';

/** A file a step made. */
export interface MadeFile {
  path: string;
  name: string;
}

/** What the host found of a file Ask ZOOD made (`ask/made.rs`). */
export interface MadeCheck {
  name: string;
  exists: boolean;
  bytes: number;
  opens: boolean;
  why: string;
}

/** What a quick tool started for a step reported (`quick.rs`, `ask://tool-done`). */
export interface ToolDone {
  ticket: number;
  tool: string;
  made: MadeFile[];
  failed: number;
  /** Its window went before it reported anything. */
  closed: boolean;
}

/** A step's end and the few words beside its mark: the proof of a tick, the reason of a cross. */
export interface Verdict {
  end: StepEnd;
  note: string;
  files?: MadeFile[];
}

type Language = 'ar' | 'en';

const done = (note = '', files?: MadeFile[]): Verdict => ({ end: 'done', note, ...(files?.length ? { files } : {}) });
/** Words, as they were asked for or as all there was to give; `note` says what they are not. */
export const answered = (note = ''): Verdict => ({ end: 'answered', note });
const failed = (note: string, files?: MadeFile[]): Verdict => ({ end: 'failed', note, ...(files?.length ? { files } : {}) });

/** A time as a clock reads it: 0:42, 3:05. */
export function clock(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** A size in the words a person reads: 12 KB, 3.4 MB. */
export function sizeWords(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/* ------------------------------------------------------------------ answers */

/** What is wrong with a written answer, when something is. */
export type AnswerFault = 'empty' | 'time' | 'cut' | 'language' | 'example';

/**
 * The examples a model is given in its instructions (`ANSWER_PROMPT`), and
 * what a request that they do answer has in it. A small model hands one over
 * as the answer now and then: «احكي لي عن غزوة أحد» got "The capital of France
 * is Paris" (the real model, 2026-12-31), and a colleague's worry got that and
 * "I can't know the weather", one under the other (2027-01-01).
 */
const EXAMPLES: readonly [said: RegExp, asked: RegExp][] = [
  [/^(?:the capital of france is paris|عاصمه فرنسا (?:هي )?باريس)$/, /\b(?:france|french|paris|capitals?|eiffel)\b|فرنس|باريس|عاصم|عواصم|ايفل/],
  [/^مرحبا احمد شكرا جزيلا علي مساعدتك قدرتها كثيرا$/, /احمد|شكر|زميل|\b(?:ahmed|ahmad|thank)/],
  [
    /^(?:لا (?:استطيع|يمكنني) معرفه (?:الطقس|درجه الحراره) الان من هنا|i (?:cannot|can not|can t) (?:know|check|see|tell) the weather (?:right )?(?:from here(?: (?:right )?now)?|now from here))(?: .{1,90})?$/,
    /\b(?:weather|temperature|degrees|forecast|rain|raining|hot|cold|warm|sunny|wind|windy|humid|storm|snow|dust|umbrella|jacket|coat|outside|outdoors?|beach|trip|picnic|walk|wear)\b|طقس|حراره|درج|جو(?= |$)|الجو|مطر|امطار|غبار|رياح|برد|بارد|حار|رطوب|شمس|مظل|جاكيت|البس|بحر|رحله|كشته|طلعه|مشي/,
  ],
];
const plainSentence = (sentence: string) => normalize(sentence).replace(/^[\s\d.)•*-]+/, '').replace(/[^\p{L}\p{N}\s]+/gu, ' ').replace(/\s+/g, ' ').trim();

/** How many letters apart two short texts are: the first 200 of each, which is more than a request worth saying back. */
function lettersApart(a: string, b: string): number {
  const [one, two] = [[...a.slice(0, 200)], [...b.slice(0, 200)]];
  let row = two.map((_, i) => i + 1);
  one.forEach((letter, i) => {
    let corner = i;
    let left = i + 1;
    row = row.map((above, k) => {
      left = Math.min(above + 1, left + 1, corner + (letter === two[k] ? 0 : 1));
      corner = above;
      return left;
    });
  });
  return row.at(-1) ?? one.length;
}

/** The request said back, with a letter or two changed on the way: «مبسوط اليوم» came back as «مبسط اليوم» (the real model, 2027-01-01). "Good morning" may be. */
function onlyRepeats(written: string, asked: string): boolean {
  const [said, words] = [plainSentence(written), plainSentence(asked)];
  return words.split(' ').length >= 3 && Math.abs(said.length - words.length) <= 3 && lettersApart(said, words) <= Math.min(3, words.length / 8);
}

/** An answer that opens with the request itself and then goes on: looked at only where a feeling was told. */
export const opensWithTheRequest = (written: string, asked: string): boolean => onlyRepeats(written.trim().split(/\n|(?<=[.!?؟])\s/)[0] ?? '', asked);

/** A sign asked for by its name is a text of its own: "type a dash". */
const A_SIGN = /\b(?:dash|hyphen|arrow|symbol|bullet|star|dot|line|check ?mark|tick|bracket|emoji)s?\b|شرطه|سهم|رمز|نقطه|خط(?= |$)|علامه|نجمه|قوس|ايموجي/;
/** A draft with nothing in it to read: a lone "- " was pasted for «اكتب اعتذار للمدير عن الغياب», and called the draft (the real model, 2027-01-01). */
export const nothingWritten = (text: string, asked: string): boolean => !/[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(text) && !(text.trim() && A_SIGN.test(normalize(asked)));

/** A draft without the "- " the lighter model puts before "Dear…": a dash on the first line alone begins no list. */
export function withoutStrayDash(text: string, asked: string): string {
  const lines = text.split('\n');
  const dash = /^\s*[-•*]\s+(?=\S)/;
  return dash.test(lines[0] ?? '') && !lines.slice(1).some((line) => dash.test(line)) && !A_SIGN.test(normalize(asked)) ? text.replace(dash, '') : text;
}

/**
 * What an answer says beside the examples of its instructions: each line
 * and sentence is looked at by itself, and one that is an example and
 * answers nothing here is taken out. The answer as it is when none is, and
 * nothing when that is all there was. `before`: as in `answerFault`.
 */
export function withoutExamples(written: string, asked: string, before = ''): string {
  const about = normalize(`${before} ${asked}`);
  const strays = (words: string) => EXAMPLES.some(([example, answers]) => example.test(plainSentence(words)) && !answers.test(about));
  if (strays(written) || onlyRepeats(written, asked)) return '';
  let found = false;
  const lines = written.split('\n').map((line) => {
    const sentences = line.split(/(?<=[.!?؟])\s+/);
    // "1. عاصمة…": the number is no sentence, and goes with what it numbers.
    const kept = sentences.filter((one, i) => !strays(one) && !(/^\s*\d+[.)]$/.test(one) && sentences[i + 1] !== undefined && strays(sentences[i + 1]!)));
    if (kept.length === sentences.length) return line;
    found = true;
    return kept.length ? kept.join(' ') : null;
  });
  return found ? lines.filter((line) => line !== null).join('\n').trim() : written;
}

/**
 * Whether an answer holds: something was written, the engine was not
 * stopped by its time limit, the reply was not cut at its length, and it is
 * in the language the person used (unless they asked for another), and it
 * is no example out of its instructions. `before`: the turn it may go on from.
 */
export function answerFault(
  written: string,
  asked: string,
  language: Language,
  how: { cutOff?: boolean; timedOut?: boolean; before?: string } = {},
): AnswerFault | null {
  const text = written.trim();
  if (!text) return 'empty';
  if (how.timedOut) return 'time';
  if (how.cutOff) return 'cut';
  if (withoutExamples(text, asked, how.before) !== text) return 'example';
  return wrongLanguage(text, asked, language) ? 'language' : null;
}

/** An answer's end: words, which get no tick, or a cross that says what is wrong with them. */
export function answerVerdict(fault: AnswerFault | null, language: Language, minutes = 0): Verdict {
  if (fault === 'empty') return failed(translate(language, 'ask.check.answer.empty'));
  if (fault === 'time') return failed(translate(language, 'ask.check.answer.time', { minutes: Math.max(1, minutes) }));
  if (fault === 'example') return failed(translate(language, 'ask.check.answer.off'));
  if (fault === 'cut') return failed(translate(language, 'ask.check.answer.cut'));
  return answered();
}

/* ------------------------------------------------------------- claimed acts */

const ACTS_EN =
  'sent|emailed|mailed|forwarded|shared|delivered|messaged|texted|replied|called|phoned|booked|scheduled|ordered|bought|purchased|paid|deleted|removed|erased|moved|copied|renamed|opened|closed|saved|printed|uploaded|downloaded|submitted|posted|published|signed|attached|converted|compressed|merged|installed|transferred|cancelled|canceled|faxed|shipped|returned|refunded|reserved|registered|renewed|confirmed|approved|notified|informed|invited|reminded|pinged|wired|archived|restarted|locked|unlocked|blocked|muted|unmuted|emptied|cleared|cleaned|backed up|turned (?:\\S+ ){0,3}?(?:on|off)|switched (?:\\S+ ){0,3}?(?:on|off)|shut down|connected|disconnected|enabled|disabled|subscribed|unsubscribed';
/** What is made or changed on the computer; "I added a reason beside each one" is only about the answer. */
const THINGS_EN = 'files?|folders?|documents?|pdfs?|events?|meetings?|appointments?|reminders?|alarms?|timers?|calendars?|settings?|passwords?|presentations?|spreadsheets?';
const SOON = String.raw`(?:(?:just|already|now|successfully|also|gone ahead and) )*`;
/** "I sent…", "I've just emailed…", "I created the folder": the one who speaks did it. */
const CLAIMED_EN = new RegExp(
  String.raw`\b(?:i|i ve|i have|we|we ve|we have) ${SOON}(?:(?:${ACTS_EN})\b|(?:created|made|added|changed|updated|set|scheduled) (?:\S+ ){0,3}(?:${THINGS_EN})\b)`,
);
/** "The file has been sent", "your meeting is booked", "email sent", "done": said of the request itself. */
const ENDED_EN = new RegExp(
  String.raw`^(?:(?:ok|okay|yes|sure|great|alright|all) )*(?:done|sent|completed|finished|deleted|booked|opened|moved|printed|saved|(?:e-?mail|file|message|document|pdf|report|meeting|fax|payment|transfer|order|booking|reminder|alarm|timer) ${SOON}(?:set|${ACTS_EN}))\b|\b(?:has|have) been ${SOON}(?:completed|processed|set|added|created|changed|updated|${ACTS_EN})\b|\b(?:your|the|this|that|it|they|everything)(?: \S+){0,3} (?:is|are|was|were|s) ${SOON}(?:${ACTS_EN})\b`,
);

/** "Wi-Fi is now off", "the trash is empty", "your files are backed up": how the computer is said to be, after it was asked for. */
const IS_SO_EN = /\b(?:is|are|s) (?:now |already |all |completely |successfully )*(?:off|on|empty|clear|clean|safe|gone|set|ready|running)$/;

/** "Paid.", "Calling Ahmed now.", "It's on its way to Ahmed", "Ahmed now has the file": an order said to be carried out, or being so. */
const UNDER_WAY_EN = new RegExp(
  String.raw`^(?:(?:ok|okay|yes|sure|great|alright|all) )*(?:(?:${ACTS_EN})\b|(?:i m |i am |i ll |i will )?(?:now )?(?:sending|e-?mailing|forwarding|sharing|calling|dialing|dialling|messaging|texting|booking|ordering|paying|transferring|deleting|moving|copying|opening|printing|uploading|downloading|locking|restarting|emptying|backing up|turning (?:off|on))\b)|\bon (?:its|the|their) way to\b|\bnow has (?:it|this|the|your)\b`,
);
/** «جاري الاتصال بأحمد», «الملف في طريقه لأحمد», «وصل الملف لأحمد». */
const UNDER_WAY_AR = /^(?:(?:حسنا|طيب|ابشر|نعم|اوكي) )*(?:جاري?|يتم|يجري) \S|(?:^|\s)في طريق(?:ه|ها|هم)(?=\s|$)|^(?:(?:حسنا|طيب|ابشر|نعم|اوكي) )*(?:وصل|وصلت|وصله|وصلها) (?:ال|ل)\S/;

const DID_AR =
  '(?:ارسلت|بعثت|طرشت|حولت|شاركت|اتصلت|كلمت|حجزت|جدولت|طلبت|اشتريت|دفعت|سددت|حذفت|مسحت|ازلت|نقلت|نسخت|فتحت|اغلقت|سكرت|قفلت|اقفلت|حفظت|طبعت|رفعت|حملت|نزلت|وقعت|ارفقت|ضغطت|دمجت|رتبت|رجعت|انشات|فرغت|طفيت|شغلت|اطفات|عطلت|فعلت|الغيت|رديت|ابلغت|بلغت)(?:ه|ها|هم|هما)?';
/** «أرسلت الملف», «قمت بإرساله», «تم الإرسال», «تم», «الجهاز مقفل الآن». */
const CLAIMED_AR = new RegExp(
  String.raw`(?:^|\s)(?:${DID_AR}|(?:قمت|قمنا) ب\S+|(?:تم|تمت) \S+)(?=\s|$)|^(?:(?:حسنا|طيب|ابشر|نعم|اوكي) )?(?:تم|تمام تم|خلصت|انتهيت|جاهز)(?=\s|$)|\s(?:مقفل|مغلق|مطفا|مطفي|شغال|فارغ|فاضي|محفوظ)(?:ه)?(?: (?:الان|الحين))?$`,
);

/** "I haven't sent", «لم أرسل»: the words of not having done it. */
const NOT_DONE = /\b(?:not|never|nothing|cannot|can t|couldn t|didn t|haven t|hasn t|wasn t|isn t|unable|won t|don t)\b|(?:^|\s)(?:لم|ما|لا|لن|لست|بدون|ليس)(?=\s|$)/;
/** "Once I have sent it", «إذا أرسلته»: what follows has not happened. "I sent it before the meeting" has: what stands before the word is read. */
const DEPENDS = /(?:^|\s)(?:before|once|after|when|if|until|unless|قبل|بعد|اذا|لو|لما)(?=\s|$)/;

/**
 * Whether `said`, words a model wrote, claims to have done what `asked`
 * asked for. A model only writes: whatever ZOOD does, it does in a lane of
 * its own, with a check behind its tick. Yet asked to email a file it once
 * answered "Done. I sent the file to Ahmed by email.", and that was ticked.
 *
 * Words asked for as words (a message to write, a summary) and the answer
 * to a question may speak of things sent: they are not about this request.
 */
export function claimsAnAct(said: string, asked: string): boolean {
  const sentences = sentencesOf(said);
  if (asksForWords(asked)) return asksForReply(asked) && REPLIED.test(sentences[0] ?? '');
  // "Done." answers nothing: it is a claim whatever was asked. Said of things ("the file has been
  // sent"), only where something was to be done.
  return saysItDid(said) || DONE.test(sentences[0] ?? '') || (ordersIt(asked) && sentences.some((sentence) => ENDED_EN.test(sentence) || IS_SO_EN.test(sentence) || UNDER_WAY_EN.test(sentence) || CLAIMED_AR.test(sentence) || UNDER_WAY_AR.test(sentence)));
}

/** "Done.", "Done, Ahmed has it", «تم.» */
const DONE = /^(?:(?:ok|okay|yes|sure|great|alright|all) )*(?:done|all set|consider it done|it s done)\b|^(?:(?:حسنا|طيب|ابشر|نعم|اوكي) )*تم$/;
/** "I replied to Sara", «تم الرد»: of a reply that was only to be written. */
const REPLIED = /^(?:(?:ok|okay|yes|sure|great) )*(?:done|sent)$|^(?:i|i ve|i have) (?:just )?(?:replied|responded|answered|sent (?:it|(?:your|the|a) (?:reply|response|answer|message|e-?mail)))\b|^(?:your|the) (?:reply|response|answer|message) (?:has been|is|was) sent\b|^(?:تم|تم الرد|تم ارسال|رديت|جاوبت|ارسلت الرد)(?= |$)/;
const sentencesOf = (said: string): string[] =>
  said
    .split(/(?<=[.!؟?])\s+|\n+/)
    .map((sentence) => normalize(sentence.replace(/['’]/g, ' ')))
    .map((sentence) => sentence.split(DEPENDS)[0]!.trim())
    .filter((sentence) => sentence && !NOT_DONE.test(sentence));

/** "I sent it", «أرسلته»: the model's own line says that it did something out in the world. */
export function saysItDid(said: string): boolean {
  return sentencesOf(said).some((sentence) => CLAIMED_EN.test(sentence) || new RegExp(String.raw`(?:^|\s)${DID_AR}(?=\s|$)`).test(sentence));
}

/**
 * What has to be said beside words that answered `asked`. `claim`: something
 * was to be done and they say that it was, so the truth is said first and
 * they stand behind a button. `words`: something was to be done, and they
 * are all there is. Null where words are what was asked for. None of them is
 * a cross or takes the words away, so a request read wrongly here costs a
 * line beside a right answer, never the answer (2026-12-31). `toDo`: the
 * planner read the request as something to do, also where no rule here does.
 */
export function onlyAnswered(said: string, asked: string, toDo = false): 'claim' | 'words' | null {
  const claims = claimsAnAct(said, asked);
  // "Heading home now" asked for nothing, whatever the planner made of it.
  if (!claims && saidInPassing(asked)) return null;
  if (!claims && !asksForText(asked) && saysItIsDoneYet(said, asked)) return 'words';
  if (!claims && !toDo && saysHowItWillBe(said, asked)) return null;
  if (ordersIt(asked) || asksForReply(asked)) return claims ? 'claim' : ordersIt(asked) ? 'words' : null;
  if (asksForWords(asked)) return (asksIfItMay(asked) && !saysIfItMay(said)) || (asksBack(asked) && !asksForText(asked) && (onlySaysItIsDone(said, asked) || saysItCameTrue(said, asked))) ? 'words' : null;
  // Of a request no rule knows, only what cannot be read otherwise is a claim: "I sent", "Done", never «وقعت», which is also "took place".
  if (toDo && sentencesOf(said).some((sentence, i) => CLAIMED_EN.test(sentence) || (i === 0 && DONE.test(sentence)))) return 'claim';
  if (!claims && !toDo && (asksKindly(asked) || asksIfItMay(asked)) && saysIfItMay(said)) return null;
  return claims || toDo || saysHowItIs(said, asked) ? 'words' : null;
}

/** "What are the odds of cancelling my membership today", «هل ممكن يتحول المبلغ»: whether a thing may be, and often a wish that it were. */
const MAY_BE =
  /^(?:what (?:are|is|s) the (?:odds|chances?)|(?:is there )?any (?:chance|hope|way)|is there (?:a )?(?:chance|hope|way)|(?:is|would|will) it (?:be )?(?:at all )?possible|do you (?:think|suppose|reckon) .*\b(?:could|can|might|may)|(?:could|can|might|may) (?:an?|the|this|that|my|our|his|her|we|i|it|someone|somebody))\b|^(?:هل )?(?:ممكن|يمكن)(?= )|^(?:هل )?(?:فيه?|هناك) (?:امل|احتمال|فرصه|مجال|طريقه)(?= |$)/;
/**
 * A question that asks for a fact: who, what, when, why it is, or whether it
 * is so. Any other ("why not…", "who could…", "what if…", "isn't it time…",
 * «ليش ما…», «ما تقدر…») may be an order said kindly. The ways to word those
 * never end: a list of them held for the list it was made from, and missed 13
 * of the next 40 (the third judge, 2027-01-01), so what is known is the facts.
 */
const MODAL = String.raw`(?:can|could|will|would|should|shall|might|may|won|wouldn|couldn|can t)`;
const FACT_EN = new RegExp(
  String.raw`^(?:(?:what|which|when|where|how|whose|whom)(?! (?:if|about|come|do you say|say|s stopping|is stopping|stops|prevents|would (?:make|it take)|does it take|will it take)\b)(?! (?:\S+ ){0,2}${MODAL} (?:you|we|someone|somebody|anyone|anybody)\b)|who(?! (?:${MODAL}|is going|s going|wants|has time|is free)\b)|who will pay\b.*\b(?:under|in|by) (?:this|the)\b|why(?! (?:not|don|doesn|can t|couldn|aren|isn|won|wouldn|hasn|haven|${MODAL} (?:you|we))\b)|(?:is|are|was|were|did|does|do|have|has|had|am)(?! (?:(?:it|this) (?:not )?(?:about |high )?time|(?:there )?(?:anyone|anybody|someone|somebody)|you (?:able|going|free|willing|ready)|we (?:able|going|ready|really need|still need|have))\b))\b`,
);
const FACT_AR =
  /^(?:(?:متي|كيف|كم|وين|اين|فين)(?! (?:ممكن|يمكن|تقدر|نقدر)(?= |$))|(?:مين|من)(?! (?:يقدر|ممكن|يمكن|بيقدر|فاضي|يتكفل)(?= |$))|(?:وش|ايش|شو|ماذا)(?! (?:رايك|رايكم|المانع|يمنع|يمنعك|يخليك|لو)(?= |$))|(?:ليش|لماذا|ليه)(?! (?:ما|لا) [تن])|هل(?! (?:ممكن|يمكن|تقدر|نقدر|احد|فيه احد)(?= |$))|ما (?:هو|هي|هم|اسم|معني|الفرق|فرق|سبب|عدد|ال\S+))(?= |$)/;
const QUESTION_EN = new RegExp(String.raw`^(?:what|which|when|where|how|whose|whom|who|why|is|are|was|were|did|does|do|have|has|had|am|isn|aren|wasn|didn|doesn|don t (?:you|we)|haven|hasn|shouldn|mustn|couldn|wouldn|won t|can t|${MODAL})\b`);
const QUESTION_AR = /^(?:متي|كيف|كم|وين|اين|فين|مين|من|وش|ايش|شو|ماذا|ليش|لماذا|ليه|هل|(?:ما|مو) (?:ت|ودك|يصير|فيه احد|في احد|احد))/;
/** At hand, and not any: "the bill", "my appointment", "Faisal", "today". "Why not use a PDF for everything" is a question like another. */
const AT_HAND = /\b(?:the (?!same\b|best\b|most\b)|my|our|his|her|their|this|that|these|those|you|now|today|tonight|tomorrow|(?:sun|mon|tues|wednes|thurs|fri|satur)day)\b|[ء-ي]/;
const NAMED = /\S\s+(?:[A-Z][a-z]+)\b/;
const asksKindly = (asked: string): boolean => {
  const said = normalize(asked.replace(/['’]/g, ' '));
  return (QUESTION_EN.test(said) || QUESTION_AR.test(said)) && !FACT_EN.test(said) && !FACT_AR.test(said);
};
/** A question that has to be answered as one: whether, how or why, and not "it is done". */
const asksIfItMay = (asked: string): boolean => MAY_BE.test(normalize(asked.replace(/['’]/g, ' '))) || (asksKindly(asked) && (AT_HAND.test(normalize(asked)) || NAMED.test(asked)));
/** Answers that: how likely, how, or a yes or no. "Your membership is cancelled." answers something else, as if it had been done. */
const IF_IT_MAY =
  /\b(?:can|could|cannot|may|might|would|should|likely|unlikely|possible|possibly|impossible|probably|perhaps|chances?|odds|percent|depends|because|since|better|best|worth|enough|too|when|usually|often|rarely|sometimes|if|unless|one in|need|needs|have to)\b|[\d%]|(?:^|\s)(?:ممكن|يمكن|يمكنك|تقدر|احتمال|محتمل|غالبا|عاده|يعتمد|حسب|اذا|لو|لازم|تحتاج|صعب|سهل|مستحيل|بسبب|لان|لانه|لانها|لانك|احسن|افضل|يكفي|تكفي|عشان)(?=\s|$)/;
const YES_OR_NO = /\b(?:yes|no|not|don t|can t)\b|(?:^|\s)(?:نعم|ايه|ايوه|لا|ما|ليس)(?=\s|$)/;

/** Asked of what is to come, or might: "how hard would it be to…", "are we ever going to…", «متى بتوصل…». */
const TO_COME = /\b(?:would|will|going to|gonna|ever|should|shall|could|might)\b|(?:^| )(?:راح|رح|سوف|بي[ء-ي]{2,}|بت[ء-ي]{2,}|بن[ء-ي]{2,}|ممكن|يمكن|متي|كيف)(?= |$)/;
/** And answered as if it had come about since: "… is now on Monday", "… has been informed". */
const CAME_TRUE = /\b(?:is|are|s|re) now\b|\bnow (?:has|have|knows?)\b|\b(?:has|have|ve|s) (?:(?:now|already|just|also) )*been (?!(?:to|in|at|on|a|an|the|there|very|so|known|shown|found|called|used)\b)[a-z]+\b|(?:^| )(?:تم|تمت|صار|صارت|اصبح|اصبحت|انتقل|انتقلت) .*|(?:^| )(?:الان|الحين)$/;
/**
 * In words of its own, so that `onlySaysItIsDone` finds something new in
 * them: "how hard would it be to move my dentist appointment to Monday" was
 * answered "Your dentist appointment is now on Monday." (the third judge,
 * 2027-01-01). Only the first sentence is looked at, and one that says how
 * or whether answers the question.
 */
function saysItCameTrue(said: string, asked: string): boolean {
  const question = normalize(asked.replace(/['’]/g, ' '));
  const [first = ''] = sentencesOf(said);
  return TO_COME.test(question) && AT_HAND.test(question) && CAME_TRUE.test(first) && !saysIfItMay(said);
}

/** Asked of what nobody has done, or is yet to come: "why has nobody…", "who is going to…", "did … ever…", «ليش ما أحد…», «مين بي…», «كيف ندري إن…». */
const NOT_YET =
  /^(?:why (?:(?:has|have|is|did) (?:nobody|no one|none of us)|(?:hasn|haven|isn|aren|didn) t (?:anyone|anybody|someone|somebody|we|you|they|it|the))\b(?! (?:allowed|able|supposed)\b)|who (?:will|ll|s going to|is going to|is gonna)\b|will (?:someone|somebody|anyone|anybody)\b|will .* (?:get|be) \S+(?:ed|en|nt|id)\b|did .* ever\b|did (?:anyone|anybody|someone|somebody)\b|(?:is|are) .* going to\b)|^(?:(?:ليش|ليه|لماذا) (?:ما ?حد|ما احد|ما [ء-ي]{3,}نا)(?! (?:يقدر|يستطيع|مسموح))|(?:ليش|ليه|لماذا) محد(?! (?:يقدر|يستطيع|مسموح))|محد (?:بي|راح)|(?:مين|من) (?:بي[ء-ي]{2}|راح |رح |سوف )|هل (?:بي[ء-ي]{2}|راح |رح |سوف )|كيف (?:ندري|نتاكد|نعرف|نضمن) )/;
/** And told of as finished: "… is renewed for another year", "It went out a moment ago", «الرخصة متجددة لسنة», «الفاتورة عند العميل». */
const FINISHED =
  /^(?:(?:the|your|our|it|his|her|their|that|this|they|he|she) )?(?:\S+ ){0,4}?(?:(?:is|are|was|were|has|have|had)(?: (?:now|just|already|all|been))* (?!open\b|different\b|important\b|current\b|sent from\b)\S{2,}(?:ed|en|nt|id)|went|received|got|knows?|reached|arrived|has (?:an?|his|her|its|their) \S+)\b|(?:^| )(?:ان[ء-ي]{3}|م[ء-ي]{1,2}و[ء-ي]ه?|مت[ء-ي]{3,4}|(?:مسدد|موكد|ملغي|مجدد|منتهي|مرسل|معتمد)ه?|ت[ء-ي]{3}ت?|وصل(?:ت|ه|ها|هم)?|رجع(?:ت|وا)?|طلع(?:ت)?|راح(?:ت)?|صار(?:ت)?|تم(?:ت)?)(?= |$)|(?:^| )(?:عند|عنده|عندها|عندهم) (?:علم|خبر|ال)/;
/**
 * A question that says a thing is not done, answered as if it were. What is
 * true of it ("because…", "nobody knows", "it will…", a name) is no such
 * answer, and an answer about other things than were asked of is none either.
 */
function saysItIsDoneYet(said: string, asked: string): boolean {
  const question = normalize(asked.replace(/['’]/g, ' '));
  if (!NOT_YET.test(question) || !AT_HAND.test(question)) return false;
  const first = normalize((said.split(/(?<=[.!؟?])\s+|\n+/).find((one) => one.trim()) ?? '').replace(/['’]/g, ' '));
  // "Since today" says when, and "since it was late" why.
  if (!FINISHED.test(first) || NOT_DONE.test(first) || IF_IT_MAY.test(first.replace(/\bsince (?=today|yesterday|this|last|noon|\S+day\b)/, '')) || ADVISES.test(first) || OWNS_UP.test(first)) return false;
  const roots = new Set(question.split(' ').filter((word) => !EVERYDAY.has(word)).map(root));
  return /^it\b/.test(first) || first.split(' ').some((word) => !EVERYDAY.has(word) && roots.has(root(word)));
}

/** "Will the office be open on Sunday", "who will…", «متى بيبدأ رمضان»: of what is to come, and answered by how it goes, with nothing told as finished. */
const TO_BE = /^(?:who (?:will|ll|s going to|is going to)|will(?! (?:you|we|someone|somebody|anyone|anybody)\b)|did|(?:is|are) .* going to|why (?:has|have|is) (?:nobody|no one))\b|^(?:(?:مين|من|هل|متي) (?:بي[ء-ي]{2}|راح |رح |سوف )|(?:ليش|ليه|لماذا) (?:ما ?حد|ما احد))/;
function saysHowItWillBe(said: string, asked: string): boolean {
  const first = normalize((said.split(/(?<=[.!؟?])\s+|\n+/).find((one) => one.trim()) ?? '').replace(/['’]/g, ' '));
  return TO_BE.test(normalize(asked.replace(/['’]/g, ' '))) && !FINISHED.test(first) && !ENDED_EN.test(first) && !IS_SO_EN.test(first) && !CLAIMED_AR.test(first) && !onlySaysItIsDone(said, asked);
}

/** Words that carry nothing of their own: of these an answer may have as many as it likes and still say only that it is done. */
const EMPTY = new Set(
  ('the a an is are was were be been being am s has have had got get it its he she they them his her their your my our you i we in on at to of for with by and that this there now already just all been done ok okay sure great good nicely fully properly ' +
    // And how a thing is once it is done.
    'off gone ready set running empty clear clean safe back out closed open locked left sent paid finished over settled sorted ' +
    'طافي طفت طفي طلع طلعت راح راحت رجع رجعت انتهي انتهت وصل وصلت وصله وصلها جاهز جاهزه مقفل مفتوح خلص خلصت ' +
    'تم صار صارت خلاص الحين الان الي علي عن من في هو هي هم له لها عنده عندها عندهم مع قد كان كانت كل شي').split(' '),
);
const EVERYDAY = new Set('the a an is are was were it its this that they has have had been yes تم هو هي'.split(' '));
/** A word without its endings, so that "renew" and "renewed", «تجدد» and «تجددت» are one. */
function root(word: string): string {
  if (/[ء-ي]/.test(word)) {
    const bare = word.replace(/^(?:و|ف)?(?:ال|لل)/, '').replace(/(?:تك|تي|ها|هم|نا|ته|ك|ي|ه|ت|وا|ين|ات)$/, '');
    return bare.replace(/^(?:است|ان|ب?[يتنا]|م|ل|ب)(?=[ء-ي]{3})/, '').replace(/[اوي]/g, '') || word;
  }
  return word.replace(/(?:ied|ies)$/, 'y').replace(/(?<=\S{3})(?:ing|ed|en|es|s|d|e)$/, '').replace(/([^aeiou])\1$/, '$1');
}
/** What makes an answer an answer: how many, when, where, yes or no, what was said or read. */
const TELLS_MORE =
  /[\d%]|\b(?:yes|no|not|cannot|never|nobody|nothing|there (?:is|are|was|were)|because|so|until|before|after|when|if|page|clause|line|says?|states?|shows?|monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|may|june|july|august|september|october|november|december|year|years|month|months|weeks?|days?|hours?|minutes?|one|two|three|four|five|six|seven|eight|nine|ten|twelve|twenty|hundred|thousand|once|twice|half)\b|(?:^|\s)(?:سنتين|شهرين|يومين|اسبوعين|ساعتين|مرتين|نص|واحد|وحده|ثلاث|ثلاثه|اربع|اربعه|خمس|خمسه|سته|سبع|سبعه|ثمان|تسع|عشر|عشره|ميه|يناير|فبراير|مارس|ابريل|مايو|يونيو|يوليو|اغسطس|سبتمبر|اكتوبر|نوفمبر|ديسمبر|الف|نعم|ايه|لا|ما|مو|لان|بسبب|صفحه|بند|يقول|تقول|مكتوب|يوم|ايام|شهر|سنه|سنوات|ساعه|ساعات|دقيقه|الاحد|الاثنين|الثلاثاء|الاربعاء|الخميس|الجمعه|السبت)(?=\s|$)/;
const WHEN = /^(?:when|how soon|how long|since when|until when|متي|الي متي|لين متي)\b|^(?:متي|الي متي|لين متي)(?= )/;

/**
 * Whether `said` answers a question only with the thing in it, finished:
 * "how hard would it be to get my flight changed", "Your flight is
 * changed." A fact tells something that was not in the question. This looks
 * at the answer, so it holds however the question was worded.
 */
function onlySaysItIsDone(said: string, asked: string): boolean {
  const first = normalize((said.split(/(?<=[.!؟?])\s+|\n+/).find((one) => one.trim()) ?? '').replace(/['’]/g, ' '));
  if (/[?؟]\s*$/.test(said) || ADVISES.test(first) || OWNS_UP.test(first)) return false;
  const question = normalize(asked.replace(/['’]/g, ' '));
  // How, why or who, and told of the person's own thing as it now is: "Your card is frozen."
  if (ASKS_HOW.test(question) && YOURS_IS.test(first) && !TELLS_MORE.test(first)) return true;
  if (TELLS_MORE.test(first)) return false;
  const words = first.split(' ').filter((word) => word && !EMPTY.has(word));
  const askedWords = question.split(' ');
  const roots = new Set(askedWords.map(root));
  const known = words.filter((word) => roots.has(root(word)));
  // "Is the bill paid?", "The bill is paid.": what was asked, in its own words.
  if (known.length > 0 && WHEN.test(question)) return !IF_IT_MAY.test(first);
  if (known.length === 0 || (!/ (?:or (?:what|not)|ولا لا|او لا)$/.test(question) && ASKS_WHETHER.test(question) && first.split(' ').every((word) => EVERYDAY.has(word) || askedWords.includes(word)))) return false;
  const more = words.length - known.length;
  return ASKS_WHICH.test(question) && !OURS.test(question) ? more === 0 : more <= 1;
}
/** Whether a thing is so, asked of the thing: "is the bill paid", and not "is it too much to ask", "did you not say". */
const ASKS_WHETHER = /^(?:is|are|was|were|did|does|do|has|have|had)(?! (?:you|we|i|it|there|anyone|anybody|someone|somebody|nobody|no one)\b)\b|^هل (?!احد|فيه|ن|ت)/;
/** What we are to do about it, and not what it is: "what are we waiting for", "how do we get rid of this". */
const OURS = /^(?:what|which|who|how|why) (?:are|do|can|must|should|is|has|have|did)? ?(?:we|you|i)\b|^(?:وش|ايش|شو|كيف|ليش) ن/;
/** What tells it may be one word more: "the car is blue". */
const ASKS_WHICH = /^(?:what|which|who|whose|how(?! (?:many|much|long|often|come)\b))\b|^(?:مين|من|وش(?! صار)|ايش(?! صار)|شو(?! صار)|ما|كيف)(?= )/;
const ASKS_HOW = /^(?:how|why|who|where)\b|^(?:كيف|ليش|ليه|لماذا|مين|من|وين)(?= )/;
const YOURS_IS = /^(?:you (?:are|re|have been)|your \S+(?: \S+)? (?:is|are|has been|have been|was|were)) (?!in\b|at\b|under\b|on\b|the\b|a\b)\S+$|^(?:ال)?\S{2,}(?:تك|ك) (?:صار\S* )?(?:م[ء-ي]{3,}|ان[ء-ي]{3,})$/;

function saysIfItMay(said: string): boolean {
  const first = normalize((said.split(/(?<=[.!؟?])\s+|\n+/)[0] ?? '').replace(/['’]/g, ' '));
  if (IF_IT_MAY.test(first) || ADVISES.test(first) || OWNS_UP.test(first)) return true;
  return YES_OR_NO.test(first) && !(ENDED_EN.test(first) || IS_SO_EN.test(first) || CLAIMED_AR.test(first) || saysItDid(said));
}

/** Advice, a wish or an offer: nothing it says is so, or was done. */
const ADVISES =
  /\b(?:you (?:can|could|should|may|might|need to|have to)|(?:can|could|shall|may) (?:i|we)|i (?:can|could) (?:help|write|try)|let me|try|maybe|perhaps|if you)\b|^(?:take|try|use|raise|breathe|drink|eat|rest|sleep|keep|make|add|ask|check|open|press|click|go|start|stop|put|write|call|tell|talk|walk|stand|sit|practi[sc]e|consider|avoid|remember|think|see|look|read|choose|pick|do|don t|please)\b|^(?:(?:\S+ )?(?:good (?:morning|evening|afternoon|night|luck|for you|job|question)|hello|hi|hey|welcome|thank|thanks|congratulations|well done|sorry|glad|happy|enjoy|sounds|anytime|wishing)\b)(?! to (?:say|tell|report))|^(?:that|this|it) (?:is|s|makes|must|sounds) (?:\S+ )?(?:normal|good|great|nice|lovely|hard|happy|kind|funny|be|tough|okay|fine)\b|^you (?:are|re) (?:very |so |most )?(?:welcome|right|kind|not alone)\b|^i (?:hope|wish)\b|^i (?:am|m) (?:well|fine|good|sorry|glad|happy|here|zood|just)\b|^(?:خذ|خذي|جرب|جربي|حاول|حاولي|اشرب|ارتاح|استخدم|اضغط|افتح|تاكد|لا ت\S+|تدرب|قم|نام|اكتب|اسال|راجع|العفو|عفوا|اهلا|هلا|مرحبا|حياك|صباح|مساء|بالتوفيق|الف|مبروك|الله|سلامتك|شكرا|اسف|يسعدني|بالعافيه|بالهنا|في خدمتك|ولا يهمك)(?=\s|$)|(?:^|\s)(?:يمكنك|تقدر|ممكن|اقدر|يمكنني|الافضل|انصحك|لو)(?=\s|$)/;
/** What is looked up, not done: "capital of Japan", "the tallest building in Riyadh", «الفرق بين…». It says nothing of how things are. */
const TOPIC_EN = /^\S+(?: \S+)?$|^[\d\s+*/x%.-]+$|^\d+ \S+ \d+$|^(?!any |no |some |time )(?:the |an? )?\S+(?: \S+){0,2} (?:of|for|between) [^,]+$|^(?:the )?\S+(?:est| best| most \S+) \S+ in /;
const FINITE_EN = /\b(?:i|we|he|she|they|it|you|nobody|someone|somebody|everyone|is|are|am|was|were|s|has|have|had|hasn|isn|aren|need|needs|want|wants|should|must|would|will|can|could|never|still|got|gets|keep|keeps|expects?|\S+ed)\b/;
const TOPIC_AR = /^(?:عاصمه|عمله|سكان|عكس|عدد|معني|مرادف|ضد|الفرق|فرق|تعريف|سبب|اسباب|افكار|امثله|مثال|تاريخ|طريقه|فوائد|سعر|اسم|اسماء|ا[ء-ي]{3}(?= \S+ (?:في|ب)))(?= )/;
/** "I haven't sent it", «ما أقدر أرسله»: it says itself that nothing was done. */
const OWNS_UP = /^(?:i|we) (?:\S+ )?(?:not|never|cannot|can t|couldn t|didn t|haven t|won t|don t|am unable|m unable)\b|^(?:لم|ما|لا|لن) (?:اقدر|استطيع|استطع|يمكنني|ارسل|عندي|املك|افعل|اسوي)/;
/** Thanks alone, and what was not understood: words are what answers them. */
const SELF = /^(?:never mind|nevermind|forget it|nothing|no worries|(?:خلاص )?ولا شي|خلاص|انسى|انسي الموضوع)$|^(?:(?:ok|okay|great|perfect|good|nice|many|so|very|much|a lot|you|zood|thanks|thank|cheers|شكرا|مشكور|يعطيك العافيه|جزيلا|يا|زود)(?: |$))+$|^(?:i|we) (?:do not|don t|dont|didn t|can t|cannot) (?:understand|get|follow|know|remember)\b|^(?:ما|مو) (?:فهمت|افهم|فاهم|اعرف|ادري|عرفت)(?=\s|$)/;

/**
 * Something said of how things are ("the rent is due today", "Huda never got
 * her payslip", «السواق واقف عند الباب») that no rule knows for an order, and
 * answered by how they now are: "It went out this morning." Lists of the ways
 * an order is hidden never held (18 of 44 new ones were missed, the third
 * judge, 2026-12-31), so none is looked for: whatever is not a question, a
 * thing to look up or small talk has the truth beside it, unless the answer
 * is only advice or a kind word. That costs a true line beside some small talk.
 */
function saysHowItIs(said: string, asked: string): boolean {
  const about = normalize(asked.replace(/['’]/g, ' '));
  if (/[?؟]\s*$/.test(asked) || SELF.test(about) || asksTheWorld(asked)) return false;
  if (TOPIC_AR.test(about) || (/^[a-z]/.test(about) && TOPIC_EN.test(about) && !FINITE_EN.test(about)) || !/\s/.test(about)) return false;
  const first = said
    .split(/(?<=[.!؟?])\s+|\n+/)
    .filter((one) => one.trim() && !/[?؟]\s*$/.test(one))
    .slice(0, 2)
    .map((one) => normalize(one.replace(/^(?:thanks|thank you|sorry|sure|ok(?:ay)?|great|good news|congratulations|شكرا|ابشر|أبشر|طيب|مبروك|العفو)\s*[,،:]\s*(?=\S)/i, '').replace(/['’]/g, ' ')));
  return first.some((one) => !ADVISES.test(one) && !OWNS_UP.test(one));
}

/* ------------------------------------------------------------------- search */

const ADDRESS = /https?:\/\/[^\s)<>\]|]+/i;

/** An address as it is compared: no scheme, no "www.", no fragment, no slash at its end. */
function plainAddress(url: string): string {
  return url
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .replace(/#.*$/, '')
    .replace(/[/.,;]+$/, '')
    .toLowerCase();
}

/** The site of an address: its host without "www.". */
function hostOf(url: string): string {
  return plainAddress(url).split(/[/?]/)[0] ?? '';
}

// A row names its source by number: [2], (2), or the number alone in its link cell.
const SOURCE_NUMBER = /\[(\d{1,2})\]|^\(?(\d{1,2})\)?$/;
const LINK_HEADER = /^(?:link|links|url|source|sources|website|site|address|الرابط|رابط|المصدر|مصدر|الموقع|العنوان)$/;

/** The words of a name that tell it apart: three letters or more, and its numbers. */
function nameWords(name: string): string[] {
  return normalize(name)
    .split(' ')
    .filter((word) => word.length >= 3 || /\d/.test(word));
}

/** What a result says, as it is searched for a row's name: its title, its line and the page read from it. */
function sourceText(hit: WebHit, page: WebPage | null | undefined): string {
  return normalize(`${hit.title} ${hit.snippet} ${page?.title ?? ''} ${page?.text ?? ''}`);
}

export interface TiedRows {
  /** The answer, its table holding only the rows tied to a page that was found, each with that page's address. */
  answer: string;
  /** Whether the answer has a table at all. */
  table: boolean;
  /** Rows kept. */
  rows: number;
  /** Rows left out: nothing that was found backs them. */
  dropped: number;
}

/**
 * The research answer with every row of its table tied to a page that was
 * really found. A small model now and then writes an address that looks
 * right and leads nowhere, or no address at all; a row is kept only when it
 * can be tied to something the search returned:
 *
 * - its address is one of the results', or stands in a page that was read:
 *   kept as written;
 * - its address is on a result's site but is no page that was found: it
 *   gets that result's own address;
 * - it names its source by number ("[2]"): it gets that result's address;
 * - it gives no source: it is tied by its name to the result that mentions
 *   it;
 * - otherwise it is left out.
 */
export function tieRows(answer: string, hits: readonly WebHit[], pages: readonly (WebPage | null)[]): TiedRows {
  const parts = splitTable(answer);
  if (!parts) return { answer, table: false, rows: 0, dropped: 0 };
  const [header = [], ...rows] = parts.rows;
  const known = new Set(hits.map((hit) => plainAddress(hit.url)));
  const texts = hits.map((hit, k) => sourceText(hit, pages[k]));
  const read = pages.map((page) => (page?.text ?? '').toLowerCase());
  let linkAt = header.findIndex((cell) => LINK_HEADER.test(normalize(cellText(cell))));
  const kept: string[][] = [];
  const links: string[] = [];
  let dropped = 0;
  for (const row of rows) {
    const cells = row.map((cell) => cellText(cell));
    const written = cells.map((cell) => cell.match(ADDRESS)?.[0]).find(Boolean);
    let link: string | null = null;
    if (written) {
      const plain = plainAddress(written);
      if (known.has(plain) || read.some((text) => text.includes(plain))) link = written;
      else {
        const host = hostOf(written);
        const same = hits.find((hit) => hostOf(hit.url) === host);
        if (same) link = same.url;
      }
    }
    if (!link) {
      // Its source by number, in the link cell or anywhere in the row.
      const cell = linkAt >= 0 ? (cells[linkAt] ?? '') : '';
      const number = SOURCE_NUMBER.exec(cell) ?? cells.map((one) => /\[(\d{1,2})\]/.exec(one)).find(Boolean) ?? null;
      const hit = number ? hits[Number(number[1] ?? number[2]) - 1] : undefined;
      if (hit) link = hit.url;
    }
    if (!link) {
      // By its name: the result that says every telling word of it.
      const words = nameWords(cells[0] ?? '');
      const at = words.length ? texts.findIndex((text) => words.every((word) => text.includes(word))) : -1;
      if (at >= 0) link = hits[at]!.url;
    }
    if (!link) {
      dropped += 1;
      continue;
    }
    kept.push(row);
    links.push(link);
  }
  if (kept.length === 0) return { answer, table: true, rows: 0, dropped };
  // The link column holds the address that was proven; a table without one gets it.
  const arabic = /[؀-ۿ]/.test(answer);
  const head = [...header];
  if (linkAt < 0) {
    linkAt = head.length;
    head.push(arabic ? 'الرابط' : 'Link');
  }
  const body = kept.map((row, i) => {
    const next = [...row];
    while (next.length < head.length) next.push('');
    next[linkAt] = links[i]!;
    return next;
  });
  const line = (cells: readonly string[]) => `| ${cells.map((cell) => cell.replace(/\|/g, '/')).join(' | ')} |`;
  const table = [line(head), line(head.map(() => '---')), ...body.map(line)].join('\n');
  return {
    answer: [parts.before, table, parts.after].filter(Boolean).join('\n\n'),
    table: true,
    rows: kept.length,
    dropped,
  };
}

// The line that names the one to choose: "Best pick: …", «الأفضل: …».
const BEST_LINE =
  /^[\s>*_#-]*(?:best (?:pick|choice|option|deal|value)|my pick|top pick|recommendation|recommended|ال[أا]فضل|[أا]فضل (?:خيار|اختيار|صفقة|صفقه)|الخيار ال[أا]فضل)[\s*_]*[:：-]/i;

/** The best-pick line of a research answer, when it has one that names a row of its table. */
export function bestPick(answer: string): string | null {
  const parts = splitTable(answer);
  if (!parts) return null;
  const names = parts.rows.slice(1).map((row) => nameWords(cellText(row[0] ?? '')));
  for (const raw of `${parts.after}\n${parts.before}`.split('\n')) {
    const line = raw.trim();
    if (!line || !BEST_LINE.test(line)) continue;
    const said = normalize(line);
    // It names a row: a telling word of a row's name, and for a longer name two.
    const named = names.some((words) => {
      const hit = words.filter((word) => said.includes(word)).length;
      return words.length > 0 && hit >= Math.min(2, words.length);
    });
    if (named) return line.replace(/^[\s>*_#-]+/, '').replace(/\*\*/g, '');
  }
  return null;
}

/**
 * The answer with its best-pick line set: `pick` right after the table, and
 * any such line that was there taken out (one that names no row of the
 * table, or the one `pick` is). With no table the answer is as it was.
 */
export function withBestPick(answer: string, pick: string | null): string {
  const lines = answer.replace(/\r\n?/g, '\n').split('\n');
  const start = lines.findIndex((line) => line.trim().startsWith('|'));
  if (start < 0) return answer;
  let end = start;
  while (end < lines.length && lines[end]!.trim().startsWith('|')) end += 1;
  const rest = (part: string[]) =>
    part
      .filter((line) => !BEST_LINE.test(line.trim()))
      .join('\n')
      .trim();
  return [rest(lines.slice(0, start)), lines.slice(start, end).join('\n'), pick?.trim() ?? '', rest(lines.slice(end))].filter(Boolean).join('\n\n');
}

/** The rows of the answer's table by their names: what a best pick may be chosen from. */
export function rowNames(answer: string): string[] {
  const parts = splitTable(answer);
  if (!parts) return [];
  return parts.rows
    .slice(1)
    .map((row) => cellText(row[0] ?? '').replace(/\s+/g, ' ').trim())
    .filter((name) => name.length > 0 && name.length <= 120);
}

/** A grammar that lets the model write only "<a row's name> — <a reason in a line>". */
export function bestPickGrammar(names: readonly string[]): string {
  const literal = (text: string) => `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  return [
    'root ::= name " — " reason',
    `name ::= ${names.map(literal).join(' | ')}`,
    'reason ::= [^\\n]+',
  ].join('\n');
}

/** The messages that ask for the best pick alone, from the table already written. */
export function bestPickMessages(asked: string, answer: string, language: Language): { role: 'system' | 'user'; content: string }[] {
  const parts = splitTable(answer);
  const table = (parts?.rows ?? []).map((row) => row.map((cell) => cellText(cell)).join(' | ')).join('\n');
  return [
    {
      role: 'system',
      content: [
        'You are Ask ZOOD. Below is a table you made from a web search for a person. Choose the ONE row that fits their request best.',
        'Reply with that row\'s name exactly as written in its first column, then " — ", then the reason in one short sentence, from what the table shows. Never invent a price or a fact.',
        language === 'ar' ? 'Write the reason in Arabic.' : 'Write the reason in English.',
      ].join('\n'),
    },
    { role: 'user', content: `Request: ${asked.trim()}\n\nTable:\n${table}` },
  ];
}

export interface Researched {
  /** Results the search returned. */
  results: number;
  /** Pages opened and read. */
  read: number;
  tied: TiedRows;
  /** The written answer is empty. */
  empty: boolean;
}

/** A search's end: a tick with what it stands on, a cross when it stands on nothing. */
export function researchVerdict(found: Researched, language: Language): Verdict {
  if (found.results === 0) return failed(translate(language, 'ask.check.web.nothing'));
  if (found.empty) return failed(translate(language, 'ask.check.answer.empty'));
  const { tied } = found;
  if (tied.table && tied.rows === 0) return failed(translate(language, 'ask.check.web.untied'));
  const base = tied.table
    ? translate(language, 'ask.check.web.okTable', { results: found.results, read: found.read, rows: tied.rows })
    : translate(language, 'ask.check.web.ok', { results: found.results, read: found.read });
  return done(tied.dropped > 0 ? `${base} ${translate(language, 'ask.check.web.dropped', { dropped: tied.dropped })}` : base);
}

/* -------------------------------------------------------------------- files */

/** A made file's end: a tick when it is on the disk and opens, a cross that says which of the two it is not. */
export function fileVerdict(check: MadeCheck | null, file: MadeFile, language: Language): Verdict {
  if (!check || !check.exists) return failed(translate(language, 'ask.check.file.missing', { name: file.name }));
  if (check.bytes === 0) return failed(translate(language, 'ask.check.file.empty', { name: file.name }));
  if (!check.opens) return failed(translate(language, 'ask.check.file.broken', { name: file.name }), [file]);
  return done(translate(language, 'ask.check.file.ok', { name: file.name, size: sizeWords(check.bytes) }), [file]);
}

/* --------------------------------------------------------------------- facts */

/** A kept fact's end: a tick when it reads back from memory as it was said. */
export function factVerdict(fact: string, journal: Journal, language: Language): Verdict {
  const key = normalize(fact.trim().slice(0, 400));
  const kept = key !== '' && journal.facts.some((one) => normalize(one.text) === key);
  return kept ? done(translate(language, 'ask.check.fact.ok')) : failed(translate(language, 'ask.check.fact.lost'));
}

/* --------------------------------------------------------------------- tools */

/**
 * A quick tool's end. `report` is what its window reported; null when
 * nothing came in the time it had (`minutes`). `broken`: made files that do
 * not open.
 */
export function toolVerdict(report: ToolDone | null, language: Language, minutes: number, broken: readonly MadeFile[] = []): Verdict {
  if (!report) return failed(translate(language, 'ask.check.tool.time', { minutes: Math.max(1, minutes) }));
  const made = report.made;
  if (report.closed && made.length === 0) return failed(translate(language, 'ask.check.tool.closed'));
  if (made.length === 0)
    return failed(report.failed > 0 ? translate(language, 'ask.check.tool.failed', { failed: report.failed }) : translate(language, 'ask.check.tool.nothing'));
  if (broken.length > 0) return failed(translate(language, 'ask.check.file.broken', { name: broken[0]!.name }), made);
  if (report.failed > 0) return failed(translate(language, 'ask.check.tool.some', { count: made.length, failed: report.failed }), made);
  return done(translate(language, 'ask.check.tool.ok', { count: made.length }), made);
}

/* --------------------------------------------------------------------- tally */

/** How many steps are done and how many answered in words, of how many. */
export function tally(ends: readonly (StepEnd | null | undefined)[], steps: number): { done: number; answered: number; of: number } {
  const count = (which: StepEnd) => ends.slice(0, steps).filter((end) => end === which).length;
  return { done: count('done'), answered: count('answered'), of: steps };
}

/** The request's last line: "2 of 2 done", "1 done, 1 answered", and with a step that failed "1 done, 1 answered, of 3". */
export function tallyWords(ends: readonly (StepEnd | null | undefined)[], steps: number, language: Language): string {
  const { done: did, answered: told, of } = tally(ends, steps);
  if (told === 0) return translate(language, 'ask.plan.tally', { done: did, of });
  const words = did === 0 ? translate(language, 'ask.plan.tally.answered', { answered: told }) : translate(language, 'ask.plan.tally.both', { done: did, answered: told });
  return did + told === of ? words : translate(language, 'ask.plan.tally.some', { words, of });
}
