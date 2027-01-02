import type { Step } from './agent';
import type { AnswerFault, MadeFile, StepEnd } from './checks';
import type { TurnStep } from './journal';
import { markdownTable } from './research';

/**
 * A request as the list Ask ZOOD works through (`Island.tsx`): how long each
 * kind of step may take, what a later step is made from, which files a quick
 * tool takes up from the step before it, and how the list is written down
 * for History.
 *
 * Until 0.4.38 a step had no limit: a model that was slow, or stuck, kept
 * the island on "Thinking…" for as long as it liked, and a computer that had
 * to be restarted came back to the same request. Now every step has a
 * clock the person can see, a limit, and a Stop.
 */

/** What a step left to read: an answer, or what a search found. */
export interface StepResult {
  /** The step it came from. */
  at: number;
  /** The words that asked for it. */
  words: string;
  text: string;
  /** It came from a search of the web. */
  web: boolean;
}

export const MINUTE = 60_000;

/**
 * The longest each kind of step may work. Past it the step is stopped and
 * marked with a cross that says so, and the list goes on: nothing is left
 * running behind it. A model call is given a little less, so the engine
 * stops it itself and what it wrote so far is still shown (`ai.rs`, `maxMs`).
 */
export const LIMIT_MS: Record<Step['kind'], number> = {
  tool: 10 * MINUTE,
  answer: 3 * MINUTE,
  web: 6 * MINUTE,
  remember: MINUTE,
  file: 6 * MINUTE,
  do: 5 * MINUTE,
};

/** How long a step of a list waits for the person: a button on the island, a choice in a tool's window, a click. */
export const PERSON_MS = 5 * MINUTE;
/** The planner reads the message within this, or the request goes on as one thing. */
export const PLAN_MS = 60_000;
/** A model's own limits, each under its step's: the answer, the search's write-up, the slides, the one best pick, a decision or a look at the screen. */
export const ANSWER_MS = 170_000;
export const WRITE_UP_MS = 4 * MINUTE;
export const SLIDES_MS = 5 * MINUTE;
export const BEST_PICK_MS = 45_000;
export const DECISION_MS = 150_000;
/** A step that was told to stop has this long to let go before the request is ended for it. */
export const GRACE_MS = 20_000;
/** A second try of an answer is begun only with this much of the step's time left. */
export const RETRY_NEEDS_MS = 30_000;
/** What a model call leaves of its step's time for the rest of the step. */
const MARGIN_MS = 5_000;

/** How long a step's short result stays before the next step starts. */
export const STEP_STAYS_MS = 1600;
/** A step's result being said aloud is waited for this long at most before the next step starts. */
export const SPEECH_WAITS_MS = 45_000;

/**
 * The time a model call may take: its own limit, and never past what is left
 * of its step. `stepAt` and `limitMs` are the step's clock; with no step, the
 * call's own limit.
 */
export function callLimit(own: number, step: { stepAt: number; limitMs: number } | null, now: number): number {
  if (!step) return own;
  const left = step.stepAt + step.limitMs - now - MARGIN_MS;
  return Math.max(1000, Math.min(own, left));
}

/** What is left of a step's time. */
export function timeLeft(step: { stepAt: number; limitMs: number } | null, now: number): number {
  return step ? step.stepAt + step.limitMs - now : Number.POSITIVE_INFINITY;
}

/**
 * The files a quick tool works on: the newest ones this request made, when
 * they are the kind the tool takes ("compress it, then number the pages"
 * numbers the compressed file); undefined for the files the person selected.
 */
export function filesForTool(files: readonly (readonly MadeFile[] | undefined)[], at: number, takes: 'pdf' | 'other'): string[] | undefined {
  for (let i = at - 1; i >= 0; i--) {
    const made = files[i] ?? [];
    if (made.length === 0) continue;
    const fit = made.filter((file) => (takes === 'pdf') === /\.pdf$/i.test(file.name)).map((file) => file.path);
    return fit.length ? fit : undefined;
  }
  return undefined;
}

/**
 * What a file is made from. An Excel sheet is the newest result that holds a
 * table; any other file is what the search found together with the answer
 * written after it, or the newest result alone. Null when no step left
 * anything to read.
 */
export function materialFor(file: Step['file'], results: readonly StepResult[]): StepResult | null {
  const last = results[results.length - 1];
  if (!last) return null;
  if (file === 'excel') return [...results].reverse().find((one) => markdownTable(one.text) !== null) ?? last;
  const web = [...results].reverse().find((one) => one.web);
  if (web && !last.web && web.at < last.at) return { ...last, words: web.words, text: `${web.text}\n\n${last.text}` };
  return last;
}

/** Whether a second try is worth it for an answer with this fault, and how it is asked. */
export function secondTry(fault: AnswerFault | null, timedOut: boolean): 'plain' | 'shorter' | 'language' | 'off' | null {
  if (timedOut) return null;
  if (fault === 'empty') return 'plain';
  if (fault === 'cut') return 'shorter';
  if (fault === 'language') return 'language';
  if (fault === 'example') return 'off';
  return null;
}

/**
 * The list as History keeps it (`journal.ts`): each step by its name and the
 * person's words for it, how it ended, and the proof or the reason. A step
 * that never began is kept as stopped.
 */
export function turnSteps(
  steps: readonly Step[],
  ends: readonly (StepEnd | undefined)[],
  notes: readonly (string | undefined)[],
  name: (step: Step) => string,
): TurnStep[] {
  return steps.map((step, i) => {
    const words = step.words.replace(/\s+/g, ' ').trim();
    const label = step.kind === 'answer' || step.kind === 'file' || !words ? name(step) : `${name(step)}: ${words}`;
    return { label: label.slice(0, 200), end: ends[i] ?? 'stopped', note: (notes[i] ?? '').slice(0, 400) };
  });
}
