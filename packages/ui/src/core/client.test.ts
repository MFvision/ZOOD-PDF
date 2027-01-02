import { describe, expect, it } from 'vitest';
import { CoreClient } from './client';
import type { CoreRequest, CoreResponse } from './protocol';

const MB = 1024 * 1024;

/** Stands in for the engine's worker: numbers its documents, and holds `held` bytes. */
class FakeWorker {
  onmessage: ((event: { data: CoreResponse }) => void) | null = null;
  onerror = null;
  terminated = false;
  next = 1;
  held = 2 * MB;
  /** Answers wait here when set. */
  hold: (() => void)[] | null = null;

  postMessage(request: CoreRequest): void {
    let result: unknown = null;
    if (request.kind === 'init') this.next = request.firstDocument ?? 1;
    if (request.kind === 'open') {
      this.held = Math.max(this.held, request.bytes.byteLength * 4);
      result = { doc: this.next, pageCount: 1, pageSizes: [[1, 1]], metadata: {} };
      this.next += 1;
    }
    if (request.kind === 'free') result = this.held;
    if (request.kind === 'call') result = { json: '{}', blobs: [] };
    const answer = () => this.onmessage?.({ data: { id: request.id, ok: true, result } });
    if (this.hold) this.hold.push(answer);
    else queueMicrotask(answer);
  }

  terminate(): void {
    this.terminated = true;
  }
}

function stage() {
  const workers: FakeWorker[] = [];
  const client = new CoreClient({
    makeWorker: () => {
      const worker = new FakeWorker();
      workers.push(worker);
      return worker as unknown as Worker;
    },
  });
  return { client, workers };
}

const BIG = () => new ArrayBuffer(40 * MB);
const SMALL = () => new ArrayBuffer(8);

describe('the memory an engine holds after its files are closed', () => {
  it('is given back once the last one is closed, by a new engine', async () => {
    const { client, workers } = stage();
    const big = await client.open(BIG());
    const small = await client.open(SMALL());
    await big.free();
    expect(workers).toHaveLength(1);
    await small.free();
    expect(workers).toHaveLength(2);
    expect(workers[0]!.terminated).toBe(true);
    // Numbered on: `small`'s number never names the file opened next.
    expect((await client.open(SMALL())).id).toBe(3);
  });

  it('is left alone after a small file, while a call is on its way, and while the engine keeps an index', async () => {
    const small = stage();
    await (await small.client.open(SMALL())).free();
    expect(small.workers).toHaveLength(1);

    const busy = stage();
    const big = await busy.client.open(BIG());
    busy.workers[0]!.hold = [];
    const freed = big.free();
    const called = busy.client.callStatic('file.rebase');
    for (const answer of busy.workers[0]!.hold) answer();
    await Promise.all([freed, called]);
    expect(busy.workers).toHaveLength(1);

    const library = stage();
    await library.client.callStatic('library.open');
    await (await library.client.open(BIG())).free();
    expect(library.workers).toHaveLength(1);
  });
});
