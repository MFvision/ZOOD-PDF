import { describe, expect, it } from 'vitest';
import type { Step } from './agent';
import {
  ANSWER_MS,
  BEST_PICK_MS,
  LIMIT_MS,
  PLAN_MS,
  SLIDES_MS,
  WRITE_UP_MS,
  callLimit,
  filesForTool,
  materialFor,
  secondTry,
  timeLeft,
  turnSteps,
} from './run';
import type { StepResult } from './run';

const table = ['| Mouse | Price | Link |', '| --- | --- | --- |', '| Razer Basilisk V3 | 249 SAR | https://reviews.example.org/best-mice |'].join('\n');

describe('every step has a limit', () => {
  it('gives each model call less than its step, so the engine stops it before the island has to', () => {
    expect(ANSWER_MS).toBeLessThan(LIMIT_MS.answer);
    expect(WRITE_UP_MS + BEST_PICK_MS).toBeLessThan(LIMIT_MS.web);
    expect(SLIDES_MS).toBeLessThan(LIMIT_MS.file);
    expect(PLAN_MS).toBeLessThan(LIMIT_MS.do);
  });

  it('never gives a call more than what is left of its step', () => {
    const step = { stepAt: 1_000_000, limitMs: LIMIT_MS.answer };
    expect(callLimit(ANSWER_MS, step, 1_000_000)).toBe(ANSWER_MS);
    // Two minutes in: one minute is left, less a margin for showing the answer.
    expect(callLimit(ANSWER_MS, step, 1_120_000)).toBe(55_000);
    // Out of time: the call is still asked for a second, and ends at once.
    expect(callLimit(ANSWER_MS, step, 1_200_000)).toBe(1000);
    expect(callLimit(ANSWER_MS, null, 5)).toBe(ANSWER_MS);
    expect(timeLeft(step, 1_120_000)).toBe(60_000);
    expect(timeLeft(null, 5)).toBe(Number.POSITIVE_INFINITY);
  });

  it('tries an answer again once, unless its time ran out', () => {
    expect(secondTry('empty', false)).toBe('plain');
    expect(secondTry('cut', false)).toBe('shorter');
    expect(secondTry('language', false)).toBe('language');
    expect(secondTry('time', true)).toBeNull();
    expect(secondTry('cut', true)).toBeNull();
    expect(secondTry(null, false)).toBeNull();
  });
});

describe('a later step takes up what the steps before left', () => {
  const pdf = { path: '/docs/Report (smaller).pdf', name: 'Report (smaller).pdf' };
  const word = { path: '/docs/Report.docx', name: 'Report.docx' };

  it('gives a quick tool the newest files made, when they are the kind it takes', () => {
    expect(filesForTool([[pdf]], 1, 'pdf')).toEqual([pdf.path]);
    // A tool that takes PDFs is not handed a Word file: it works on the files selected.
    expect(filesForTool([[word]], 1, 'pdf')).toBeUndefined();
    expect(filesForTool([[word]], 1, 'other')).toEqual([word.path]);
    // The newest set that made anything decides, whatever came before it.
    expect(filesForTool([[pdf], [], [word]], 3, 'pdf')).toBeUndefined();
    expect(filesForTool([[pdf], undefined, []], 3, 'pdf')).toEqual([pdf.path]);
    // The first step has only the selection.
    expect(filesForTool([[pdf]], 0, 'pdf')).toBeUndefined();
  });

  it('makes a sheet from the newest result with a table, and other files from the search and the answer after it', () => {
    const search: StepResult = { at: 0, words: 'find three mice', text: table, web: true };
    const answer: StepResult = { at: 1, words: 'which is best for small hands', text: 'The Razer, because it is the lightest.', web: false };
    expect(materialFor('excel', [search, answer])).toBe(search);
    expect(materialFor('pdf', [search, answer])).toEqual({ at: 1, words: 'find three mice', text: `${table}\n\n${answer.text}`, web: false });
    expect(materialFor('word', [search])).toBe(search);
    expect(materialFor('powerpoint', [answer])).toBe(answer);
    // No table anywhere: the sheet is the newest result's lines.
    expect(materialFor('excel', [answer])).toBe(answer);
    expect(materialFor('pdf', [])).toBeNull();
  });
});

describe('the list as History keeps it', () => {
  it('names each step, keeps how it ended and why, and marks one that never began as stopped', () => {
    const steps: Step[] = [
      { kind: 'tool', tool: 'compress', words: 'compress  this' },
      { kind: 'answer', words: 'what is the capital of Japan' },
      { kind: 'web', words: 'find three mice' },
    ];
    const name = (step: Step) => (step.kind === 'tool' ? 'Compress' : step.kind === 'answer' ? 'Answer' : 'Search the web');
    expect(turnSteps(steps, ['done', 'failed'], ['Files made: 1.', 'The answer was cut before its end.'], name)).toEqual([
      { label: 'Compress: compress this', end: 'done', note: 'Files made: 1.' },
      { label: 'Answer', end: 'failed', note: 'The answer was cut before its end.' },
      { label: 'Search the web: find three mice', end: 'stopped', note: '' },
    ]);
  });
});
