import { normalize } from '../ai/chat/commands';
import { schemaToGrammar } from '../ai/device/grammar';
import { examplesFor } from './style';
import type { WritingStyle } from './style';
import { arabicShare, writtenInAnother } from './tongue';

/**
 * Double tap: the window the person is working in is read, and the model
 * decides between drafting the reply they owe there — in their way of
 * writing, with what their notes and documents say — and, when the window
 * is not a conversation, suggesting what Ask ZOOD could do with it. The
 * reply is pasted where the cursor is and never sent (`ask_paste`).
 *
 * A model that reads pictures is shown the window itself; a text model is
 * given its words, read by the app's own recogniser in the island.
 */

export interface DraftContext {
  /** The app and title of the window in front. */
  app: string;
  title: string;
  /** The window's words when the model does not see it; empty when it does. */
  text: string;
  sees: boolean;
  style: WritingStyle;
  /** Lines found in the person's Library about this window. */
  documents: readonly DocumentLine[];
  /** Today, as the model is told it (dates in replies). */
  today: string;
  /** The person's own language (the app's): what ZOOD suggests is written in it, whatever the window is in. */
  language: 'ar' | 'en';
}

export interface DocumentLine {
  name: string;
  page: number;
  text: string;
}

export interface Draft {
  kind: 'reply' | 'suggest';
  /** One short sentence the island shows. */
  say: string;
  /** The reply, for `reply`. */
  text: string;
  /** Up to three requests the person can make with one click, for `suggest`. */
  ideas: string[];
}

/** How much of the window's words the model is given, in characters. */
export const WINDOW_BUDGET = 3200;
const EXAMPLES_BUDGET = 1600;
const DOCUMENTS_BUDGET = 800;

/**
 * The window's words cut to fit: its start (who, what about) and its end
 * (the newest message in most chats) when there is more than fits.
 */
export function fitWindowText(text: string, budget: number = WINDOW_BUDGET): string {
  const clean = text
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (clean.length <= budget) return clean;
  const head = Math.floor(budget * 0.35);
  return `${clean.slice(0, head).trim()}\n[…]\n${clean.slice(clean.length - (budget - head)).trim()}`;
}

/** What the person wrote about themselves and how they write, as the prompt says it. */
export function styleLines(style: WritingStyle): string[] {
  const lines: string[] = [];
  if (style.about.trim()) lines.push('About the person (they wrote this):', style.about.trim(), '');
  const examples = examplesFor(style, EXAMPLES_BUDGET);
  if (examples.length) {
    lines.push(
      'Messages the person wrote themselves — match their tone, length, greetings and sign-off:',
    );
    examples.forEach((example, k) =>
      lines.push(`<example ${k + 1}>`, example, `</example ${k + 1}>`),
    );
    lines.push('');
  }
  return lines;
}

/** Lines from the Library, as the prompt says them. */
export function documentLines(documents: readonly DocumentLine[]): string[] {
  if (documents.length === 0) return [];
  const lines = ["From the person's own documents (their ZOOD Library) — use only if relevant:"];
  let used = 0;
  for (const line of documents) {
    const text = `- ${line.name}, page ${line.page + 1}: ${line.text.trim()}`;
    if (used + text.length > DOCUMENTS_BUDGET) break;
    lines.push(text);
    used += text.length;
  }
  lines.push('');
  return lines;
}

// Apps that show a document, a sheet or files, never a conversation to answer.
const NO_CONVERSATION = /(?:\bword\b|winword|excel|powerpoint|powerpnt|acrobat|acrord|\bpreview\b|\bnumbers\b|\bpages\b|keynote|notepad|textedit|zood pdf|pdf reader|\bfinder\b|\bexplorer\b)/i;

/** Whether the app in front holds no message to answer: a document, a sheet, a file manager. */
export function holdsNoConversation(app: string): boolean {
  return NO_CONVERSATION.test(app);
}

/** The language a window's words are plainly in, or null when they are mixed or too few to tell. */
export function plainLanguage(text: string): 'ar' | 'en' | null {
  const arabic = text.match(/[ء-ي]/g)?.length ?? 0;
  const latin = text.match(/[A-Za-z]/g)?.length ?? 0;
  if (arabic + latin < 20) return null;
  const share = arabic / (arabic + latin);
  if (share >= 0.6) return 'ar';
  return share <= 0.15 ? 'en' : null;
}

export function draftSystemPrompt(context: DraftContext): string {
  const where = [context.app, context.title].filter(Boolean).join(' — ') || 'an app';
  // The ideas are the person's own next requests, so they are in the person's language: left to the
  // model, an Arabic sheet got English ideas. A reply stays in its conversation's language.
  const mine = context.language === 'ar' ? 'Arabic' : 'English';
  const ideas =
    context.language === 'ar'
      ? '«لخّص هذه الصفحة»، «ترجمها إلى الإنجليزية»، «اكتب بريدًا عنها»'
      : '"Summarise this page", "Translate it to Arabic", "Draft an email about it"';
  const lines = [
    `You are ZOOD, an assistant running on the person's own computer. They double-tapped a key while working in ${where}. Today is ${context.today}.`,
    context.sees
      ? 'The picture is that window.'
      : 'Below is the text of that window, read from the screen (it may have small reading mistakes and parts of the app around it).',
    '',
    'Decide one thing:',
    '- "reply": the window shows an email, chat or message the person should answer. Write, in "text", the reply the person themselves would send, in the first person, in the language the conversation is in: an Arabic message gets an Arabic reply, an English one an English reply. Only the message body: no subject line, and do not repeat the earlier messages. It is the message itself, ready to send: never write about writing one ("I will write a message…"), and never offer help in it. Words like "Type a message" or «اكتب رسالة» at the bottom of the window are the empty box where the reply goes, not something to answer. End with the person\'s own name only when the notes below give it; never sign as ZOOD or as an assistant. Put a short note of what you wrote in "say".',
    `- "suggest": the window is not a conversation to answer (a document, a web page, a form, a spreadsheet). In "say", say in one short sentence what you see and how you can help; in "ideas", give up to three short requests the person could ask you next (for example ${ideas}). Write "say" and "ideas" in ${mine}, the person's own language, whatever language the window is in. Leave "text" empty.`,
    // What the code can tell is not left to the model: the lighter one answered a policy in Word and a sheet in Excel as mail.
    ...(holdsNoConversation(context.app)
      ? [`${context.app} shows a document, a sheet or files, not a conversation: choose "suggest", unless the window plainly shows a message someone sent to the person.`]
      : []),
    '',
    ...styleLines(context.style),
    ...documentLines(context.documents),
    'Rules: never invent facts, numbers, dates, prices or promises that are not in the window, the notes or the documents; where a detail is unknown, leave it in square brackets, like [date] or [price]. Answer what was actually asked, politely and briefly, the way the person writes. Never say you are an AI.',
  ];
  return lines.join('\n');
}

/**
 * What "Write it again" adds to the request: the draft before, to be written
 * in other words. Without it the same request gets the same draft, word for
 * word (the engine picks its likeliest words when it is held to a shape).
 */
export function anotherDraft(previous: string): string {
  return `The person read this draft and asked for another one. Write it again in other words, not longer, by the same rules:\n<draft>\n${previous.trim().slice(0, 2000)}\n</draft>`;
}

// A note to the person where their own message was wanted: an offer to write or to help.
const ASSISTANT_TALK = [
  'i can draft',
  'i will draft',
  "i'll draft",
  'draft a reply',
  'draft a response',
  'draft a message',
  'draft the reply',
  'here is the draft',
  'here is a draft',
  "here's a draft",
  'i will write a',
  "i'll write a",
  'write a reply for you',
  'write you a',
  'would you like me to write',
  'would you like me to draft',
  'would you like me to include',
  'do you want me to write',
  'do you want me to draft',
  'should i just write',
  'how can i help',
  'how may i help',
  'how can i assist',
  'ready to help you',
  'سأكتب لك',
  'سأكتب رسالة',
  'سأقوم بكتابة',
  'أكتب لك رسالة',
  'هل تريدني أن أكتب',
  'هل تريد أن أكتب',
  'هل ترغب أن أكتب',
  'هل ترغب في أن أكتب',
  'كيف يمكنني مساعدتك',
  'كيف أستطيع مساعدتك',
  'يمكنني كتابة',
  'أستطيع كتابة',
  'إليك المسودة',
] as const;
const ASSISTANT_WORDS = ASSISTANT_TALK.map((words) => normalize(words));

/**
 * Whether a reply written for the person to send speaks to the person
 * instead, as an assistant: «هل تريدني أن أكتب لك رسالة؟», "I can draft a
 * quick reply for you". Such a draft is shown first and never pasted by
 * itself (`Island.tsx`, `place`), and the work exam marks it wrong.
 */
export function speaksAsAssistant(reply: string): boolean {
  const text = ` ${normalize(reply)} `;
  return ASSISTANT_WORDS.some((words) => text.includes(` ${words} `));
}

export function draftUserMessage(context: DraftContext, previous = ''): string {
  const again = previous.trim() ? `\n\n${anotherDraft(previous)}` : '';
  if (context.sees) return `Draft the reply, or suggest what to do.${again}`;
  const text = fitWindowText(context.text);
  // The language is the code's to tell where the words are plainly in one: the lighter model answered Arabic mail in English.
  const tongue = plainLanguage(text);
  const named = tongue === 'ar' ? 'Arabic' : 'English';
  const reply = tongue ? `\n\nThe words in the window are in ${named}: a reply to them is written in ${named}.` : '';
  return `The window's text:\n<window>\n${text || '(no text could be read)'}\n</window>${reply}\n\nDraft the reply, or suggest what to do.${again}`;
}

export function draftGrammar(): string {
  return schemaToGrammar({
    type: 'object',
    properties: {
      kind: { enum: ['reply', 'suggest'] },
      say: { type: 'string' },
      text: { type: 'string' },
      ideas: { type: 'array', items: { type: 'string' } },
    },
    required: ['kind', 'say', 'text', 'ideas'],
  });
}

/**
 * One idea as the words of its button. Several in quotation marks on one
 * line («لخّص هذه الصفحة»، «ترجمها إلى الإنجليزية») are the ideas themselves,
 * written in a row as the instructions' example is (the lighter model does
 * this): each is its own button. One in quotation marks loses them.
 */
function ideasOf(line: string): string[] {
  const quoted = [...line.matchAll(/[«"“]([^«»"“”]{2,80})[»"”]/g)].map((match) => match[1]!.trim());
  if (quoted.length > 1) return quoted;
  return [/^[«"“][^«»"“”]*[»"”]$/.test(line) ? line.slice(1, -1).trim() : line];
}

// The assistant's own name alone on a reply's last line: the lighter model closes a mail "Best regards, ZOOD",
// whatever its instructions say. The closing stays, for the person's own name.
const SIGNED_AS_ZOOD = /\n[ \t]*(?:ask zood|zood pdf|zood|اسأل زود|مساعد زود|زود)[ \t.]*$/i;

// A line that closes a message, as `normalize` leaves it: after it, a name alone on the last line is a signature.
const CLOSING =
  /^(?:best|all the best|best regards|best wishes|kind regards|warm regards|regards|thanks|thanks again|thank you|many thanks|sincerely|yours sincerely|yours|cheers|مع التحيه|تحياتي|مع تحياتي|مع الشكر|مع خالص التحيه|مع خالص الشكر|مع الشكر والتقدير|مع خالص الشكر والتقدير|مع التقدير|شكرا|شكرا لك|شكرا لكم|وشكرا|ودمتم|وتقبلوا تحياتي|شاكرين تعاونكم)$/;
// A name alone on a line: one to three words of letters.
const NAME_LINE = /^\p{L}[\p{L}'’.-]*(?: \p{L}[\p{L}'’.-]*){0,2}$/u;

/**
 * A reply without a signature the person's notes do not give. A name after
 * the closing line that is in nothing the person wrote about themselves is
 * not theirs: the lighter model signed a chat as «Sara», the one who had
 * written to the person, and a mail as «نورة», its sender (work exam,
 * 2026-11-15). The closing stays, and a name left open ("[Your Name]") does.
 */
export function withoutBorrowedName(reply: string, notes: string): string {
  const lines = reply.trimEnd().split('\n');
  if (lines.length < 2) return reply;
  const name = lines.at(-1)!.trim();
  if (name.length > 40 || !NAME_LINE.test(name) || !CLOSING.test(normalize(lines.at(-2)!))) return reply;
  if (` ${normalize(notes)} `.includes(` ${normalize(name)} `)) return reply;
  return lines.slice(0, -1).join('\n').trimEnd();
}

/**
 * The model's JSON as a draft, or null when it is not one. `notes` is what
 * the person wrote about themselves and how they write: a signature that is
 * in none of it is taken off the reply.
 */
export function readDraft(json: string, notes = ''): Draft | null {
  let raw: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(json);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    raw = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  const say = typeof raw.say === 'string' ? raw.say.trim().slice(0, 300) : '';
  const written = typeof raw.text === 'string' ? raw.text.trim().slice(0, 8000).replace(SIGNED_AS_ZOOD, '').trimEnd() : '';
  const text = withoutBorrowedName(written, notes);
  const ideas = Array.isArray(raw.ideas)
    ? raw.ideas
        .filter((idea): idea is string => typeof idea === 'string')
        .flatMap((idea) => ideasOf(idea.trim()))
        .map((idea) => idea.trim().slice(0, 80))
        .filter((idea) => idea.length > 0)
        .slice(0, 3)
    : [];
  // A lone "- " is no reply: the lighter model wrote one, and it was pasted (2027-01-01).
  if (raw.kind === 'reply' && /[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(text)) return { kind: 'reply', say, text, ideas: [] };
  if (say || ideas.length) return { kind: 'suggest', say, text: '', ideas };
  return null;
}

// An amount of money or a percentage, as a reply writes it: "$50", "50 USD", "SAR 4,600", «٥٠ ريالًا», "15%".
const FIGURE = String.raw`[0-9٠-٩۰-۹](?:[0-9٠-٩۰-۹.,٫٬]*[0-9٠-٩۰-۹])?`;
const SIGN = String.raw`[$€£¥﷼\u20C1]`;
const CODE = String.raw`(?:usd|sar|aed|eur|gbp|kwd|qar|bhd|omr|egp|dollars?|riyals?|dirhams?|dinars?|pounds?|euros?)`;
const NAME_AR = String.raw`(?:ريال(?:ات|ا)?|دولار(?:ات|ا)?|درهم(?:ا)?|دراهم|دينار(?:ا)?|دنانير|جنيه(?:ات|ا)?|يورو|ر\.س)`;
const MONEY = new RegExp(
  String.raw`${SIGN}\s?(${FIGURE})|(?<![a-z])${CODE}\s?(${FIGURE})|ر\.س\.?\s?(${FIGURE})|(${FIGURE})\s?(?:${SIGN}|[%٪]|${CODE}(?![a-z])|${NAME_AR})`,
  'giu',
);

/** A number as it is compared: Western digits, no thousands marks, no zeros after its point ("4,600.00" is "4600"). */
function plainNumber(written: string): string {
  const western = written
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/٫/g, '.')
    .replace(/[,٬]/g, '');
  return western.includes('.') ? western.replace(/0+$/, '').replace(/\.$/, '') : western;
}

/**
 * The amounts of money and the percentages a reply names that nothing the
 * model was given holds (`known`: the window's words, the person's notes and
 * documents, what they asked for): the model's own. The lighter model answered
 * a request for a quote with "$50 per licence", whatever its instructions say,
 * so a reply that names such an amount is shown before it is pasted
 * (`Island.tsx`, `place`). Each is given as the reply writes it.
 */
export function unprovenMoney(reply: string, known: string): string[] {
  const bare = (text: string) => text.replace(/[\u064B-\u065F\u0670\u0640]/g, '');
  const have = new Set([...bare(known).matchAll(new RegExp(FIGURE, 'gu'))].map((found) => plainNumber(found[0])));
  const amounts: string[] = [];
  for (const found of bare(reply).matchAll(MONEY)) {
    const figure = found[1] ?? found[2] ?? found[3] ?? found[4];
    const written = found[0].trim();
    // "I agree 100% with you" is a way of speaking, not a figure.
    if (figure && plainNumber(figure) === '100' && /[%٪]$/.test(written)) continue;
    if (figure && !have.has(plainNumber(figure)) && !amounts.includes(written)) amounts.push(written);
  }
  return amounts.slice(0, 4);
}

const MONTHS: readonly (readonly string[])[] = [
  ['january', 'jan', 'يناير', 'كانون الثاني'],
  ['february', 'feb', 'فبراير', 'شباط'],
  ['march', 'mar', 'مارس', 'اذار'],
  ['april', 'apr', 'ابريل', 'نيسان'],
  ['may', 'مايو', 'ايار'],
  ['june', 'jun', 'يونيو', 'حزيران'],
  ['july', 'jul', 'يوليو', 'تموز'],
  ['august', 'aug', 'اغسطس', 'اب'],
  ['september', 'sept', 'sep', 'سبتمبر', 'ايلول'],
  ['october', 'oct', 'اكتوبر', 'تشرين الاول'],
  ['november', 'nov', 'نوفمبر', 'تشرين الثاني'],
  ['december', 'dec', 'ديسمبر', 'كانون الاول'],
];
/** The Hijri months, as letters are compared here; how they are spelt in English varies. */
const HIJRI = String.raw`محرم|صفر|ربيع (?:الاول|الاخر|الثاني)|جمادي? ?(?:ي )?(?:الاولي|الاولى|الاخره|الاخرة|الثانيه|الثانية)|جمادى (?:الاولى|الاخره|الاخرة|الثانيه|الثانية)|رجب|شعبان|رمضان|شوال|ذو القعد[هة]|ذي القعد[هة]|ذو الحج[هة]|ذي الحج[هة]|muharram|safar|rabi[ʿ' -]*(?:al[ -])?(?:awwal|thani|akhir|i{1,2})|jumada[ -]*(?:al[ -])?(?:ula|awwal|thani|thaniyah|akhirah?|i{1,2})|rajab|sha['ʿ]?ban|ramad[ah]+n|shawwal|dhu[l ]*[ -]?(?:al[ -])?(?:qi['ʿ]?dah?|hijjah?)`;
const MONTH = MONTHS.flat().sort((a, b) => b.length - a.length).join('|');
/** The end of a word, in Arabic too, where `\b` knows no letters. */
const END = String.raw`(?![\p{L}\p{N}])`;
const START = String.raw`(?<![\p{L}\p{N}])`;
// "14 March", "14th of March", «١٤ مارس»; "March 14"; 14/03/2027; 2027-03-14.
const DATE = new RegExp(
  String.raw`${START}(?<d1>\d{1,2})(?:st|nd|rd|th)?(?: of)? (?<m1>${MONTH})${END}|${START}(?<m2>${MONTH})\.? (?<d2>\d{1,2})(?:st|nd|rd|th)?(?!\d|:\d)${END}|${START}(?<a>\d{1,2})[/.-](?<b>\d{1,2})[/.-](?:20)?\d{2}${END}|${START}20\d{2}[/-](?<m3>\d{1,2})[/-](?<d3>\d{1,2})${END}|${START}(?!24/7|[123]/[2-9]${END} of|[12]/[2-4]${END}|3/[45]${END})(?<a2>\d{1,2})/(?<b2>\d{1,2})(?![/\d])${END}`,
  'giu',
);
/** "April 2027": a month and its year. */
const MONTH_YEAR = new RegExp(String.raw`${START}(?<m>${MONTH})\.?,? 20\d{2}${END}`, 'giu');
/** "The 22nd", "on 22nd", with no thing after it that it counts ("the 1st draft"). */
const NTH = /\b(?:the|on|by) (?<d>\d{1,2})(?:st|nd|rd|th)\b(?=\s*(?:[.,;:!?)]|$)| (?:at|for|and|or|if|to|with|works|suits|before|after|because|instead|as|then|so|but|until|in the)\b)/giu;
/** «٥ رجب ١٤٤٩», "5 Rajab 1449", "Rajab 1449"; the month alone is a season to speak of, not a date. */
const HIJRI_DATE = new RegExp(String.raw`${START}(?:\d{1,2} (?:${HIJRI})(?:,? 1[34]\d{2})?|(?:${HIJRI}),? 1[34]\d{2})${END}`, 'giu');
const EMAIL = /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/giu;
const LINK = /(?:https?:\/\/|www\.)[^\s<>"'«»،]+/giu;
/** An address with nothing before it: "zood.sa/contract". A file's name ends in none of these. */
const SITE = /(?<![\p{L}\p{N}@._/-])(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+(?:com|net|org|sa|ae|gov|edu|io|co|info|app|uk|eg|kw|qa|bh|om)(?![\p{L}\p{N}-])(?:\/[^\s<>"'«»،]*)?/giu;
/** Any other address with something after its name: "wa.me/966…", "meet.example.zone/abc". */
const PATH = /(?<![\p{L}\p{N}@._/-])(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+[a-z]{2,}\/[^\s<>"'«»،]+/giu;
/** Letters and digits run together, five digits or more: a parcel, an order, a policy. A standard's name ("ISO-27001") is none of them. */
const MIXED = /(?<![\p{L}\p{N}._/@-])(?!(?:iso|iec|en|rfc)-?\d)(?=[a-z-]{0,12}[a-z\d-]*[a-z])(?=(?:[a-z-]*\d){5})[a-z\d][a-z\d-]{5,30}(?![\p{L}\p{N}])/giu;
/** A number by what it is said to be, however short: a P.O. box, a postal code, an office, an order number. */
const NAMED = new RegExp(
  [
    String.raw`p\.? ?o\.? ?box:? (?:no\.? ?|number )?(?<n1>\d{1,7})`,
    String.raw`(?:postal|post|zip) ?code:? (?:is )?(?<n2>\d{4,6})`,
    String.raw`(?:building|office|suite|apartment|apt|room|gate|villa|flat|desk)\.? (?:no\.? ?|number |#)?(?<n3>[a-z]?-?\d{1,5}[a-z]?)`,
    String.raw`(?:invoice|order|ticket|reference|ref|case|booking|policy|parcel|shipment|tracking|contract|account|extension|ext|flight|id|cr)\.? ?(?:number|no\.?|#|code)(?: is|:)? ?#?(?<n4>[a-z]{0,5}[ -]?\d{2,}[a-z\d-]*)`,
    String.raw`(?:reference|ref|flight)(?: is|:)? #?(?<n5>[a-z\d]{1,5}[ -]?\d{2,6})`,
    String.raw`(?:ص\.? ?ب|صندوق (?:ال)?بريد)\.?:? (?:رقم )?(?<n6>\d{1,7})`,
    String.raw`(?:ال)?رمز (?:ال)?بريدي:? (?:هو )?(?<n7>\d{4,6})`,
    String.raw`(?:ال)?(?:مبنى|مبني|مكتب|غرف[هة]|شق[هة]|بواب[هة]|فيلا) (?:رقم )?(?<n8>\d{1,5})`,
    String.raw`(?:ال)?(?:رحل(?:[هة]|تي|تك|تنا)) (?:رقم(?:ها)? |هي )?(?<n9>[a-z\d]{2} ?\d{2,4})`,
    String.raw`رقم (?:ال)?(?:فاتور[هة]|طلب|تذكر[هة]|شحن[هة]|حجز|عقد|حساب|هوي[هة]|مرجع|رحل[هة])(?: هو|:)? #?(?<n10>[a-z]{0,5}[ -]?\d{2,}[a-z\d-]*)`,
    // A booking's letters and digits mixed, and a car's plate: "ZX7Q9K", "ABC 1234", «أ ب ج ١٢٣٤».
    String.raw`(?:reference|ref|pnr|booking|reservation|confirmation|code|رقم (?:ال)?(?:حجز|مرجع|تاكيد))(?: (?:number|no\.?|code))?(?: is|:| هو)? #?(?<n11>(?=[a-z]*\d)(?=\d*[a-z])[a-z\d]{5,10})`,
    String.raw`(?:car|vehicle|plate|registration)(?: (?:number|plate|registration))?(?: is|:)? (?<n12>[a-z]{1,3}[ -]?\d{3,4})`,
    String.raw`(?:لوح[هة]|سيار[هة])(?: (?:ال)?سيار[هة]| رقمها| هي)?:? (?<n13>(?:[ء-ي] ){2}[ء-ي] ?\d{1,4})`,
  ]
    .map((one) => String.raw`${START}(?:${one})${END}`)
    .join('|'),
  'giu',
);
const ACCOUNT = /(?<![a-z\d])[a-z]{2}\d{2}(?: ?[a-z\d]{4}){3,7}(?: ?[a-z\d]{1,3})?(?![a-z\d])/giu;
/** Written as a phone number is: a + or a 0 first, then at least eight more digits, in groups or not. */
const PHONE = /(?<![\p{L}\p{N}.,/-])(?:\+|00?)\d(?:[ ().-]{0,2}\d){7,13}(?![\p{L}\p{N}])/giu;
/**
 * Any other number of seven digits or more, in one piece or in groups: a
 * phone without its first 0, a 9200 number, an ID, an account, an order. A
 * shorter one is a year, a page, a room. "2026-2027" is two years.
 */
const NUMBER = /(?<![\p{L}\p{N}.,/-])(?!20\d{2}[ -]20\d{2}(?!\d))(?=(?:[ .-]?\d){7})\d{2,}(?:[ .-]\d{2,}){0,5}(?![\p{L}\p{N}]|[.,/-]\d)/giu;
/** "2457 King Fahd Road", «شارع التحلية». */
const STREET_EN = /(?<![\p{L}\p{N}])\d{1,5},? (?<name>(?!(?:\S+ ){0,3}(?:on|in|at|by|of|a|an|the|to|from|are|is|and) )(?:[\p{L}'.-]+ ){1,4})(?:road|street|avenue|boulevard|highway|rd|st|ave|blvd)(?![\p{L}\p{N}])/giu;
const STREET_AR = /(?<![\p{L}\p{N}])(?:شارع|طريق) (?<name>ال\p{L}{3,}|(?:الملك|الامير|الامام) \p{L}{3,})(?![\p{L}\p{N}])/giu;

/** Western digits, one alef, no marks: letter for letter as long as what was written, so a place in one is the same place in the other. */
function comparable(text: string): string {
  return text
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/[أإآ]/g, 'ا')
    .toLowerCase();
}

/** The days a date may be, as "month-day": 03/04 is read both ways. */
function daysOf(found: RegExpMatchArray): string[] {
  const { d1, m1, d2, m2, m3, d3, a2, b2 } = found.groups ?? {};
  const { a = a2, b = b2 } = found.groups ?? {};
  const month = (name: string) => MONTHS.findIndex((names) => names.includes(name)) + 1;
  const pairs: [number, number][] = m1 ? [[month(m1), Number(d1)]] : m2 ? [[month(m2), Number(d2)]] : m3 ? [[Number(m3), Number(d3)]] : [[Number(b), Number(a)], [Number(a), Number(b)]];
  return pairs.filter(([of, day]) => of >= 1 && of <= 12 && day >= 1 && day <= 31).map(([of, day]) => `${of}-${day}`);
}

/**
 * A detail of the person's own that an email asks for, by what it is called, what in a
 * reply gives it or speaks of it, and the sentence that leaves it for the person to fill.
 */
const ASKED_DETAILS: readonly [asked: RegExp, spoken: RegExp, en: string, ar: string][] = [
  [
    /\b(?:phone|mobile|cell|telephone|whatsapp|contact|direct) (?:number|no\b)|\b(?:number|mobile) (?:can|should|to|do) (?:i|we|you)?\b|\byour (?:number|mobile)\b|رقم(?:ك|كم)?(?: (?:ال)?(?:جوال|هاتف|تلفون|موبايل|واتس\S*|تواصل)\S*)|رقمكم?(?=[\s؟?.]|$)|جوالك/i,
    /\d[\d ()+-]{5,}\d|\b(?:number|phone|mobile|cell|whatsapp|telephone)\b|رقم|جوال|هاتف|موبايل|تلفون/i,
    'My number is [phone number].',
    'رقمي هو [رقم الجوال].',
  ],
  [/\b(?:e-?mail address|your e-?mail)\b|ايميلك|إيميلك|بريدك/i, /\S@\S|\be-?mail address\b|\bmy e-?mail\b|يميل|بريد/i, 'My email address is [email address].', 'بريدي هو [البريد الإلكتروني].'],
  [/\b(?:iban|bank account|account number)\b|[اآ]يبان|رقم (?:ال)?حساب/i, /\b(?:iban|account)\b|\bSA\d|يبان|حساب/i, 'My account number is [account number].', 'رقم حسابي هو [رقم الحساب].'],
  [/\b(?:national id|id number|iqama|passport number)\b|رقم (?:ال)?(?:هويه|هوية|اقامة|إقامة|جواز)|هويتك/i, /\b(?:id|iqama|passport)\b|\d{9,}|هوي|قام|جواز/i, 'My ID number is [ID number].', 'رقم هويتي هو [رقم الهوية].'],
  [/\bwhere (?:is|are) (?:your|the) (?:office|company|branch|shop|building|location|clinic|house)\b|\byour (?:address|location)\b|وين (?:مكتب|موقع|مقر|عنوان)\S*|(?:أين|اين) (?:مكتب|موقع|مقر|يقع)\S*|عنوانك|موقعك/i, /\b(?:office|address|location|located|floor|street|building|branch|map|st\.)\b|مكتب|عنوان|موقع|شارع|مبنى|دور|حي /i, 'The address is [address].', 'العنوان هو [العنوان].'],
];
/** Put to the person: a question, or asked for. */
const PUT_TO_THEM = /[?؟]|\b(?:send|share|give|provide|let me know|tell|need|confirm|forward|what(?:'s| is))\b|أرسل|ارسل|زود|عطني|أعطني|ابعث|شارك|محتاج|أحتاج|(?:^|\s)(?:وش|ما هو|كم)(?=\s)/i;
/** Told, not asked: the sender's own. */
const THEIR_OWN = /\b(?:my|our) (?:\S+ )?(?:number|mobile|phone|e-?mail|address|iban|account|office|location|id)\b|\d[\d ()+-]{6,}\d|\S@\S|جوالي|رقمي|هاتفي|[اإ]يميلي|[اآ]يباني|حسابي|عنواني|مكتبي|موقعنا|رقمنا/i;

/**
 * A detail the window asks the person for that the reply neither gives nor
 * speaks of: the sentence that asks it, or null. "What is your mobile
 * number? I will call you today." was answered "I will call you today as
 * promised" by the lighter model (2027-01-01), and nothing said that the
 * question was dropped. Only details like these can be told for certain; a
 * question answered by "Yes, see you then" has no word of it in the reply.
 */
export function detailLeftOut(reply: string, window: string): LeftOut | null {
  if (!reply.trim()) return null;
  const sentencesOf = (text: string) => text.split(/(?<=[.!?؟])\s+|\n+/).map((one) => one.trim()).filter(Boolean);
  // Asked back is not answered: "Could you share your mobile number with me?" was the model's second try.
  const told = sentencesOf(reply).filter((one) => !/[?؟]\s*$/.test(one) && !/\b(?:share|send|give|provide|have|need) (?:me |us )?your\b/i.test(one)).join('\n');
  const sentences = sentencesOf(window);
  for (const [asked, spoken, en, ar] of ASKED_DETAILS) {
    if (spoken.test(told)) continue;
    const question = sentences.find((one) => one.length <= 240 && asked.test(one) && PUT_TO_THEM.test(one) && !THEIR_OWN.test(one));
    if (question) return { question, blank: plainLanguage(question) === 'ar' ? ar : en };
  }
  return null;
}

/** The words of a text by themselves, for holding one beside another. */
const bareWords = (text: string) => normalize(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Whether two words are one read twice: the same, or a letter more, less or other in a word of four or more. */
function readAs(one: string, other: string): boolean {
  if (one === other) return true;
  if (one.length < 4 || other.length < 3 || Math.abs(one.length - other.length) > 1) return false;
  let at = 0;
  while (at < one.length && one[at] === other[at]) at += 1;
  const [left, right] = [one.slice(at), other.slice(at)];
  return left.slice(1) === right.slice(1) || left.slice(1) === right || left === right.slice(1);
}

/**
 * How many words of `said` are not where they would be had they been copied
 * from `theirs`, one sentence of the window, at the place in it that fits
 * best: another word or one missing counts as one, and one that `said` adds as
 * two, since a picture misreads words and an answer adds them. Two words the
 * picture ran together, or one it cut in two, are the same words.
 */
function wordsOtherwise(said: readonly string[], theirs: readonly string[]): number {
  // Row by row: what `said` up to this word costs when it ends at each place of `theirs`. It may begin and end anywhere.
  const rows: number[][] = [theirs.map(() => 0).concat(0)];
  for (let i = 1; i <= said.length; i += 1) {
    const row = [2 * i];
    const [word, before] = [said[i - 1]!, said[i - 2]];
    for (let j = 1; j <= theirs.length; j += 1) {
      const [read, earlier] = [theirs[j - 1]!, theirs[j - 2]];
      let least = Math.min(rows[i - 1]![j - 1]! + (readAs(word, read) ? 0 : 1), rows[i - 1]![j]! + 2, row[j - 1]! + 1);
      if (earlier !== undefined && readAs(word, earlier + read)) least = Math.min(least, rows[i - 1]![j - 2]!);
      if (before !== undefined && readAs(before + word, read)) least = Math.min(least, rows[i - 2]![j - 1]!);
      row.push(least);
    }
    rows.push(row);
  }
  return Math.min(...rows[said.length]!);
}

/** The most of a window and of a reply held beside each other, in words. */
const MAX_HELD = 1500;
const MAX_SENTENCE = 80;
const MAX_ASKED = 200;

/**
 * Whether a reply is mostly the sentences it answers, sent back as they came:
 * «كيف حالك؟ متى نجتمع بخصوص الميزانية؟» was answered with itself by the
 * lighter model and pasted (2027-01-01). Sentences of three words or more are
 * held beside the window; a greeting that is in both is no echo. The window
 * was read from a picture, so a word of it may be misread («هل» was "Ja", and
 * on GitHub's machine a word in the middle of four): a question put back may
 * have one word of four otherwise, two of six, and "Can we meet about the
 * budget on Sunday?" adds its own. A statement has to be theirs to the letter, since "I
 * agree to move the delivery to Sunday" uses their words and answers, and
 * «أرسل» for «نرسل» is a letter and another person.
 */
export function sendsItBack(reply: string, window: string): boolean {
  const read = bareWords(window).slice(0, MAX_HELD);
  const theirs = ` ${read.join(' ')} `;
  const asked = window.split(/[.!?؟]+/).map(bareWords).filter((words) => words.length >= 3).slice(0, MAX_ASKED);
  const sentences = (reply.match(/[^.!?؟\n،؛,;:]+[.!?؟]?/g) ?? [])
    .map((said) => ({ words: bareWords(said).slice(0, MAX_SENTENCE), question: /[?؟]$/.test(said) }))
    .filter(({ words }) => words.length >= 3);
  const back = sentences.filter(({ words, question }) => {
    if (theirs.includes(` ${words.join(' ')} `)) return true;
    // A word the picture lost counts as two, and a question of six words may have lost one.
    const most = words.length < 6 ? 1 : Math.max(2, Math.floor(words.length * 0.3));
    return question && words.length >= 4 && asked.some((one) => wordsOtherwise(words, one.slice(0, MAX_HELD)) <= most);
  });
  const count = (all: typeof sentences) => all.reduce((sum, { words }) => sum + words.length, 0);
  return count(back) >= 4 && count(back) > 0.6 * count(sentences);
}

/**
 * The language a reply to this window is to be in, when nobody could doubt
 * it: its lines of words (not its buttons and names) are nearly all in one
 * alphabet. Null for a window with both.
 */
export function languageToReplyIn(window: string): 'ar' | 'en' | null {
  const lines = window.split('\n').filter((line) => bareWords(line).length >= 4);
  const share = lines.length === 0 ? 0.5 : arabicShare(lines.join('\n'));
  // Read from a picture, an Arabic line has a word or two in Latin letters («أنا مريض… وما راح» was "Lif" and "aly").
  return share > 0.7 ? 'ar' : share < 0.1 && /[a-z]{2}/i.test(lines.join('')) ? 'en' : null;
}

/** What is wrong with a reply that is not one: sent back as it came, or not in the language it was written to them in. */
export function replyFault(reply: string, window: string, style: WritingStyle): 'echo' | 'notArabic' | 'notEnglish' | null {
  if (sendsItBack(reply, window)) return 'echo';
  const language = languageToReplyIn(window);
  // Someone whose notes name a language has chosen it.
  if (!language || /\b(?:english|arabic)\b|[إا]نجليزي|[إا]نقليزي|عربي/i.test(style.about)) return null;
  return writtenInAnother(reply, '', language, '') ? (language === 'ar' ? 'notArabic' : 'notEnglish') : null;
}

const HAILED_EN = /^(\s*)(hi|hello|hey|dear|good (?:morning|afternoon|evening))(?: (?:mr|mrs|ms|dr|eng)\.?)? (\p{L}+)(?: \p{L}+){0,2}(?=\s*[,!\n])/iu;
const HAILED_AR =
  /^(\s*)((?:(?:السلام عليكم(?: ورحمة الله(?: وبركاته)?)?|وعليكم السلام|[أا]هل(?:اً|ًا|ا)(?: وسهل(?:اً|ًا|ا))?|هلا(?: والله)?|مرحب(?:اً|ًا|ا)|حياك الله|(?:صباح|مساء) (?:الخير|النور))(?: بك| بكم)?[،,]? )+)(?:يا |[أا]خي |ال[أا]خ |[أا]ستاذ |ال[أا]ستاذ |[أا]\. ?)*((?:(?:[أا]بو|[أا]م|عبد) )?\p{L}[\p{L}\p{M}]*)(?=\s*[،,!.\n])/u;
/** Whoever one writes to, by no name of their own: both sides may say it. */
const NO_NAME = /^(?:there|all|everyone|everybody|team|both|sir|madam|folks|guys|again|الجميع|جميعا|الكل|اخوي|اخي|اختي|حبيبي|الغالي|الغاليه|عزيزي|عزيزتي|زميلي|دكتور|استاذ|استاذي|مدير|شباب|مره|بك|بكم)$/;
/** How a line of a message begins that greets someone, with the letters as `normalize` leaves them. */
const GREETS = /^(?:(?:hi|hello|hey|dear|good morning|good afternoon|good evening|mr|mrs|ms|dr|eng|السلام عليكم(?: ورحمه الله(?: وبركاته)?)?|هلا(?: والله)?|اهلا(?: وسهلا)?|مرحبا|حياك الله|صباح الخير|مساء الخير|عزيزي|عزيزتي|اخي|اختي|الاخ|الاخت|الاستاذ|الاستاذه|استاذ|يا) )+/;

/**
 * A reply that greets the person by their own name, without it: «هلا محمد، وصلك العقد؟ …سلطان» was answered
 * «أهلاً بك يا محمد» by the lighter model (2027-01-01), which is Mohammed writing to Mohammed. Only when the
 * message greets that name and nobody of the name signs below it; the sender's name is not guessed.
 */
export function notToThemselves(reply: string, window: string): string {
  const hailed = HAILED_EN.exec(reply) ?? HAILED_AR.exec(reply);
  // «عبد الله» and «عبدالله» are one name.
  const asOne = (text: string) => bareWords(text).join(' ').replace(/(^| )عبد (?=ال)/g, '$1عبد');
  const name = hailed ? asOne(hailed[3]!) : '';
  if (!hailed || !name || NO_NAME.test(name)) return reply;
  const named = (words: string) => ` ${words} `.includes(` ${name} `);
  const lines = window.split('\n').slice(0, MAX_HELD);
  const greeted = lines.findIndex((line) => {
    const words = asOne(line);
    const rest = words.replace(GREETS, '');
    return `${rest} `.startsWith(`${name} `) && (rest !== words || /^[^،,]{2,24}[،,]/u.test(line));
  });
  if (greeted < 0) return reply;
  const signs = (line: string, at: number) => {
    const words = bareWords(line);
    return named(asOne(line)) && ((at > greeted && words.length <= 5) || /^(?:from|من)$/.test(words[0]!));
  };
  if (lines.some(signs)) return reply;
  const greeting = /^dear$/i.test(hailed[2]!) ? 'Hello' : hailed[2]!.replace(/[،,]?\s+$/, '');
  return hailed[1]! + greeting + reply.slice(hailed[0].length);
}

// What one person says they will do for another: each as it stands after «أ» or «ن», and as the thing done («بإرسال»).
const DOINGS_AR: readonly [does: string, doing: string][] = [
  ['رسل', 'ارسال'], ['بعث', 'بعث'], ['جهز', 'تجهيز'], ['وصل', 'توصيل|ايصال'], ['دفع', 'دفع'], ['حول', 'تحويل'], ['شحن', 'شحن'],
  ['سلم', 'تسليم'], ['جيب', 'جلب'], ['عطي', 'اعطاء'], ['تصل', 'اتصال'], ['كلم', 'مكالمه'], ['زور', 'زياره'], ['شارك', 'مشاركه'],
];
const DOINGS_EN = ['send', 'deliver', 'share', 'pay', 'bring', 'prepare', 'ship', 'forward', 'transfer', 'email', 'call', 'visit'];
/** Done to the person and not to a thing: "I'll call you" needs no more to be the same promise. */
const DONE_TO_ONE = /^(?:تصل|كلم|زور|call|visit)$/;
interface Doing {
  /** Said by the one who answers, and by the one who wrote: there «أرسل» alone is as likely an order, "send". */
  answers: RegExp;
  writes: RegExp;
  /** Asked of the one who reads. */
  asked: RegExp;
  toOne: boolean;
}
const PROMISES: readonly Doing[] = [
  ...DOINGS_AR.map(([does, doing]): Doing => {
    const rest = `(?!(?:ي|وا|ني|نا|لي)(?: |$))\\S*(?= |$)(?! (?:لي|لنا|بي|بنا|علي|علينا)(?= |$))`;
    const byName = `(?:س?[ان]قوم|بقوم|بنقوم) ب(?:ال)?(?:${doing})\\S*`;
    return {
      answers: new RegExp(`(?:^| )[وف]?(?:(?:[سبح]?[ان]|ب)${does}${rest}|${byName})`),
      writes: new RegExp(`(?:^| )[وف]?(?:(?:[سبح][ان]|ب|ن)${does}${rest}|(?:راح|سوف|رح) [ان]${does}${rest}|${byName})`),
      asked: new RegExp(
        `(?:^| )[وف]?(?:ت\\S?${does}\\S*|\\S*${does}\\S* (?:لي|لنا|بي|بنا|علينا)|\\S*${does}(?:ني|نا|ولي|ولنا|لي|لنا))(?= |$)|(?:نامل|امل|نرجو|ارجو|الرجاء|رجاء|نحتاج|احتاج|ننتظر|بانتظار|ممكن|فضلا)(?: \\S+){0,3} (?:ال|ب)?(?:${doing})`,
      ),
      toOne: DONE_TO_ONE.test(does),
    };
  }),
  ...DOINGS_EN.map((verb): Doing => {
    const will = new RegExp(`\\b(?:i|we)(?: will| ?ll| shall| am going to| are going to)(?: be able to| also| then)? ${verb}\\b(?! me\\b| us\\b)`);
    return {
      answers: will,
      writes: will,
      asked: new RegExp(`\\b(?:(?:can|could|would|will|should) you|please|need you to|ask you to|kindly)\\b(?: \\S+){0,4} ${verb}\\b|\\b${verb}(?: it| them)? (?:to )?(?:me|us)\\b`),
      toOne: DONE_TO_ONE.test(verb),
    };
  }),
];
/** Words two promises may share and still be of two things: when, to whom, and the small ones. */
const NO_THING =
  /^(?:.{1,2}|you|your|the|will|for|and|with|this|that|our|soon|today|tomorrow|tonight|then|also|before|after|when|once|shall|going|able|(?:sun|mon|tues|wednes|thurs|fri|satur)day|week|morning|afternoon|evening|الي|اليك|اليكم|لكم|بكم|معك|معكم|عليك|عليكم|سوف|راح|يوم|اليوم|غدا|بكره|بكرا|قريبا|الليله|الان|الحين|قبل|بعد|خلال|عند|شاء|الله|باذن|ان|الصباح|المساء|العصر|الاحد|الاثنين|الثلاثاء|الاربعاء|الخميس|الجمعه|السبت|ساقوم|سنقوم|اقوم|نقوم)$/;
/** «إرسالها لك», "send it to you": whatever it is, it is what they spoke of. */
const IT_TO_YOU = /\S(?:ه|ها|هم) (?:لك|لكم|اليك|اليكم)(?= |$)|\b(?:it|them) (?:over )?to you\b/;
const TO_YOU = /(?:^| )(?:بك|بكم|عليك|عليكم|لك|لكم)(?= |$)|\S(?:ك|كم)(?= |$)|\byou\b/;

/**
 * Whether the reply promises the sender what the sender promised: «نرسل لك الفاتورة بكرة» answered with «سأقوم
 * بإرسالها لك قريباً» (the lighter model, 2027-01-01). The same doing, of the same thing; not when the message
 * asks the person for that doing too, and not "I'll share it with my team".
 */
export function takesTheirPromise(reply: string, window: string): boolean {
  const plain = (text: string) => bareWords(text.replace(/['’]/g, ' ')).slice(0, MAX_HELD).join(' ');
  const parts = (text: string) => text.split(/(?<=[.!?؟])\s+|\n+/).filter((one) => !/[?؟]\s*$/.test(one)).slice(0, MAX_ASKED).map(plain);
  const things = (text: string, promise: RegExp) => text.replace(promise, ' ').split(' ').map((word) => word.replace(/^[وفبل]?(?:ال|لل)(?=\S{3})/, '')).filter((word) => !NO_THING.test(word) && !NO_THING.test(`ال${word}`));
  const [answer, theirs, whole] = [parts(reply), parts(window), plain(window)];
  return PROMISES.some(({ answers, writes, asked, toOne }) => {
    const said = theirs.filter((one) => writes.test(one));
    if (said.length === 0 || asked.test(whole)) return false;
    return answer.some((one) => {
      if (!answers.test(one)) return false;
      if (IT_TO_YOU.test(one) || (toOne && TO_YOU.test(one))) return true;
      const mine = things(one, answers);
      return said.some((other) => things(other, writes).some((word) => mine.includes(word)));
    });
  });
}

/**
 * The whole instructions of a second try at such a reply. With the long ones
 * the lighter model took the sender's part in four Arabic emails of five;
 * with these few lines it kept to the person's in eight of ten, in clumsy
 * Arabic (the real model, 2027-01-01). It does not promise what nobody knows.
 */
export function replyTurn(window: string, language: 'ar' | 'en', style: WritingStyle, previous = ''): { role: 'system' | 'user'; content: string }[] {
  const into = language === 'ar' ? 'Arabic' : 'English';
  const about = style.about.trim() ? `\n\nAbout the person who answers, and how they write:\n${style.about.trim().slice(0, 400)}` : '';
  return [
    {
      role: 'system',
      content: `The person received the message below: someone else wrote it to them. Write what the person answers, in ${into}, as "I", to the one who wrote it. Agree to what is asked, or say that you will check and come back to them when only the person can know it. Never put their question back to them. What they say they will do, they do: thank them for it. A greeting and one or two short sentences. Write only the reply.${about}`,
    },
    {
      role: 'user',
      content: `The message they received:\n<message>\n${fitWindowText(window, 1600)}\n</message>\n\nWrite the person's reply in ${into}.${previous ? `\n\n${anotherDraft(previous)}` : ''}`,
    },
  ];
}

/** What an email asks for and a reply leaves out: the sentence that asks, and one for the reply with a blank for the person to fill. */
export interface LeftOut {
  question: string;
  blank: string;
}

/** Whether the draft written again is the better one: it leaves nothing out, and does not put the question back to the one who asked it. */
export function answersItNow(reply: string, window: string, { question }: LeftOut): boolean {
  const plain = (text: string) => text.replace(/\s+/g, ' ').toLowerCase();
  return detailLeftOut(reply, window) === null && !plain(reply).includes(plain(question));
}

/** Said after a draft that left such a question out, for the one written again: the lighter model puts a sentence in where it would not think of one. */
export function answerThisToo({ question, blank }: LeftOut): string {
  return `Your last draft did not answer this: ${question}\nWrite the reply again, and put this sentence in it, word for word: ${blank}`;
}

/**
 * The phone and other long numbers, email, web and street addresses, bank
 * accounts and calendar dates a reply names that nothing the model was given holds: made up, like
 * the amounts above, and worse to send unseen. A day of the week or a time is
 * an answer, not a detail to look up, and is not among them.
 */
export function unprovenDetails(reply: string, known: string): string[] {
  const bare = (text: string) => text.replace(/[\u064B-\u065F\u0670\u0640]/g, '');
  const written = bare(reply);
  const said = comparable(written);
  const have = comparable(bare(known));
  const digits = (text: string) => text.replace(/\D/g, '');
  const close = (text: string) => text.replace(/[^a-z\d]/g, '');
  // The last eight digits: one number is written with 0, +966 or 00966 before them.
  const haveDigits = have.replace(/[ ().+-]/g, '');
  const haveClose = close(have);
  const haveDays = new Set([...have.matchAll(DATE)].flatMap(daysOf));
  const out: { at: number; text: string }[] = [];
  // Read once: the window's own date with dashes is no phone number as well.
  const read: { at: number; end: number }[] = [];
  const look = (what: RegExp, given: (text: string, found: RegExpMatchArray) => boolean) => {
    for (const found of said.matchAll(what)) {
      const at = found.index;
      const text = written.slice(at, at + found[0].length).replace(/[.,;:!?)]+$/, '');
      if (read.some((one) => at < one.end && one.at < at + text.length)) continue;
      read.push({ at, end: at + text.length });
      if (!given(comparable(text), found)) out.push({ at, text });
    }
  };
  const site = (text: string) => have.includes(text.replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/$/, ''));
  look(LINK, site);
  look(EMAIL, (text) => have.includes(text));
  look(SITE, site);
  look(PATH, site);
  look(ACCOUNT, (text) => haveClose.includes(close(text)));
  look(PHONE, (text) => haveDigits.includes(digits(text).slice(-8)));
  look(DATE, (_, found) => {
    const days = daysOf(found);
    return days.length === 0 || days.some((day) => haveDays.has(day));
  });
  look(MONTH_YEAR, (_, found) => {
    const month = MONTHS.findIndex((names) => names.includes(found.groups?.m ?? '')) + 1;
    return [...haveDays].some((day) => day.startsWith(`${month}-`)) || (MONTHS[month - 1] ?? []).some((name) => new RegExp(`${START}${name}${END}`, 'u').test(have));
  });
  look(NTH, (_, found) => [...haveDays].some((day) => day.endsWith(`-${Number(found.groups?.d)}`)) || new RegExp(String.raw`(?<!\d)${found.groups?.d}(?:st|nd|rd|th)?(?!\d)`).test(have));
  look(HIJRI_DATE, (text) => have.includes(text.replace(/,? 1[34]\d{2}$/, '')));
  const named = (_: string, found: RegExpMatchArray) => have.includes((found.groups?.name ?? '').trim());
  look(STREET_EN, named);
  look(STREET_AR, named);
  look(NAMED, (_, found) => {
    const number = Object.values(found.groups ?? {}).find(Boolean) ?? '';
    const short = digits(number);
    // Its letters and digits as they stand, or its number alone where that is long enough to be the same one.
    return new RegExp(String.raw`(?<!\d)${short}(?!\d)`).test(have) && (short.length > 3 || !/[a-z]/.test(number) || haveClose.includes(close(number)));
  });
  look(MIXED, (text) => haveClose.includes(close(text)));
  look(NUMBER, (text) => {
    const all = digits(text);
    return haveDigits.includes(all) || (/^(?:00966|966)/.test(all) && haveDigits.includes(all.slice(-8)));
  });
  return [...new Set(out.sort((one, other) => one.at - other.at).map((one) => one.text))].slice(0, 4);
}

const STOP = new Set(
  [
    // English
    'about',
    'after',
    'again',
    'there',
    'their',
    'these',
    'those',
    'which',
    'while',
    'would',
    'could',
    'should',
    'thanks',
    'thank',
    'hello',
    'regards',
    'please',
    'today',
    'tomorrow',
    'yesterday',
    'other',
    'where',
    'being',
    'think',
    'still',
    'reply',
    'forward',
    'subject',
    'inbox',
    'message',
    'messages',
    'sent',
    'from',
    'below',
    'above',
    'every',
    'great',
    'sure',
    'let',
    'know',
    'with',
    'have',
    'this',
    'that',
    'your',
    'will',
    'just',
    'what',
    'when',
    'into',
    'more',
    'some',
    'than',
    'then',
    'them',
    'they',
    'were',
    'been',
    'also',
    'only',
    'very',
    'like',
    'next',
    'week',
    'call',
    'available',
    'outlook',
    'gmail',
    'whatsapp',
    'teams',
    'slack',
    'chrome',
    'microsoft',
    'google',
    // Arabic
    'السلام',
    'عليكم',
    'مرحبا',
    'شكرا',
    'شكراً',
    'الله',
    'يعطيك',
    'العافية',
    'تحياتي',
    'الرجاء',
    'لدينا',
    'الذي',
    'التي',
    'الذين',
    'هناك',
    'حيث',
    'عندما',
    'ولكن',
    'لكن',
    'أيضا',
    'أيضاً',
    'بعد',
    'قبل',
    'إلى',
    'على',
    'عن',
    'في',
    'من',
    'مع',
    'هذا',
    'هذه',
    'ذلك',
    'تلك',
    'كان',
    'كانت',
    'يكون',
    'تكون',
    'إذا',
    'إن',
    'أن',
    'لقد',
    'قد',
    'الآن',
    'اليوم',
    'غدا',
    'غداً',
    'أمس',
    'بخصوص',
    'رسالة',
    'الرسالة',
    'رد',
    'الرد',
  ].map((word) => word.toLowerCase()),
);

/** Arabic-Indic and Persian digits as ASCII. */
export function asciiDigits(text: string): string {
  return text.replace(/[٠-٩۰-۹]/g, (digit) => String((digit.charCodeAt(0) & 0xf) % 10));
}

/**
 * The words worth looking up in the Library for this window: reference
 * numbers (invoices, orders, contracts) first, then the names and words the
 * window repeats, most telling first. Its newest part counts more.
 */
export function lookupWords(title: string, text: string, most = 4): string[] {
  const recent = text.slice(-1800);
  const scores = new Map<string, number>();
  const shown = new Map<string, string>();
  const add = (raw: string, weight: number) => {
    const word = raw.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
    const key = asciiDigits(word)
      .toLowerCase()
      .replace(/^ال(?=\p{L}{4})/u, '');
    if (!key || STOP.has(word.toLowerCase()) || STOP.has(key)) return;
    const number = /^\d{4,}$/.test(asciiDigits(word)) && !/^(19|20)\d\d$/.test(asciiDigits(word));
    const reference = /^[A-Z]{1,5}[-/]?\d{3,}$/i.test(asciiDigits(word));
    const letters = (word.match(/\p{L}/gu) ?? []).length;
    if (!number && !reference && letters < 5) return;
    const bonus = number || reference ? 4 : /^\p{Lu}/u.test(word) ? 1.5 : 1;
    scores.set(key, (scores.get(key) ?? 0) + weight * bonus);
    if (!shown.has(key)) shown.set(key, asciiDigits(word));
  };
  for (const word of title.split(/\s+/)) add(word, 2);
  for (const word of text.split(/\s+/)) add(word, 1);
  for (const word of recent.split(/\s+/)) add(word, 1);
  return [...scores.entries()]
    .filter(([, score]) => score >= 2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, most)
    .map(([key]) => shown.get(key) ?? key);
}

/** Today as the prompt says it: "Wednesday 21 October 2026". */
export function todayWords(now: Date = new Date()): string {
  return now.toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}
