/**
 * Filling in a form by talking: one question at a time, and nothing written
 * before the person has heard or seen what will be written.
 *
 * This is the conversation alone, as a value and the steps from one to the
 * next: no microphone, no voice, no form. `useFormTalk.ts` says what a step
 * says, writes what it asks to be written, and answers what came of it.
 *
 * The rules it keeps:
 * - A detail from My details is offered, never put in by itself.
 * - What was heard is said back, and written on a "yes" only. A choice said
 *   in its own words, and a yes to a tick box, are the answer already: they
 *   are written and said.
 * - "No" to a tick box leaves it empty. Silence and a guess write nothing.
 * - "Undo" takes back the last thing written, and asks it again.
 */
import type { Lang, TKey } from '../../i18n/messages';
import { languageOf } from '../../ask/plan';
import { tooLong } from '../profile/fit';
import type { Target } from '../profile/wallet';
import { choiceSaid, confirmation, tidied, wordIn } from './answers';
import type { Left, Question, Values } from './formQuestions';
import { answerFor, saidAs } from './written';

/** Something said to the person: shown with `params`, and spoken with `spoken` in the place of any that read differently aloud. */
export interface Say {
  key: TKey;
  params?: Readonly<Record<string, string | number>>;
  spoken?: Readonly<Record<string, string>>;
}

/** What would be written, waiting for a yes or on its way. */
interface Pending {
  set: Values;
  or?: Values;
  /** As it is shown in the field. */
  value: string;
  iso?: string;
}

/** One thing written, with what the form held before. */
export interface Written {
  at: number;
  before: Values;
  value: string;
  iso?: string;
}

export interface FormTalk {
  questions: readonly Question[];
  left: readonly Left[];
  at: number;
  stage: 'ask' | 'confirm' | 'writing' | 'over';
  pending: Pending | null;
  /** Answers not understood for this question. */
  misses: number;
  written: readonly Written[];
  /** Questions passed over. */
  skipped: readonly number[];
}

export interface Step {
  talk: FormTalk;
  say: readonly Say[];
  /** To be written now; `wrote` or `refused` is the next step. */
  write?: { set: Values; or?: Values };
  /** To be put back as it was. */
  restore?: Values;
}

export interface Hearing {
  lang: Lang;
  today: Date;
}

/** Choices read out at most: more are on the screen, and the person names one. */
export const READ_OUT = 6;
/** Not understood this many times: typing is suggested. */
const SUGGEST_TYPING = 2;
/** Fields named at the end, at most. */
const NAMED_LEFT = 4;

/** My details' values that are said only by their last four signs. */
const HIDDEN: ReadonlySet<Target> = new Set<Target>(['nationalId', 'passportNo', 'bank.iban']);

const quote = (label: string) => label.slice(0, 160);

function listOf(words: readonly string[], lang: Lang): string {
  return words.join(lang === 'ar' ? '، ' : ', ');
}

/** The question as it is first asked. */
function asking(talk: FormTalk, lang: Lang, offerKnown = true): { talk: FormTalk; say: Say[] } {
  const question = talk.questions[talk.at];
  if (!question) return { talk, say: [] };
  const label = quote(question.label);
  const fresh = { ...talk, stage: 'ask' as const, pending: null, misses: 0 };
  if (question.kind === 'tick') return { talk: fresh, say: [{ key: 'talk.form.tick', params: { label } }] };
  if (question.kind === 'choice') {
    const known = offerKnown && question.known !== null ? question.choices[question.known] : undefined;
    if (known) {
      return { talk: { ...fresh, stage: 'confirm', pending: { set: known.set, or: known.or, value: known.label } }, say: [{ key: 'talk.form.known', params: { label, value: known.label } }] };
    }
    const labels = question.choices.map((choice) => choice.label);
    return {
      talk: fresh,
      say: [labels.length <= READ_OUT ? { key: 'talk.form.choose', params: { label, choices: listOf(labels, lang) } } : { key: 'talk.form.chooseMany', params: { label, count: labels.length } }],
    };
  }
  if (offerKnown && question.known) {
    const value = question.known;
    const hidden = question.target !== null && HIDDEN.has(question.target) && value.length > 4;
    return {
      talk: { ...fresh, stage: 'confirm', pending: { set: { [question.names[0]!]: value }, value } },
      say: [
        hidden
          ? { key: 'talk.form.knownEnding', params: { label, value: `…${value.slice(-4)}` }, spoken: { value: saidAs(value.slice(-4), 'digits', lang) } }
          : { key: 'talk.form.known', params: { label, value }, spoken: { value: saidAs(value, question.takes, lang) } },
      ],
    };
  }
  return { talk: fresh, say: [{ key: question.takes === 'date' || question.takes === 'hijri' ? 'talk.form.askDate' : 'talk.form.ask', params: { label } }] };
}

/** The end: what was filled in, and what is the person's to do. */
function over(talk: FormTalk, lang: Lang): Step {
  const waiting = [
    ...talk.left.map((one) => one.label),
    ...talk.questions.filter((_, at) => (talk.skipped.includes(at) || at >= talk.at) && !talk.written.some((one) => one.at === at)).map((one) => one.label),
  ];
  const labels = [...new Set(waiting.filter((label) => label !== '').map(quote))];
  const say: Say[] = [{ key: talk.written.length === 0 ? 'talk.form.doneNone' : talk.written.length === 1 ? 'talk.form.doneOne' : 'talk.form.done', params: { count: talk.written.length } }];
  if (waiting.length > 0) {
    say.push(
      labels.length > 0 && waiting.length <= NAMED_LEFT && labels.length === waiting.length
        ? { key: 'talk.form.leftNamed', params: { labels: listOf(labels, lang) } }
        : { key: 'talk.form.left', params: { count: waiting.length } },
    );
  }
  if (talk.written.length > 0) say.push({ key: 'talk.form.check' });
  return { talk: { ...talk, stage: 'over', pending: null }, say };
}

/** On to the next question, or to the end. */
function next(talk: FormTalk, lang: Lang, first: readonly Say[] = []): Step {
  // A question answered before (the person went back) is not asked twice.
  let at = talk.at + 1;
  while (talk.written.some((one) => one.at === at)) at += 1;
  const moved = { ...talk, at };
  if (at >= talk.questions.length) {
    const end = over(moved, lang);
    return { ...end, say: [...first, ...end.say] };
  }
  const asked = asking(moved, lang);
  return { talk: asked.talk, say: [...first, ...asked.say] };
}

export function begin(questions: readonly Question[], left: readonly Left[], lang: Lang): Step {
  const talk: FormTalk = { questions, left, at: 0, stage: 'ask', pending: null, misses: 0, written: [], skipped: [] };
  if (questions.length === 0) return { talk: { ...talk, stage: 'over' }, say: [{ key: left.length > 0 ? 'talk.form.nothingLeft' : 'talk.form.nothing' }] };
  const asked = asking(talk, lang);
  return { talk: asked.talk, say: [{ key: 'talk.form.begin', params: { count: questions.length } }, ...asked.say] };
}

/** What did not make an answer: said again, plainer, and with typing offered in time. */
function missed(talk: FormTalk, say: Say): Step {
  const misses = talk.misses + 1;
  return { talk: { ...talk, misses }, say: misses >= SUGGEST_TYPING ? [say, { key: 'talk.form.orType' }] : [say] };
}

const writing = (talk: FormTalk, pending: Pending, say: readonly Say[] = []): Step => ({ talk: { ...talk, stage: 'writing', pending }, say, write: { set: pending.set, or: pending.or } });

/** The answer to the question itself. */
function answered(talk: FormTalk, words: string, { lang, today }: Hearing): Step {
  const question = talk.questions[talk.at]!;
  const label = quote(question.label);
  if (question.kind === 'tick') {
    const word = wordIn(words);
    if (word === 'yes') return writing(talk, { set: question.set, value: '✓' });
    if (word === 'no') return next(talk, lang);
    return missed({ ...talk, stage: 'ask', pending: null }, { key: 'talk.form.yesOrNo' });
  }
  if (question.kind === 'choice') {
    const said = choiceSaid(words, question.choices.map((choice) => choice.label));
    const choice = said && question.choices[said.at];
    if (choice && said.sure) return writing(talk, { set: choice.set, or: choice.or, value: choice.label });
    if (choice) return { talk: { ...talk, stage: 'confirm', pending: { set: choice.set, or: choice.or, value: choice.label } }, say: [{ key: 'talk.form.didYouMean', params: { value: choice.label } }] };
    if (question.free) {
      const value = answerFor(words, 'text', {}, today)?.value;
      if (value) return { talk: { ...talk, stage: 'confirm', pending: { set: { [question.free]: value }, value } }, say: [{ key: 'talk.form.right', params: { value } }] };
    }
    return missed({ ...talk, stage: 'ask', pending: null }, { key: 'talk.form.notAChoice' });
  }
  const answer = answerFor(words, question.takes, question.box, today);
  if (!answer) return missed({ ...talk, stage: 'ask', pending: null }, { key: `talk.form.again.${question.takes}` as TKey });
  if (tooLong(answer.value, question.box)) {
    return missed({ ...talk, stage: 'ask', pending: null }, { key: 'talk.form.tooLong', params: { label, count: question.box.maxLength ?? 0 } });
  }
  return {
    talk: { ...talk, stage: 'confirm', pending: { set: { [question.names[0]!]: answer.value }, value: answer.value, iso: answer.iso } },
    say: [{ key: 'talk.form.right', params: { value: answer.value }, spoken: { value: saidAs(answer.value, question.takes, lang, answer.iso) } }],
  };
}

/** The last thing written taken back, and asked again. */
function undo(talk: FormTalk, lang: Lang): Step {
  const last = talk.written.at(-1)!;
  const asked = asking({ ...talk, at: last.at, written: talk.written.slice(0, -1), skipped: talk.skipped.filter((one) => one !== last.at) }, lang, false);
  return { talk: asked.talk, restore: last.before, say: [{ key: 'talk.form.undone' }, ...asked.say] };
}

/** The person said (or typed) `words`. */
export function heard(talk: FormTalk, words: string, hearing: Hearing): Step {
  const { lang } = hearing;
  const question = talk.questions[talk.at];
  // While something is being written nothing else is decided: the words are for the question after it.
  if (talk.stage === 'writing' || tidied(words) === '') return { talk, say: [] };
  // The last answer can be taken back at the end too.
  if (talk.stage === 'over' || !question) return wordIn(words) === 'undo' && talk.written.length > 0 ? undo(talk, lang) : { talk, say: [] };

  // "No" and "Other" may be a list's own choices, before they are words to the conversation.
  const named = talk.stage === 'ask' && question.kind === 'choice' ? choiceSaid(words, question.choices.map((choice) => choice.label)) : null;
  if (!named?.sure) {
    switch (wordIn(words)) {
      case 'stop':
        return over(talk, lang);
      case 'skip':
        return next({ ...talk, skipped: [...talk.skipped, talk.at] }, lang);
      case 'repeat': {
        if (talk.stage === 'ask') return { talk, say: asking(talk, lang, false).say };
        const { pending } = talk;
        if (!pending) return { talk, say: [] };
        const takes = question.kind === 'text' ? question.takes : 'text';
        return { talk, say: [{ key: 'talk.form.right', params: { value: pending.value }, spoken: { value: saidAs(pending.value, takes, lang, pending.iso) } }] };
      }
      case 'back': {
        if (talk.at === 0) return { talk, say: [{ key: 'talk.form.first' }, ...asking(talk, lang).say] };
        const at = talk.at - 1;
        const asked = asking({ ...talk, at, skipped: talk.skipped.filter((one) => one !== at) }, lang, false);
        return asked;
      }
      case 'undo':
        return talk.written.length > 0 ? undo(talk, lang) : { talk, say: [{ key: 'talk.form.nothingToUndo' }] };
      default:
    }
  }
  if (talk.stage === 'confirm' && talk.pending) {
    const said = confirmation(words);
    if (said?.yes) return writing(talk, talk.pending);
    if (said && said.instead === '') {
      const asked = asking(talk, lang, false);
      return { talk: asked.talk, say: asked.say };
    }
    // A value instead of a yes or a no is a new answer: it is said back too.
    return answered(talk, said ? said.instead : words, hearing);
  }
  return answered(talk, words, hearing);
}

/** What was asked to be written is in the form; `before` is what the form held. */
export function wrote(talk: FormTalk, before: Values, lang: Lang): Step {
  const { pending } = talk;
  if (talk.stage !== 'writing' || !pending) return { talk, say: [] };
  const earlier = talk.written.find((one) => one.at === talk.at);
  const written = [...talk.written.filter((one) => one.at !== talk.at), { at: talk.at, before: earlier?.before ?? before, value: pending.value, iso: pending.iso }];
  const question = talk.questions[talk.at];
  // Written without a "is that right?": said now.
  const say: Say[] = question?.kind === 'tick' ? [{ key: 'talk.form.ticked' }] : question?.kind === 'choice' ? [{ key: 'talk.form.chosen', params: { value: pending.value } }] : [];
  return next({ ...talk, written, pending: null }, lang, say);
}

/** The form would not take it: asked again, with the form's own reason, or left to the person when it could not be written at all. */
export function refused(talk: FormTalk, reason: TKey | null, lang: Lang): Step {
  if (talk.stage !== 'writing') return { talk, say: [] };
  if (reason) return missed({ ...talk, stage: 'ask', pending: null }, { key: reason });
  return next({ ...talk, pending: null, skipped: [...talk.skipped, talk.at] }, lang, [{ key: 'talk.form.failed' }]);
}

/** The person filled the field in by hand meanwhile: theirs stays, and the conversation goes on. */
export function kept(talk: FormTalk, lang: Lang): Step {
  return next({ ...talk, pending: null }, lang, [{ key: 'talk.form.kept' }]);
}

/** Ended by the person's own Stop button: what was filled and what is left, as "stop" says it. */
export const ended = (talk: FormTalk, lang: Lang): Step => over(talk, lang);

/**
 * The languages the answer to the question on hand can be in: the one the
 * person is asked in, and the form's own where it is the other — an English
 * name for an English label. An e-mail address and a code are said in Latin
 * letters by everybody. A yes or a no is in the language it was asked in.
 */
export function answersIn(talk: FormTalk, lang: Lang): Lang[] {
  const question = talk.questions[talk.at];
  if (!question || talk.stage !== 'ask' || question.kind === 'tick') return [lang];
  const words = question.kind === 'choice' ? question.choices.map((choice) => choice.label) : question.takes === 'text' ? [question.label] : [];
  const others = question.kind === 'text' && (question.takes === 'email' || question.takes === 'code' || question.takes === 'iban') ? (['en'] as const) : [];
  return [...new Set<Lang>([lang, ...others, ...words.filter((word) => /\p{L}/u.test(word)).map(languageOf)])];
}
