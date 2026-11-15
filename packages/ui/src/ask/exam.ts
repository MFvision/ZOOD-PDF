import { normalize } from '../ai/chat/commands';
import { arrange, readPlan, settle } from './agent';
import type { Step } from './agent';
import type { ExamCase, Want } from './exam.cases';

/**
 * How Ask ZOOD's exam is marked (`exam.cases.ts`, `exam.test.ts`): the
 * planner's reply for a request goes through the island's own code, and
 * what comes out is compared with what the request must become.
 */

/** The steps the island runs for a planner's reply: read, put right, checked against the words, and ordered. */
export function stepsFor(reply: string, words: string, files: number): Step[] | null {
  const read = readPlan(reply, words);
  return read ? arrange(settle(read), files) : null;
}

/** A step in a line, for a report: `tool:compress "compress this"`. */
export function stepLine(step: Step): string {
  const what = step.kind === 'tool' ? `tool:${step.tool}` : step.kind === 'file' ? `file:${step.file}` : step.kind;
  return `${what} "${step.words.replace(/\n/g, ' | ')}"`;
}

const holds = (words: string, part: string) => normalize(words).includes(normalize(part));

/** Why a step is not the one wanted, or null when it is. */
function wrong(step: Step, want: Want): string | null {
  const kinds = typeof want.kind === 'string' ? [want.kind] : want.kind;
  if (!kinds.includes(step.kind)) return `${stepLine(step)} should be ${kinds.join(' or ')}`;
  if (want.tool && step.tool !== want.tool) return `${stepLine(step)} should be tool:${want.tool}`;
  if (want.file && step.file !== want.file) return `${stepLine(step)} should be file:${want.file}`;
  const missing = (want.has ?? []).find((part) => !holds(step.words, part));
  if (missing) return `${stepLine(step)} should hold "${missing}"`;
  const extra = (want.no ?? []).find((part) => holds(step.words, part));
  if (extra) return `${stepLine(step)} should not hold "${extra}"`;
  return null;
}

/** Why the steps are not this list, or null when they are. */
function differs(steps: readonly Step[], want: readonly Want[]): string | null {
  if (steps.length !== want.length) return `${steps.length} steps, ${want.length} wanted`;
  for (let i = 0; i < want.length; i++) {
    const why = wrong(steps[i]!, want[i]!);
    if (why) return why;
  }
  return null;
}

// Words that only join two parts: they need not be in any step.
const JOINS = new Set(['and', 'then', 'also', 'plus', 'ثم', 'بعدين', 'وبعدين', 'بعدها', 'وبعدها', 'كمان', 'وكمان']);

/** The words of the request that are in no step: nothing a person said may be dropped. */
export function droppedWords(words: string, steps: readonly Step[]): string[] {
  const kept = new Set(steps.flatMap((one) => normalize(one.words).split(' ')));
  return normalize(words)
    .split(' ')
    .filter((word) => word && !JOINS.has(word) && !kept.has(word) && !(word.startsWith('و') && kept.has(word.slice(1))));
}

export interface Marked {
  id: string;
  ok: boolean;
  steps: Step[] | null;
  /** Why it is wrong, when it is. */
  why: string;
}

/** A planner's reply for one request of the exam, marked. */
export function mark(exam: ExamCase, reply: string): Marked {
  const steps = stepsFor(reply, exam.words, exam.files ?? 0);
  if (!steps) return { id: exam.id, ok: false, steps, why: 'not a plan' };
  const dropped = droppedWords(exam.words, steps);
  if (dropped.length > 0) return { id: exam.id, ok: false, steps, why: `dropped: ${dropped.join(' ')}` };
  const reasons = exam.want.map((want) => differs(steps, want));
  if (reasons.some((why) => why === null)) return { id: exam.id, ok: true, steps, why: '' };
  return { id: exam.id, ok: false, steps, why: reasons[0] ?? '' };
}
