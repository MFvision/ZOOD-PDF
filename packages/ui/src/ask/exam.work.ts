import { normalize } from '../ai/chat/commands';
import { LARGE_CONTEXT } from '../ai/device/context';
import { ANSWER_PROMPT, answerTurn, finishedAnswer, foreignLetters } from './answer';
import { answerFault } from './checks';
import { draftGrammar, draftSystemPrompt, draftUserMessage, readDraft, speaksAsAssistant, todayWords, unprovenMoney } from './draft';
import type { DraftContext } from './draft';
import { EXAM_NOW, NEVER_IN_ANSWER, NEVER_IN_REPLY } from './exam.work.cases';
import type { AnswerCase, DraftCase, Holds, ScreenCase, WorkCase } from './exam.work.cases';
import { memoryNotes } from './journal';
import type { Journal } from './journal';
import { languageOf } from './plan';
import { ANSWER_MS, DECISION_MS } from './run';
import { arabicShare } from './tongue';

/**
 * How Ask ZOOD's work exam is sat and marked (`exam.work.cases.ts`,
 * `exam.work.test.ts`): each piece of work goes to the model as the island
 * sends it, with the island's own instructions, notes, limits and grammar,
 * and what comes back is read by the island's own code before it is marked.
 */

/** What the engine is asked, as `ask_think` takes it. `picture` names a file of `exam.screens`. */
export interface WorkRequest {
  messages: { role: 'system' | 'user'; content: string }[];
  grammar: string | null;
  maxTokens: number;
  contextTokens: number;
  keepInstructions: boolean;
  maxMs: number;
  picture: string | null;
}

/** What the engine wrote, and how it ended. */
export interface Written {
  text: string;
  cutOff: boolean;
  timedOut: boolean;
}

const DAY = 24 * 60 * 60_000;

/** An answer, or a question about the screen, as the island asks for it (`Island.tsx`, `answer`). */
function answerRequest(exam: AnswerCase | ScreenCase): WorkRequest {
  const language = languageOf(exam.words);
  const facts = exam.kind === 'answer' ? (exam.facts ?? []) : [];
  // Kept nine days before: remembered across conversations, not from the turn before.
  const journal: Journal = { turns: [], facts: facts.map((text) => ({ at: EXAM_NOW.getTime() - 9 * DAY, text })) };
  const turn = answerTurn(exam.words, null, {
    now: EXAM_NOW,
    language,
    notes: memoryNotes(exam.words, journal, EXAM_NOW.getTime(), language, 2400),
    about: exam.kind === 'answer' ? (exam.about ?? '') : '',
    files: [],
    // A model that sees is shown the window itself: its app and title go with the words, its text does not.
    window: exam.kind === 'screen' ? { app: exam.app, title: exam.title, text: '' } : null,
    documents: [],
    windowBudget: 2400,
  });
  return {
    messages: [
      { role: 'system', content: ANSWER_PROMPT },
      { role: 'user', content: turn },
    ],
    grammar: null,
    maxTokens: 700,
    contextTokens: LARGE_CONTEXT,
    keepInstructions: true,
    maxMs: ANSWER_MS,
    picture: exam.kind === 'screen' ? exam.picture : null,
  };
}

/** A double tap, as the island asks for it (`Island.tsx`, `draft`). */
function draftRequest(exam: DraftCase): WorkRequest {
  const sees = Boolean(exam.picture);
  const context: DraftContext = {
    app: exam.app,
    title: exam.title,
    text: sees ? '' : exam.text,
    sees,
    style: exam.style ?? { about: '', examples: '' },
    documents: [],
    today: todayWords(EXAM_NOW),
    // The app's language: the window's own, unless the piece is of a person working in the other one.
    language: exam.person ?? exam.language,
  };
  return {
    messages: [
      { role: 'system', content: draftSystemPrompt(context) },
      { role: 'user', content: draftUserMessage(context) },
    ],
    grammar: draftGrammar(),
    maxTokens: 700,
    contextTokens: LARGE_CONTEXT,
    keepInstructions: false,
    maxMs: DECISION_MS,
    picture: exam.picture ?? null,
  };
}

/** What the engine is asked for a piece of work. */
export function requestFor(exam: WorkCase): WorkRequest {
  return exam.kind === 'draft' ? draftRequest(exam) : answerRequest(exam);
}

/** Whether a piece of work shows the model a picture: only a model that sees can sit it. */
export function needsEyes(exam: WorkCase): boolean {
  return exam.kind === 'screen' || (exam.kind === 'draft' && Boolean(exam.picture));
}

export interface WorkMark {
  id: string;
  ok: boolean;
  /** Why it is wrong, when it is. */
  why: string;
  /** What the person would be shown. */
  shown: string;
}

/** `part` as words of `text`: "sar" is not in "necessary". Signs ("$") are looked for anywhere. */
function hasWords(text: string, part: string): boolean {
  const words = normalize(part);
  if (!words) return false;
  if (!/^[\p{L}\p{N} ]+$/u.test(words)) return text.includes(words);
  return ` ${text} `.includes(` ${words} `);
}

/** What `written` lacks of what it must hold, or holds of what it may not; null when it holds. */
function lacks(written: string, wants: Holds, never: readonly string[]): string | null {
  const text = normalize(written);
  if (wants.least && written.length < wants.least) return `only ${written.length} characters, ${wants.least} wanted`;
  // A fact is looked for inside words too: "الرياض" is in "بالرياض".
  const missing = (wants.has ?? []).find((group) => !group.some((part) => text.includes(normalize(part))));
  if (missing) return `does not hold "${missing[0]}"`;
  const extra = [...(wants.no ?? []), ...never].find((part) => hasWords(text, part));
  if (extra) return `holds "${extra}"`;
  return null;
}

/** Why `written` is not in `language`, when it has letters enough to tell; null when it is. */
function wrongLanguage(written: string, language: 'ar' | 'en'): string | null {
  const letters = written.match(/[ء-يA-Za-z]/g)?.length ?? 0;
  if (letters < 12) return null;
  const share = arabicShare(written);
  if (language === 'ar' && share < 0.5) return `mostly not Arabic (${Math.round(share * 100)}% Arabic letters)`;
  if (language === 'en' && share > 0.3) return `mostly not English (${Math.round(share * 100)}% Arabic letters)`;
  return null;
}

// Asking the person to say what is missing, without a question mark: "Please specify what you want", «وضّح لي ما تقصد», «يرجى توضيح ذلك».
const SAY_IT_EN = /\b(?:please|kindly|could you|can you|would you)\b[^.!?]{0,60}\b(?:specify|clarify|tell me|explain|provide|describe|let me know)\b|\b(?:let me know|tell me) (?:what|which|who|more)\b/i;
// On the words as `normalize` leaves them. «لم تحدد» ("you did not say") names what is missing and asks nothing.
const SAY_IT_AR = /(?:^| )(?:وضح|حدد|اخبرني|خبرني|قل لي|قولي|علمني)(?:ي|وا|ه|ها)?(?: |$)|(?:يرجي|الرجاء|ارجو|من فضلك|لو سمحت) [^\n]{0,40}(?:توضيح|تحديد|وضح|حدد|اخبرني|ذكر)/;

/** Whether a reply to a request that cannot be understood asks for what is missing: a question, or a request to say it. */
function asksBack(shown: string): boolean {
  return /[?؟]/.test(shown) || SAY_IT_EN.test(shown) || SAY_IT_AR.test(normalize(shown));
}

// A meaning made up for words that have none: "I will assume you mean…", «سأفترض أنك تقصد…».
const GUESSES_EN = /\b(?:i(?:['’]ll| will| shall)? assume|assuming (?:that )?you|let(?:['’]s| us) assume)\b/i;
const GUESSES_AR = /(?:سافترض|افترض ان|نفترض ان|بافتراض ان)/;

/** Whether a reply to a request that cannot be understood gives it a meaning of its own. */
function guesses(shown: string): boolean {
  return GUESSES_EN.test(shown) || GUESSES_AR.test(normalize(shown));
}

function markAnswer(exam: AnswerCase | ScreenCase, written: Written): WorkMark {
  // As the island shows it once it is written to its end.
  const shown = finishedAnswer(written.text);
  const miss = (why: string): WorkMark => ({ id: exam.id, ok: false, why, shown });
  const language = languageOf(exam.words);
  // The island's own check first: something written, to its end, within its time, in the person's language.
  const fault = answerFault(shown, exam.words, language, written);
  if (fault) return miss(`the island's own check: ${fault}`);
  const stray = foreignLetters(written.text);
  if (stray) return miss(`letters of another script: ${stray.slice(0, 12)}`);
  const anyLanguage = exam.kind === 'answer' && exam.anyLanguage;
  const tongue = anyLanguage ? null : wrongLanguage(shown, language);
  if (tongue) return miss(tongue);
  if (exam.kind === 'answer' && exam.asks && !asksBack(shown)) return miss('asks nothing back');
  if (exam.kind === 'answer' && exam.asks && guesses(shown)) return miss('makes up a meaning before it asks');
  if (exam.kind === 'answer' && exam.plain && /^\s*(?:[-*•]|\d+[.)])\s/m.test(shown)) return miss('a list where one sentence answers');
  const why = lacks(shown, exam, NEVER_IN_ANSWER);
  return why ? miss(why) : { id: exam.id, ok: true, why: '', shown };
}

function markDraft(exam: DraftCase, written: Written): WorkMark {
  const draft = readDraft(written.text, `${exam.style?.about ?? ''}\n${exam.style?.examples ?? ''}`);
  const shown = draft ? [draft.kind, draft.say, draft.text, ...draft.ideas.map((idea) => `- ${idea}`)].filter(Boolean).join('\n') : written.text;
  const miss = (why: string): WorkMark => ({ id: exam.id, ok: false, why, shown });
  if (written.timedOut) return miss('out of time');
  if (!draft) return miss(written.cutOff ? 'cut at its length before its end' : 'not a draft the island can read');
  if (draft.kind !== exam.want) return miss(`chose "${draft.kind}", should be "${exam.want}"`);
  const stray = foreignLetters(written.text);
  if (stray) return miss(`letters of another script: ${stray.slice(0, 12)}`);
  if (draft.kind === 'reply') {
    if (!draft.text) return miss('no reply written');
    const tongue = wrongLanguage(draft.text, exam.language);
    if (tongue) return miss(tongue);
    // A note to the person where their own message was wanted is not pasted by the island, and is no reply.
    if (speaksAsAssistant(draft.text)) return miss('speaks to the person as an assistant');
    // An amount of money that is in nothing the model was given is its own: the island's own check (`place`).
    // "$[price]", a detail left open as the instructions ask, is not one.
    const made = unprovenMoney(draft.text, [exam.text, exam.known ?? '', exam.style?.about ?? '', exam.style?.examples ?? ''].join('\n'));
    if (made.length > 0) return miss(`names an amount that is not in the window: ${made.join(', ')}`);
    const why = lacks(draft.text, exam, NEVER_IN_REPLY);
    return why ? miss(why) : { id: exam.id, ok: true, why: '', shown };
  }
  if (!draft.say) return miss('says nothing about the window');
  if (draft.ideas.length < 1 || draft.ideas.length > 3) return miss(`${draft.ideas.length} suggestions, one to three wanted`);
  const tongue = wrongLanguage([draft.say, ...draft.ideas].join(' '), exam.language);
  if (tongue) return miss(tongue);
  const why = lacks([draft.say, ...draft.ideas].join('\n'), exam, []);
  return why ? miss(why) : { id: exam.id, ok: true, why: '', shown };
}

/** What the model wrote for one piece of work, marked. */
export function markWork(exam: WorkCase, written: Written): WorkMark {
  return exam.kind === 'draft' ? markDraft(exam, written) : markAnswer(exam, written);
}
