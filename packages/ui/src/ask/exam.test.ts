import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SMALL_CONTEXT } from '../ai/device/context';
import { PLANNER_PROMPT, planGrammar, plannerTurn } from './agent';
import { mark, stepLine } from './exam';
import type { Marked } from './exam';
import { EXAM } from './exam.cases';

/**
 * Ask ZOOD's exam (`exam.cases.ts`): every request must become the steps it
 * asks for.
 *
 * Two ways it runs:
 *
 * - Always, with no model: the replies the real models gave, kept in
 *   `exam.recorded.json`, go through the island's own code again, and every
 *   one of them must come out right. A change to the rules that loses a
 *   request fails here, in every check.
 * - By hand, with the real model, before a release or when the planner's
 *   instructions, grammar or model change: the engine is the desktop host's
 *   own (`examples/ai_stdio.rs`), and what the model says now is marked
 *   and, with WARRAQ_EXAM_RECORD=1, kept as the new recording. The score
 *   of that run is the one reported; a score on requests the rules were
 *   shaped on says little, so new requests are added and run once before
 *   anything is put right for them (`docs/local-ai.md`).
 *
 *   cargo build --release --example ai_stdio      (in apps/desktop/src-tauri)
 *   WARRAQ_AI_STDIO=…/release/examples/ai_stdio WARRAQ_MODEL=…/Qwen3.5-4B-Q4_K_M.gguf WARRAQ_MODEL_ID=qwen3.5-4b \
 *     [WARRAQ_EXAM_RECORD=1] [WARRAQ_EXAM_ONLY=en-four,ar-four] pnpm --filter @warraq/ui exec vitest run src/ask/exam.test.ts
 */
const STDIO = process.env.WARRAQ_AI_STDIO;
const MODEL = process.env.WARRAQ_MODEL;
const MODEL_ID = process.env.WARRAQ_MODEL_ID ?? 'qwen3.5-4b';
const RECORD = process.env.WARRAQ_EXAM_RECORD === '1';
const ONLY = (process.env.WARRAQ_EXAM_ONLY ?? '').split(',').filter(Boolean);
const RECORDED = fileURLToPath(new URL('./exam.recorded.json', import.meta.url));
const root = fileURLToPath(new URL('../../../../', import.meta.url));

/** The model each recording is of, and the share of the exam it must pass when it is run live. */
const MODELS: Readonly<Record<string, number>> = {
  // The assistant on a computer with 12 GB or more.
  'qwen3.5-4b': 0.9,
  // The lighter one, for 8 GB.
  'qwen3.5-2b': 0.75,
};

type Recorded = Record<string, Record<string, string>>;

function recorded(): Recorded {
  return existsSync(RECORDED) ? (JSON.parse(readFileSync(RECORDED, 'utf8')) as Recorded) : {};
}

function report(model: string, marks: readonly Marked[]): string {
  const passed = marks.filter((one) => one.ok).length;
  const lines = marks.map((one) => `${one.ok ? 'OK  ' : 'MISS'} ${one.id} | ${(one.steps ?? []).map(stepLine).join(' ; ')}${one.ok ? '' : ` <- ${one.why}`}`);
  return [...lines, `${model}: ${passed} of ${marks.length}`].join('\n');
}

describe("Ask ZOOD's exam, on what the real models said", () => {
  const kept = recorded();
  for (const model of Object.keys(MODELS)) {
    const replies = kept[model];
    it.skipIf(!replies)(`${model} turns each request into its steps`, () => {
      // Every request of the exam has a recording: a new one is recorded with the real model before it counts.
      expect(EXAM.filter((exam) => replies![exam.id] === undefined).map((exam) => exam.id)).toEqual([]);
      const marks = EXAM.map((exam) => mark(exam, replies![exam.id]!));
      // What the model said then is fixed, so the rules must still turn every one of them into the right steps,
      // with no word a person said dropped on the way (`mark`).
      expect(marks.filter((one) => !one.ok).map((one) => `${one.id}: ${one.why}`)).toEqual([]);
    });
  }
});

type Line = { ready?: boolean; token?: string; done?: { text: string; ms: number; tokens: number }; error?: string };

describe.skipIf(!STDIO || !MODEL)("Ask ZOOD's exam, with the real model", () => {
  it(
    'turns each request into its steps',
    async () => {
      const child = spawn(STDIO!, [MODEL!], { stdio: ['pipe', 'pipe', 'inherit'] });
      const lines = createInterface({ input: child.stdout });
      const waiting: ((line: Line) => void)[] = [];
      const queue: Line[] = [];
      lines.on('line', (text) => {
        const line = JSON.parse(text) as Line;
        const next = waiting.shift();
        if (next) next(line);
        else queue.push(line);
      });
      const read = () => new Promise<Line>((resolve) => (queue.length > 0 ? resolve(queue.shift()!) : waiting.push(resolve)));
      const plan = async (words: string): Promise<{ text: string; ms: number }> => {
        const started = Date.now();
        child.stdin.write(
          `${JSON.stringify({
            op: 'generate',
            model: MODEL_ID,
            messages: [
              { role: 'system', content: PLANNER_PROMPT },
              { role: 'user', content: plannerTurn(words) },
            ],
            grammar: planGrammar(words),
            maxTokens: 320,
            contextTokens: SMALL_CONTEXT,
            keepInstructions: true,
          })}\n`,
        );
        for (;;) {
          const line = await read();
          if (line.error) throw new Error(line.error);
          if (line.done) return { text: line.done.text, ms: Date.now() - started };
        }
      };
      try {
        await read(); // ready
        mkdirSync(`${root}.tools/logs`, { recursive: true });
        const cases = EXAM.filter((exam) => ONLY.length === 0 || ONLY.includes(exam.id));
        const marks: Marked[] = [];
        const times: number[] = [];
        const replies: Record<string, string> = {};
        for (const exam of cases) {
          const { text, ms } = await plan(exam.words);
          replies[exam.id] = text;
          times.push(ms);
          const marked = mark(exam, text);
          marks.push(marked);
          // Each request as it is marked, in a file: the run can be watched while it goes.
          appendFileSync(
            `${root}.tools/logs/ask-exam.live.log`,
            `${MODEL_ID} ${marked.ok ? 'OK  ' : 'MISS'} ${exam.id} ${ms} ms | ${(marked.steps ?? []).map(stepLine).join(' ; ')}${marked.ok ? '' : ` <- ${marked.why} | model: ${text}`}\n`,
          );
        }
        const sorted = [...times].sort((a, b) => a - b);
        const summary = `${MODEL_ID}: ${marks.filter((one) => one.ok).length} of ${marks.length}, median ${sorted[Math.floor(sorted.length / 2)]} ms, slowest ${sorted.at(-1)} ms`;
        appendFileSync(`${root}.tools/logs/ask-exam.log`, `${new Date().toISOString()} ${report(MODEL_ID, marks)}\n${summary}\n`);
        if (RECORD) {
          const kept = recorded();
          kept[MODEL_ID] = { ...(kept[MODEL_ID] ?? {}), ...replies };
          writeFileSync(RECORDED, `${JSON.stringify(kept, null, 1)}\n`);
        }
        if (ONLY.length === 0) expect(marks.filter((one) => one.ok).length / marks.length).toBeGreaterThanOrEqual(MODELS[MODEL_ID] ?? 0.75);
      } finally {
        child.kill();
      }
    },
    60 * 60_000,
  );
});
