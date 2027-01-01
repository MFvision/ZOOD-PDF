import { normalize } from '../ai/chat/commands';
import { documentLines, fitWindowText } from './draft';
import { stillFresh } from './followUp';
import type { LastTurn } from './followUp';
import type { DocumentLine } from './draft';
import type { Decision } from './plan';
import { asksAGeneralQuestion, asksForText } from './content';
import { asksBack, asksForWords, ordersIt } from './orders';

/**
 * Ask ZOOD's answers, in plain words.
 *
 * Until 0.4.37 a question was answered the way an action is chosen: the
 * model read 1,800 tokens of rules about tools and clicks, then wrote its
 * whole answer inside a JSON decision, and nothing showed until the last
 * brace. A reply that was not well-formed JSON was thrown away for "I
 * didn't catch what to do".
 *
 * Now a question gets short instructions that never change (the engine
 * reads them once and keeps them), what bears on it in the person's turn —
 * today's date, what is remembered, the window or the document, what the
 * rest of the request already did — and the answer is plain text, shown
 * word by word as it is written. There is no shape to get wrong, so there
 * is always an answer.
 */

/** The instructions, the same for every answer (kept by the engine). */
export const ANSWER_PROMPT = [
  "You are Ask ZOOD, the assistant inside ZOOD PDF, running privately on the person's own computer. You are a capable general assistant, like a knowledgeable friend: answer any question on any subject, not only about PDFs or ZOOD. Never say you can only help with PDFs.",
  '',
  'How to answer:',
  "- Reply in the language the person used: an Arabic message gets an Arabic reply, an English one an English reply. Write natural, correct Arabic, and never mix in another language's words or letters.",
  '- Answer every question in the message, in the order asked. Start with the answer itself, with no preamble. Keep it short and plain, because it may be read aloud.',
  '- Write in plain sentences, the way people talk: asked "what is the capital of France?", the whole reply is "The capital of France is Paris.", and asked «ما عاصمة فرنسا؟» it is «عاصمة فرنسا هي باريس.» Use a list (short lines that each begin with "- ") only for several separate items or steps, never for one answer. No Markdown marks (no ** and no #) and no formulas between $ signs: write 12 × 4 = 48. Use a table only to compare things.',
  '- Asked to write something (an email, a message, a letter, a post), write the text itself, whole and ready to send, and nothing about how to write it: asked «اكتب رسالة قصيرة أشكر فيها زميلي أحمد», the reply is the message itself: «مرحبًا أحمد، شكرًا جزيلًا على مساعدتك، قدّرتها كثيرًا.»',
  '- ZOOD does the actions in the message itself; the ones already done are listed. Do not repeat them, promise them or apologise for them. Only answer what is asked.',
  "- Use the notes given before the message only when the question needs them: today's date, what you remember, earlier conversations, the window or document text, the picture of the screen. Never read the notes out unasked, and never mention today's date or the time unless the question is about a date or a time.",
  "- You work offline. Asked for something live (the weather now, news, prices, scores, exchange rates) with no search results in the notes, never guess it: say in a few words that you cannot check it from here, then help with what you know. Asked «كم درجة الحرارة في جدة الآن؟», a good reply is «لا أستطيع معرفة الطقس الآن من هنا.» When a website would help, write its address (like amazon.sa): the person can say \"yes\" and ZOOD opens it.",
  '- Never invent facts, file names or what a document says. When you do not know, or a part is unclear, say so in one line and ask the one question you need. Never guess what an unclear request means: asked «سوّي لي ذاك مثل أمس» with nothing in the notes that says what it is, a good reply is «ما الذي تريدني أن أفعله بالضبط؟»',
].join('\n');

/** What goes with a question, beside the words. */
export interface AnswerMoment {
  now: Date;
  language: 'ar' | 'en';
  /** What is remembered and what the request's other steps did (`journal.ts`), as lines. */
  notes: readonly string[];
  /** What the person wrote about themselves in Settings. */
  about?: string;
  /** The names of the files selected. */
  files?: readonly string[];
  /** The window the person was in, with its words when the model does not see it. */
  window?: { app: string; title: string; text: string } | null;
  /** Lines from their Library about the request. */
  documents?: readonly DocumentLine[];
  /** How many characters of the window's text fit. */
  windowBudget?: number;
}

/** The day and the time, as the model is told them. */
function today(now: Date): string {
  try {
    const day = now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    const time = now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    return `${day}, ${time}`;
  } catch {
    return now.toISOString().slice(0, 16).replace('T', ' ');
  }
}

/**
 * The person's turn: the notes, then what they said. `asked` is what to
 * answer; `whole` is the whole message when `asked` is only its questions
 * (the rest was done by other steps).
 */
export function answerTurn(asked: string, whole: string | null, moment: AnswerMoment): string {
  // Said as a note to work with: "Today is…" alone was read out in answers that had nothing to do with the day.
  const lines = [`Today's date, only for working out dates and times: ${today(moment.now)}.`, ''];
  if (moment.about?.trim()) lines.push('About the person (they wrote this):', moment.about.trim().slice(0, 600), '');
  lines.push(...moment.notes);
  if (moment.files?.length) lines.push('Selected files:', ...moment.files.slice(0, 12).map((name) => `- ${name}`), '');
  if (moment.window) {
    const where = [moment.window.app, moment.window.title].filter(Boolean).join(' — ');
    if (where) lines.push(`The person was working in: ${where}.`);
    if (moment.window.text)
      lines.push(
        'Its text, read from the screen (may have small reading mistakes):',
        '<window>',
        fitWindowText(moment.window.text, moment.windowBudget ?? 2400),
        '</window>',
      );
    if (where || moment.window.text) lines.push('');
  }
  if (moment.documents?.length) lines.push(...documentLines(moment.documents));
  const said = asked.trim();
  const all = whole?.trim() ?? '';
  if (all && all !== said) {
    lines.push(`The person said: ${all}`, '', 'ZOOD does the rest of that itself. Answer this now:', said);
  } else {
    lines.push(`The person said: ${said}`);
  }
  lines.push('', moment.language === 'ar' ? 'Reply in Arabic.' : 'Reply in English.');
  return lines.join('\n');
}

/**
 * The line a second try adds to the person's turn, after an answer that did
 * not hold (`checks.ts`): one cut at its length is asked for shorter, one in
 * the wrong language is told the language again. Nothing for a plain retry.
 */
export function retryLine(how: 'plain' | 'shorter' | 'language' | 'off' | 'blank', language: 'ar' | 'en'): string {
  if (how === 'shorter')
    return 'Your last reply was too long and was cut off before its end. Reply again in at most 120 words, and finish your last sentence.';
  if (how === 'off') return 'Important: your last reply was only an example, not about this message. Answer this message itself.';
  if (how === 'blank') return 'Important: your last reply had no text in it. Write the whole text, every sentence of it, in "text".';
  if (how === 'language')
    return language === 'ar'
      ? 'Important: write the whole reply in Arabic (العربية), not in English.'
      : 'Important: write the whole reply in English, not in Arabic.';
  return '';
}

/**
 * The whole instructions of a second try at a translation. Asked again with
 * `ANSWER_PROMPT`, the lighter model gave its examples for "translate to
 * Arabic: the meeting moved to Monday"; with this line it translates (the
 * real model, 2027-01-01).
 */
export function translatorPrompt(into: 'ar' | 'en'): string {
  return `You are a translator. Translate the person's text into ${into === 'ar' ? 'Arabic' : 'English'}. Write only the translation, nothing before or after it.`;
}

/**
 * Whether an answer tells the day, the date or the time, which every request carries as a note and most do not ask
 * for: «تعبان اليوم وعندي ثلاث اجتماعات» was answered with the date and "work begins at three in the morning".
 */
export function tellsTheDate(answer: string): boolean {
  return /\b20\d\d\b|\btoday['’]?s date is\b|\b(?:mon|tues|wednes|thurs|fri|satur|sun)day,|\btoday is (?:the )?(?:\d|(?:mon|tues|wednes|thurs|fri|satur|sun)day)|اليوم هو (?:يوم )?(?:ال(?:[اأ]حد|[اإ]ثنين|ثلاثاء|[اأ]ربعاء|خميس|جمع[ةه]|سبت)|[\d٠-٩])|تاريخ اليوم|التاريخ(?: هو)? [\d٠-٩]/i.test(answer);
}

/** Words about how the person feels. */
const FEELS =
  /\b(?:nervous|anxious|worried|scared|afraid|stressed|tired|exhausted|sad|upset|overwhelmed|lonely|frustrated|burned out|burnt out|hopeless|excited|(?:i m|i am|so|feel|feeling) (?:\S+ )?(?:happy|glad|proud))\b|مبسوط|فرحان|متحمس|فخور|(?:انا|اني) سعيد|متوتر|قلقان|(?:^| )قلق|خايف|خائف|تعبان|مرهق|زعلان|حزين|متضايق|مضغوط|زهقان|طفشان|محبط|مهموم|مكتئب/;

/** Whether the person says how they feel. */
export function saysAFeeling(words: string): boolean {
  return FEELS.test(normalize(words));
}

/**
 * Whether how they feel is all the person says: nothing asked for, nothing
 * asked. "I am tired, make a plan for my day" is a plan to be made.
 */
export function onlyAFeeling(words: string): boolean {
  const asks = (said: string) => asksBack(said) || ordersIt(said) || asksForText(said) || asksAGeneralQuestion(said) || asksForWords(said);
  return saysAFeeling(words) && !asks(words) && !words.split(/[,.;:!\n،؛]/).some((part) => part.trim() && asks(part.trim()));
}

/**
 * The whole instructions for someone who says how they feel: the lighter
 * model's first, and a second try for the others that gave an example out of
 * `ANSWER_PROMPT`. With that one the lighter model's first answer was poor
 * ten times of ten (the day's date, the feeling said back), and with this
 * good every time it was asked (the real model, 2027-01-01). Asked again with the same
 * instructions, the lighter model told a person worried about tomorrow's
 * meeting today's date; with these few lines it answered the worry, six
 * times of six (the real model, 2027-01-01). Given to other requests it
 * consoled them too, so they are not.
 */
export const FEELING_PROMPT =
  'You are Ask ZOOD, a kind and capable assistant. The person tells you how they feel, or what is ahead of them. Say something kind, and give one or two things that help with exactly that, in two or three plain sentences. Never say that you have done something.';

/**
 * The whole instructions of a second try at a letter whose first try had no
 * words in it. Asked again with the long instructions, the lighter model
 * began an apology for an absence and went on about a file it had updated;
 * with these lines it keeps to what was asked (the real model, 2027-01-01).
 * A reply to what is on the screen keeps the long ones: they hold the screen.
 */
export function letterPrompt(language: 'ar' | 'en'): string {
  return `You write a letter or message for the person. The person is the sender and it is about the person: "I" is the person. It goes to the one they name. Write it in ${language === 'ar' ? 'Arabic' : 'English'}, polite and short: a greeting to that one, two or three sentences that say exactly what was asked for, and a closing. Write only the message, and [ ] where a name, a date or a reason is missing.`;
}

// What a model that thinks may leave in front of its answer.
const THOUGHT = /<think>[\s\S]*?<\/think>\s*/g;
// Letters of scripts the person did not write in: a small model now and then drops a Chinese word into Arabic.
const FOREIGN = /[぀-ヿ㐀-䶿一-鿿豈-﫿가-힯]+/g;

/** The letters of another script a model left in what it wrote (taken out of what is shown): what the work exam counts. */
export function foreignLetters(text: string): string {
  return (text.replace(THOUGHT, '').match(FOREIGN) ?? []).join('');
}

// A formula written as LaTeX, which the island does not draw: between $ signs, or between \( and \) or \[ and \].
const FORMULA = /\$([^$\n]{1,200})\$|\\\(([^\n]{1,200}?)\\\)|\\\[([^\n]{1,200}?)\\\]/g;
const SIGNS: readonly [RegExp, string][] = [
  [/\\(?:text|mathrm|mathbf|mathit)\{([^{}]*)\}/g, '$1'],
  [/\\d?frac\{([^{}]*)\}\{([^{}]*)\}/g, '$1/$2'],
  [/\\sqrt\{([^{}]*)\}/g, '√$1'],
  [/\\times(?![A-Za-z])/g, '×'],
  [/\\cdot(?![A-Za-z])/g, '·'],
  [/\\div(?![A-Za-z])/g, '÷'],
  [/\\pm(?![A-Za-z])/g, '±'],
  [/\\approx(?![A-Za-z])/g, '≈'],
  [/\\neq?(?![A-Za-z])/g, '≠'],
  [/\\leq?(?![A-Za-z])/g, '≤'],
  [/\\geq?(?![A-Za-z])/g, '≥'],
  [/\\([%$#&])/g, '$1'],
  [/\\[,;:! ]/g, ' '],
  [/\^\{?2\}?(?![0-9])/g, '²'],
  [/\^\{?3\}?(?![0-9])/g, '³'],
];

/** A formula as plain signs ("24 × 60 = 1440"), or null where a part of it has no plain sign. */
function plainFormula(inside: string): string | null {
  const text = SIGNS.reduce((so, [mark, sign]) => so.replace(mark, sign), inside).replace(/\s+/g, ' ').trim();
  return /[\\{}^_]/.test(text) ? null : text;
}

/** The answer as it is shown, while it is written and after: no thinking left in, no stray foreign script. */
export function cleanAnswer(text: string): string {
  return text
    .replace(THOUGHT, '')
    .replace(/^<think>[\s\S]*$/, '')
    .replace(FOREIGN, '')
    // "$24 \times 60 = 1440$" is shown as "24 × 60 = 1440". Two prices on a line ("$5 and $10") hold no LaTeX and stay.
    .replace(FORMULA, (all, dollars?: string, round?: string, square?: string) =>
      dollars !== undefined && !dollars.includes('\\') ? all : (plainFormula(dollars ?? round ?? square ?? '') ?? all),
    )
    // Marks the island does not draw: bold and headings are shown as their words.
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}

/**
 * The finished answer as it is shown and marked: one line that begins as a
 * list item is a sentence, so its mark is taken off ("- 15% of 2400 is 360."
 * is what the lighter model writes for one fact). Only at the end: while it
 * is being written a first line may yet be the first of a list.
 */
export function finishedAnswer(written: string): string {
  const text = cleanAnswer(written);
  return text.includes('\n') ? text : text.replace(/^[-•*]\s+(?=\S)/, '');
}

/** A short answer is said whole; a longer one has its first line as what is said and the rest to read. */
const SHORT_ANSWER = 220;

/** The written answer as the island shows and remembers it: what is said, and what is read. */
export function answerDecision(written: string): Decision {
  const text = finishedAnswer(written);
  let say = text;
  let rest = '';
  if (text.length > SHORT_ANSWER || text.includes('\n')) {
    const [first = '', ...more] = text.split('\n');
    if (first.length <= SHORT_ANSWER && !/^\s*(?:[-*•|#]|\d+[.)])/.test(first)) {
      say = first.trim();
      rest = more.join('\n').trim();
    } else {
      // A long first paragraph or a list from the start: its first sentence is what is said.
      const sentence = /^[^\n]{12,200}?[.!?؟](?=\s)/u.exec(text)?.[0];
      say = sentence && !/^\s*(?:[-*•|#]|\d+[.)])/.test(sentence) ? sentence.trim() : '';
      rest = say ? text.slice(sentence!.length).trim() : text;
    }
  }
  return { say: say.replace(/^\*\*(.+)\*\*$/, '$1'), act: 'answer', tool: null, query: '', fields: [], profile: '', x: -1, y: -1, text: rest };
}

// A summary is asked for…
const SUMMARY = /\b(?:summar(?:y|ies|i[sz]e\w*)|sum up|tl;?dr|key points?|main points?)\b|(?:لخ[ّ]?ص|ملخ[ّ]?ص|تلخيص|اختصر|خلاصة|موجز|أهم النقاط|اهم النقاط)/iu;
// …of something longer than a screen: a file, a document, a report, a book.
const WHOLE_FILE = /\b(?:file|document|pdf|report|contract|book|paper|study|manual|policy|chapter|all pages|whole)\b|(?:ملف|مستند|وثيق|تقرير|عقد|كتاب|دراس|لائح|نظام|فصل|كل الصفحات|كامل)/iu;

/**
 * Whether an answer is a summary of only what was on the screen, where the
 * person asked about something longer. Ask ZOOD reads the window it was
 * tapped in — the part of a file that is showing, and of that as much as
 * the model's window holds — so "summarise this report" over page 3 of 100
 * is a summary of page 3. The step then says so, and where the whole file
 * can be summarised (the editor's AI tool reads every page).
 */
export function summaryOfScreenOnly(words: string, window: { app: string; title: string; text: string } | null, budget: number): boolean {
  if (!window || !SUMMARY.test(words)) return false;
  // More on the screen than the model was given: its middle was left out.
  if (window.text.replace(/[ \t]+/g, ' ').trim().length > budget) return true;
  return WHOLE_FILE.test(words) || /\.pdf\b/i.test(window.title) || /zood pdf|محرر زود/i.test(window.app);
}

/**
 * The turn before, in plain words, ahead of the new ones: "and in summer?"
 * or "yes" is then read as the reply it is.
 */
export function plainHistory(turn: LastTurn | null, now: number): { role: 'user' | 'assistant'; content: string }[] {
  if (!stillFresh(turn, now)) return [];
  const answer = [turn.say, turn.text].filter(Boolean).join('\n').slice(0, 1200);
  return [
    { role: 'user', content: turn.words },
    { role: 'assistant', content: answer },
  ];
}
