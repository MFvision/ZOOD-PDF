import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { keyFromText, open, seal, sessionKey } from './seal';
import { PhoneSession } from './session';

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
  vi.stubGlobal('location', { host: '192.168.1.4:47800', hash: `#k=${'_'.repeat(43)}`, pathname: '/', search: '' });
  vi.stubGlobal('history', { replaceState: () => undefined });
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  vi.stubGlobal('WebSocket', Pc);
});
afterEach(() => vi.unstubAllGlobals());

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const asked = () => Pc.last.heard.filter((message) => message.t === 'picture').map((message) => message.of);
const state = (id: string, version: number) => ({
  t: 'state',
  doc: { id, version, name: 'Invoice.pdf', pages: 1, shapes: [0.75] },
  page: 1,
  presenting: false,
  black: false,
  rtl: false,
  notes: [],
});

it('never shows a page of another file, or an old page of this one, as the page', async () => {
  const session = new PhoneSession();
  session.link.start();
  Pc.last.challenge();
  Pc.last.say({ t: 'ready', pc: 'PC', pcControl: false });
  Pc.last.say(state('a', 1));
  expect(session.picture(1, 900)).toBeUndefined();
  await settle();
  Pc.last.say({ t: 'picture', page: 1, width: 900, url: 'a1', of: 'a:1' });
  expect(session.picture(1, 900)).toBe('a1');

  // Signed on the PC: the old picture stands in until the new one comes.
  Pc.last.say(state('a', 2));
  expect(session.picture(1, 900)).toBe('a1');
  await settle();
  Pc.last.say({ t: 'picture', page: 1, width: 900, url: 'a2', of: 'a:2' });
  expect(session.picture(1, 900)).toBe('a2');

  // Another file of the same name and length: nothing of the first is shown, nor taken late.
  Pc.last.say(state('b', 1));
  expect(session.picture(1, 900)).toBeUndefined();
  await settle();
  Pc.last.say({ t: 'picture', page: 1, width: 900, url: 'a2 again', of: 'a:2' });
  expect(session.picture(1, 900)).toBeUndefined();
  Pc.last.say({ t: 'picture', page: 1, width: 900, url: 'b1', of: 'b:1' });
  expect(session.picture(1, 900)).toBe('b1');
  expect(asked()).toEqual(['a:1', 'a:2', 'b:1']);
  session.link.stop();
});
