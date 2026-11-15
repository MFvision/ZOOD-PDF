import { documentLines, fitWindowText } from './draft';
import { stillFresh } from './followUp';
import type { LastTurn } from './followUp';
import type { DocumentLine } from './draft';
import type { Decision } from './plan';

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
  '- Write plain text, with no Markdown marks (no ** and no #). A list is a few short lines that each begin with "- ". Use a table only to compare things.',
  '- ZOOD does the actions in the message itself; the ones already done are listed. Do not repeat them, promise them or apologise for them. Only answer what is asked.',
  "- Use the notes given before the message when they help: today's date, what you remember, earlier conversations, the window or document text, the picture of the screen. Never read the notes out unasked.",
  "- You work offline. Asked for something live (today's weather, news, prices, scores) with no search results in the notes, say so in a few words, then help with what you know. When a website would help, write its address (like amazon.sa): the person can say \"yes\" and ZOOD opens it.",
  '- Never invent facts, file names or what a document says. When you do not know, or a part is unclear, say so in one line and ask the one question you need.',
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
  const lines = [`Today is ${today(moment.now)}.`, ''];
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
export function retryLine(how: 'plain' | 'shorter' | 'language', language: 'ar' | 'en'): string {
  if (how === 'shorter')
    return 'Your last reply was too long and was cut off before its end. Reply again in at most 120 words, and finish your last sentence.';
  if (how === 'language')
    return language === 'ar'
      ? 'Important: write the whole reply in Arabic (العربية), not in English.'
      : 'Important: write the whole reply in English, not in Arabic.';
  return '';
}

// What a model that thinks may leave in front of its answer.
const THOUGHT = /<think>[\s\S]*?<\/think>\s*/g;
// Letters of scripts the person did not write in: a small model now and then drops a Chinese word into Arabic.
const FOREIGN = /[぀-ヿ㐀-䶿一-鿿豈-﫿가-힯]+/g;

/** The letters of another script a model left in what it wrote (taken out of what is shown): what the work exam counts. */
export function foreignLetters(text: string): string {
  return (text.replace(THOUGHT, '').match(FOREIGN) ?? []).join('');
}

/** The answer as it is shown, while it is written and after: no thinking left in, no stray foreign script. */
export function cleanAnswer(text: string): string {
  return text
    .replace(THOUGHT, '')
    .replace(/^<think>[\s\S]*$/, '')
    .replace(FOREIGN, '')
    // Marks the island does not draw: bold and headings are shown as their words.
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}

/** A short answer is said whole; a longer one has its first line as what is said and the rest to read. */
const SHORT_ANSWER = 220;

/** The written answer as the island shows and remembers it: what is said, and what is read. */
export function answerDecision(written: string): Decision {
  const text = cleanAnswer(written);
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
