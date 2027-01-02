import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { Script } from 'node:vm';
import { PdfTaskHelper, type PdfTask } from '@embedpdf/models';
import { describe, expect, it, vi } from 'vitest';
import { isQueue, patchQueue } from '../../vite/embedPatches';

/**
 * The queue in front of the engine's worker, as it is built into the app: the class is cut out
 * of the patched chunk and run. What waits there, and in which order, decides how long a search
 * takes in a long file and whether an edit reaches the file before the save that follows it.
 */

const viewer = createRequire(import.meta.url).resolve('@embedpdf/react-pdf-viewer');
const dist = dirname(createRequire(viewer).resolve('@embedpdf/snippet'));
const chunk = readdirSync(dist).map((name) => join(dist, name)).find(isQueue)!;
const source = readFileSync(chunk, 'utf8');

interface Queue {
  enqueue(call: { execute: () => PdfTask<string> }, options: { priority: number }): PdfTask<string>;
}

const LOW = 0;
const MEDIUM = 1;
const HIGH = 2;

class Quiet {
  debug() {}
  error() {}
}
const Task = PdfTaskHelper.create<string>().constructor;

function queueOf(code: string): { ask: (name: string, priority: number) => void; ran: string[]; done: () => Promise<void> } {
  const start = code.indexOf('var u=(e=>');
  const end = code.indexOf('const c="PdfEngine"');
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  const made = new Script(`(function (e, t, o, a) { ${code.slice(start, end)};return s })`).runInThisContext() as (...parts: unknown[]) => unknown;
  const Made = made(Quiet, Task, '', '') as new () => Queue;
  const queue = new Made();
  const ran: string[] = [];
  const all: Promise<unknown>[] = [];
  return {
    ran,
    ask: (name, priority) => {
      const execute = () => {
        const task = PdfTaskHelper.create<string>();
        setTimeout(() => {
          ran.push(name);
          task.resolve(name);
        });
        return task;
      };
      all.push(queue.enqueue({ execute }, { priority }).toPromise());
    },
    done: async () => void (await Promise.all(all)),
  };
}

const soon = () => new Promise((resolve) => setTimeout(resolve));

describe("the queue in front of EmbedPDF's engine", () => {
  it('answers the page on screen, then the search, then the pages gone by', async () => {
    const { ask, ran, done } = queueOf(patchQueue(source));
    ask('first', HIGH);
    for (const page of [1, 2, 3]) {
      await Promise.resolve();
      await Promise.resolve();
      ask(`gone by ${page}`, LOW);
    }
    await Promise.resolve();
    await Promise.resolve();
    for (const part of [1, 2, 3]) ask(`search ${part}`, LOW);
    await soon();
    ask('on screen', LOW);
    ask('edit', MEDIUM);
    await done();
    expect(ran.indexOf('edit')).toBeLessThan(ran.indexOf('on screen'));
    expect(ran.indexOf('on screen')).toBeLessThan(ran.indexOf('search 3'));
    expect(ran.filter((name) => name.startsWith('search'))).toEqual(['search 1', 'search 2', 'search 3']);
    expect(ran.slice(-3)).toEqual(['gone by 3', 'gone by 2', 'gone by 1']);
  });

  it('runs an edit before the save that was asked for after it, whatever their ids are', async () => {
    const ids = ['11111111-0000-4000-8000-000000000000', '22222222-0000-4000-8000-000000000000', 'aaaaaaaa-0000-4000-8000-000000000000'];
    const random = vi.spyOn(crypto, 'randomUUID').mockImplementation(() => ids.shift() as ReturnType<Crypto['randomUUID']>);
    try {
      const { ask, ran, done } = queueOf(patchQueue(source));
      ask('busy', MEDIUM);
      ask('edit', MEDIUM);
      ask('save', MEDIUM);
      await done();
      expect(ran).toEqual(['busy', 'edit', 'save']);
    } finally {
      random.mockRestore();
    }
  });

  it('keeps the calls a page makes of itself behind the calls that change the file', () => {
    const patched = patchQueue(source);
    expect(patched).toContain('operation:"getPageGeometry"}},{priority:u.LOW}');
    expect(patched).toContain('operation:"saveAsCopy"}},{priority:u.MEDIUM}');
  });
});
