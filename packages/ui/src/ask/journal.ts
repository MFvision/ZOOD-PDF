import { normalize } from '../ai/chat/commands';
import type { StepEnd } from './checks';

/**
 * What Ask ZOOD remembers, kept on this computer only: the conversations
 * (what was asked and what was answered, the newest kept), and the facts
 * the person asked it to keep ("remember that my manager is Khalid").
 *
 * Before, an answer was remembered for four minutes and then forgotten, so
 * "what did we say yesterday about the budget?" had nothing to go on. Now
 * three things go in front of the model with every question, the way a
 * Claude project remembers earlier work: the kept facts, the last
 * conversations (so "and the other one?" hours later still has its
 * subject), and the earlier conversations that share the question's
 * subject, found by their words. All of it can be seen and forgotten in
 * Settings › AI › Ask ZOOD.
 *
 * Each conversation also keeps what was done for it: the request's steps
 * with how each ended (and why, when it did not get done) and the files
 * that were made. That is the History in the same place: every request,
 * its ticks, its answer and its files, to search, open again and delete.
 *
 * Stored in the app's own local storage (every ZOOD window shares it); never
 * sent anywhere. A broken or foreign value reads as empty.
 */

const KEY = 'warraq.ask.journal.v1';
/** The key it is stored under: a window that shows it reads it again when another window changes it. */
export const JOURNAL_KEY = KEY;
/** Turns kept: the oldest go first. */
export const TURNS_KEPT = 300;
/** Facts kept. */
export const FACTS_KEPT = 60;
/** How much of an answer is kept: enough to read it again in History (a table of a few rows with its pages). */
const ANSWER_KEPT = 4000;

/**
 * An answer as it is kept: whole when it fits, otherwise its whole lines up
 * to the limit and a line that says there was more, so a table is never
 * left with half a row.
 */
export function keptAnswer(text: string): string {
  if (text.length <= ANSWER_KEPT) return text;
  const most = ANSWER_KEPT - 2;
  const cut = text.slice(0, most);
  const line = cut.lastIndexOf('\n');
  return `${line > most / 2 ? cut.slice(0, line) : cut}\n…`;
}

/** A step of a request as History shows it: what it was, how it ended, and the proof or the reason. */
export interface TurnStep {
  label: string;
  end: StepEnd;
  note: string;
}

/** A file a request made. */
export interface TurnFile {
  path: string;
  name: string;
}

export interface Turn {
  at: number;
  words: string;
  say: string;
  text: string;
  /** The request's steps, when it was done as a list. */
  steps?: TurnStep[];
  /** The files it made. */
  files?: TurnFile[];
}

/** Steps and files kept with one turn. */
const STEPS_KEPT = 8;
const FILES_KEPT = 12;

export interface Fact {
  at: number;
  text: string;
}

export interface Journal {
  turns: Turn[];
  facts: Fact[];
}

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function store(): Store | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

const isText = (value: unknown, most: number): value is string =>
  typeof value === 'string' && value.length <= most;

const ENDS = new Set<StepEnd>(['done', 'answered', 'failed', 'stopped']);

/** A turn's steps as kept: only well-formed ones, cut to what History shows. */
function stepsOf(value: unknown): TurnStep[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (step): step is TurnStep =>
        !!step && typeof step === 'object' && isText((step as TurnStep).label, 200) && ENDS.has((step as TurnStep).end) && isText((step as TurnStep).note, 400),
    )
    .slice(0, STEPS_KEPT)
    .map((step) => ({ label: step.label, end: step.end, note: step.note }));
}

/** A turn's files as kept. */
function filesOf(value: unknown): TurnFile[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((file): file is TurnFile => !!file && typeof file === 'object' && isText((file as TurnFile).path, 1024) && isText((file as TurnFile).name, 260))
    .slice(0, FILES_KEPT)
    .map((file) => ({ path: file.path, name: file.name }));
}

export function readJournal(from: Store | null = store()): Journal {
  try {
    const raw: unknown = JSON.parse(from?.getItem(KEY) ?? 'null');
    if (!raw || typeof raw !== 'object') return { turns: [], facts: [] };
    const { turns, facts } = raw as { turns?: unknown; facts?: unknown };
    return {
      turns: (Array.isArray(turns) ? turns : [])
        .filter(
          (t): t is Turn =>
            !!t &&
            typeof t === 'object' &&
            typeof (t as Turn).at === 'number' &&
            isText((t as Turn).words, 2000) &&
            isText((t as Turn).say, 1000) &&
            isText((t as Turn).text, ANSWER_KEPT),
        )
        .map((t) => {
          const steps = stepsOf(t.steps);
          const files = filesOf(t.files);
          return { at: t.at, words: t.words, say: t.say, text: t.text, ...(steps.length ? { steps } : {}), ...(files.length ? { files } : {}) };
        })
        .slice(-TURNS_KEPT),
      facts: (Array.isArray(facts) ? facts : [])
        .filter(
          (f): f is Fact =>
            !!f && typeof f === 'object' && typeof (f as Fact).at === 'number' && isText((f as Fact).text, 400),
        )
        .slice(-FACTS_KEPT),
    };
  } catch {
    return { turns: [], facts: [] };
  }
}

function write(journal: Journal, to: Store | null = store()): void {
  try {
    to?.setItem(KEY, JSON.stringify(journal));
  } catch {
    // Full storage: the older half of the conversations makes room for the new one, the facts stay.
    try {
      to?.setItem(KEY, JSON.stringify({ ...journal, turns: journal.turns.slice(-Math.ceil(journal.turns.length / 2)) }));
    } catch {
      // Blocked storage: the conversation still goes on, unremembered.
    }
  }
}

/** One request, kept: its answer, and when it was done as a list, its steps and the files it made. */
export function keepTurn(turn: Turn, to: Store | null = store()): void {
  const words = turn.words.trim().slice(0, 2000);
  const steps = stepsOf((turn.steps ?? []).map((step) => ({ ...step, label: step.label.slice(0, 200), note: step.note.slice(0, 400) })));
  const files = filesOf(turn.files);
  if (!words || (!turn.say.trim() && !turn.text.trim() && steps.length === 0)) return;
  const journal = readJournal(to);
  const last = journal.turns[journal.turns.length - 1];
  // The same answer shown twice (a re-render) is kept once.
  if (last && last.words === words && last.say === turn.say && turn.at - last.at < 5000) return;
  journal.turns.push({
    at: turn.at,
    words,
    say: turn.say.slice(0, 1000),
    text: keptAnswer(turn.text),
    ...(steps.length ? { steps } : {}),
    ...(files.length ? { files } : {}),
  });
  journal.turns = journal.turns.slice(-TURNS_KEPT);
  write(journal, to);
}

/**
 * A file made later from a request's answer (its "Keep it as" buttons),
 * added to that request, so History opens it from there too. `at` is the
 * time the request was kept under.
 */
export function addTurnFile(at: number, file: TurnFile, to: Store | null = store()): void {
  const journal = readJournal(to);
  const turn = journal.turns.find((one) => one.at === at);
  if (!turn) return;
  const files = filesOf([...(turn.files ?? []).filter((one) => one.path !== file.path), file]);
  if (files.length === 0) return;
  turn.files = files;
  write(journal, to);
}

/** One request taken out of History (and of what is remembered). */
export function forgetTurn(at: number, to: Store | null = store()): void {
  const journal = readJournal(to);
  journal.turns = journal.turns.filter((turn) => turn.at !== at);
  write(journal, to);
}

/** History cleared: every request forgotten, the kept facts stay. */
export function forgetTurns(to: Store | null = store()): void {
  const journal = readJournal(to);
  journal.turns = [];
  write(journal, to);
}

/**
 * The requests History shows for a search, newest first: those whose words,
 * answer, steps or files hold every word typed. All of them for an empty
 * search.
 */
export function searchTurns(journal: Journal, query: string): Turn[] {
  const wanted = normalize(query).split(' ').filter(Boolean);
  const newest = [...journal.turns].reverse();
  if (wanted.length === 0) return newest;
  return newest.filter((turn) => {
    const all = normalize(
      [turn.words, turn.say, turn.text, ...(turn.steps ?? []).flatMap((step) => [step.label, step.note]), ...(turn.files ?? []).map((file) => file.name)].join(' '),
    );
    return wanted.every((word) => all.includes(word));
  });
}

/** A fact to keep; the same fact again is kept once, as new. */
export function keepFact(text: string, at: number, to: Store | null = store()): void {
  const said = text.trim().slice(0, 400);
  if (!said) return;
  const journal = readJournal(to);
  const key = normalize(said);
  journal.facts = journal.facts.filter((fact) => normalize(fact.text) !== key);
  journal.facts.push({ at, text: said });
  journal.facts = journal.facts.slice(-FACTS_KEPT);
  write(journal, to);
}

export function forgetFact(at: number, to: Store | null = store()): void {
  const journal = readJournal(to);
  journal.facts = journal.facts.filter((fact) => fact.at !== at);
  write(journal, to);
}

/** Everything forgotten: conversations and facts. */
export function forgetAll(to: Store | null = store()): void {
  try {
    to?.removeItem(KEY);
  } catch {
    // Nothing to forget.
  }
}

// Words that say nothing about the subject.
const COMMON = new Set(
  (
    'the a an and or of to in on for is are was were be it this that what how why when where who which do does did ' +
    'i you me my we our us can could would please about with from at as by yesterday today earlier last time again ' +
    'tell know want need make give show find get have has had not but then also more some any there here them they ' +
    'من في على عن الى إلى الي و او أو هل ما ماذا كيف ليش لماذا متى وين اين مين هذا هذه هذي ذا اللي الذي التي انا أنا ' +
    'انت أنت احنا نحن لي لك ابي ابغى ابغي امس أمس اليوم قبل كمل كملي قلت قلنا تكلمنا وش ايش شي شيء عشان علشان ' +
    'يعني طيب بس كان كانت يكون مع بعد كل لو اذا إذا ان أن إن قال قل قولي عطني ابيك تقدر ممكن'
  )
    .split(' ')
    .map(normalize),
);

/**
 * A word as it is compared: without the Arabic article and joined
 * prepositions in front, and the commonest endings behind («العقود»,
 * «عقدي», «بالعقد» and «عقد» meet; "contracts" and "contract" too). Rough
 * on purpose: both sides are cut the same way, and it only has to match.
 */
function stem(word: string): string {
  let cut = word.replace(/^(?:وال|بال|كال|فال|لل|ال|و|ب|ل)(?=.{3,})/u, '');
  cut = cut.replace(/(?:هما|كما|هم|هن|ها|نا|كم|ات|ين|ون|ه|ي|ك)$/u, (end) => (cut.length - end.length >= 3 ? '' : end));
  // «ميزانيتي» is «ميزانية» with its ending turned to a «ت» before the «ي».
  if (cut.length >= 5 && cut.endsWith('ت')) cut = cut.slice(0, -1);
  if (/^[a-z]+$/.test(cut)) cut = cut.replace(/(?:ies|es|s|ing|ed)$/u, (end) => (cut.length - end.length >= 4 ? '' : end));
  return cut;
}

/** The words of `text` that name its subject, as they are compared. */
export function subjectWords(text: string): string[] {
  return [
    ...new Set(
      normalize(text)
        .split(' ')
        .filter((word) => word.length >= 3 && !COMMON.has(word))
        .map(stem)
        .filter((word) => word.length >= 3 && !COMMON.has(word)),
    ),
  ];
}

// "yesterday", "last time", "what we talked about", «أمس», «اللي قلت لك», «كمل».
const BACK =
  /\b(?:yesterday|last (?:time|week|night)|earlier|before|we (?:talked|spoke|discussed|said|decided)|you (?:said|told|wrote)|i (?:told|asked) you|that thing|continue|carry on|remember (?:when|what))\b|(?:امس|البارح|المره الماضيه|قبل شوي|قبل يومين|تكلمنا|قلت لك|قلتلك|قلت لي|قلتلي|اللي قلته|اتفقنا|كمل|كملي|تذكر)/;

/** Whether the words point back at an earlier conversation. */
export function refersBack(words: string): boolean {
  return BACK.test(normalize(words));
}

/** A conversation this fresh is the follow-up's own (`followUp.ts`), not looked up. */
const FOLLOW_UP_MS = 4 * 60_000;
/** The last conversations are in front of the model for this long, whatever they were about. */
export const RECENT_MS = 12 * 60 * 60_000;

/**
 * The earlier turns about what `words` is about: those sharing the most
 * subject words, newer first among equals, at most `most`, in the order
 * they happened. One shared word is enough when the person points back
 * ("what we said yesterday about the budget") or names little else; two
 * otherwise, so a chance word does not bring an unrelated conversation in.
 */
export function recallTurns(words: string, journal: Journal, now: number, most = 3): Turn[] {
  const wanted = subjectWords(words);
  if (wanted.length === 0) return [];
  const needed = refersBack(words) || wanted.length <= 2 ? 1 : 2;
  const before = now - FOLLOW_UP_MS;
  return journal.turns
    .filter((turn) => turn.at < before)
    .map((turn) => {
      const has = new Set(subjectWords(`${turn.words} ${turn.say} ${turn.text}`));
      const score = wanted.filter((word) => has.has(word)).length;
      return { turn, score };
    })
    .filter((one) => one.score >= needed)
    .sort((a, b) => b.score - a.score || b.turn.at - a.turn.at)
    .slice(0, most)
    .map((one) => one.turn)
    .sort((a, b) => a.at - b.at);
}

/**
 * The last conversations, whatever they were about: what "do the same for
 * the other one" or "and what about his brother?" hours later goes on
 * from. Not the one still fresh, which the follow-up carries itself.
 */
export function recentTurns(journal: Journal, now: number, most = 2): Turn[] {
  return journal.turns.filter((turn) => turn.at < now - FOLLOW_UP_MS && turn.at > now - RECENT_MS).slice(-most);
}

/** The kept facts that go in front of the model: those about the same subject first, then the newest. */
export function factsFor(words: string, journal: Journal, most = 8): Fact[] {
  const wanted = new Set(subjectWords(words));
  const scored = journal.facts.map((fact, i) => ({
    fact,
    i,
    score: subjectWords(fact.text).filter((word) => wanted.has(word)).length,
  }));
  return scored
    .sort((a, b) => b.score - a.score || b.i - a.i)
    .slice(0, most)
    .sort((a, b) => a.i - b.i)
    .map((one) => one.fact);
}

/** The date of a turn as the model is told it: the day, in the person's language. */
function day(at: number, language: 'ar' | 'en'): string {
  try {
    return new Date(at).toLocaleDateString(language === 'ar' ? 'ar-SA-u-ca-gregory' : 'en-GB', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
    });
  } catch {
    return new Date(at).toISOString().slice(0, 10);
  }
}

/** How long ago, in words the model reads: "20 minutes ago", "3 hours ago". */
function ago(at: number, now: number): string {
  const minutes = Math.max(1, Math.round((now - at) / 60_000));
  if (minutes < 90) return `${minutes} minutes ago`;
  return `${Math.round(minutes / 60)} hours ago`;
}

const turnLine = (turn: Turn, when: string, most: number) => {
  const answer = [turn.say, turn.text].filter(Boolean).join(' ').replace(/\s+/g, ' ').slice(0, most);
  return `- ${when}: they said "${turn.words.replace(/\s+/g, ' ').slice(0, 240)}"; you answered: ${answer}`;
};

/**
 * What is remembered, as notes for the model beside a request: the kept
 * facts, the last conversations, and the earlier ones about the same
 * subject, each with when it was. At most `budget` characters, the facts
 * and the last conversations first: a small model on a slow computer reads
 * every note before it says a word. Empty when there is nothing.
 */
export function memoryNotes(words: string, journal: Journal, now: number, language: 'ar' | 'en', budget = 2400): string[] {
  const lines: string[] = [];
  let left = budget;
  /** A group of notes under its heading, as many as fit. */
  const add = (heading: string, notes: string[]) => {
    const fit: string[] = [];
    for (const note of notes) {
      if (note.length > left) break;
      left -= note.length;
      fit.push(note);
    }
    if (fit.length) lines.push(heading, ...fit, '');
  };
  add(
    'What the person asked you to remember (use it when it helps; never read it out unasked):',
    factsFor(words, journal).map((fact) => `- (kept ${day(fact.at, language)}) ${fact.text.slice(0, 240)}`),
  );
  const recent = recentTurns(journal, now);
  add(
    'The last conversations with the person (they may be going on from these):',
    recent.map((turn) => turnLine(turn, ago(turn.at, now), 280)),
  );
  add(
    'Earlier conversations with the person about the same subject:',
    recallTurns(words, journal, now)
      .filter((turn) => !recent.includes(turn))
      .map((turn) => turnLine(turn, day(turn.at, language), 600)),
  );
  return lines;
}
