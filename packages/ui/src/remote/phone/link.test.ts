import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PcControl } from '../protocol';
import { RemoteLink } from './link';
import { keyFromText, open, seal, sessionKey } from './seal';
import wire from './typing.wire.json';

const CODE = keyFromText('_'.repeat(43))!;

/** The PC's end of the socket: what the phone sent, opened and still numbered. */
class Pc {
  static readonly OPEN = 1;
  static last: Pc;
  readyState = 1;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  readonly heard: Record<string, unknown>[] = [];
  private readonly session = sessionKey(CODE, 'c1');
  private seq = 0;
  constructor() {
    Pc.last = this;
  }
  /** What was inside the phone's hello. */
  hello: Record<string, unknown> | undefined;
  send(data: string | Uint8Array) {
    if (typeof data === 'string') {
      const { box } = JSON.parse(data) as { box: string };
      this.hello = JSON.parse(new TextDecoder().decode(open(CODE, Uint8Array.from(atob(box), (c) => c.charCodeAt(0)))!)) as Record<string, unknown>;
    } else this.heard.push(JSON.parse(new TextDecoder().decode(open(this.session, data)!)) as Record<string, unknown>);
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
  challenge() {
    this.onmessage?.({ data: JSON.stringify({ t: 'challenge', c: 'c1' }) });
  }
  say(message: object) {
    this.seq += 1;
    const sealed = seal(this.session, new TextEncoder().encode(JSON.stringify({ ...message, s: this.seq, d: 'c' })));
    this.onmessage?.({ data: sealed.buffer });
  }
}

beforeEach(() => {
  const target = { addEventListener: () => undefined, setTimeout, clearTimeout, setInterval, clearInterval };
  vi.stubGlobal('window', target);
  vi.stubGlobal('document', { ...target, visibilityState: 'visible' });
  vi.stubGlobal('location', { host: '192.168.1.4:47800' });
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  vi.stubGlobal('WebSocket', Pc);
});
afterEach(() => vi.unstubAllGlobals());

it('numbers every message without writing over anything in it', () => {
  const link = new RemoteLink(CODE, () => undefined, () => undefined);
  link.start();
  Pc.last.challenge();
  Pc.last.say({ t: 'ready', pc: 'PC', pcControl: true });
  for (const message of wire.sent) expect(link.send(message as PcControl)).toBe(true);
  // Every letter typed on the phone was once lost here, under the number.
  expect(Pc.last.heard).toEqual(wire.sent.map((message, i) => ({ ...message, s: i + 1, d: 'p' })));
  link.stop();
});

it('comes back to the same question when the link is cut before "Allow"', () => {
  vi.useFakeTimers();
  vi.stubGlobal('window', { addEventListener: () => undefined, setTimeout, clearTimeout, setInterval, clearInterval });
  try {
    const states: string[] = [];
    const link = new RemoteLink(CODE, (state) => states.push(state), () => undefined);
    link.start();
    const first = Pc.last;
    first.challenge();
    first.onmessage?.({ data: JSON.stringify({ t: 'waiting' }) });
    first.close();
    vi.advanceTimersByTime(2000);
    expect(Pc.last).not.toBe(first);
    Pc.last.challenge();
    expect(first.hello?.id).toMatch(/^[0-9a-f]{24}$/);
    expect(Pc.last.hello?.id).toBe(first.hello?.id);
    expect(states).toEqual(['connecting', 'waiting', 'connecting', 'connecting']);
    link.stop();
  } finally {
    vi.useRealTimers();
  }
});

it('says when a message did not go', () => {
  const link = new RemoteLink(CODE, () => undefined, () => undefined);
  expect(link.send({ t: 'beat' })).toBe(false);
});
