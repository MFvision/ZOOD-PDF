// A stand-in for the PC's side of the phone remote, for the phone page alone (remote.html).
// It speaks the real protocol (challenge, hello, sealed and numbered messages).
import { open, seal, sessionKey, keyFromText, bytesToBase64 } from '../../../packages/ui/src/remote/phone/seal.ts';
export class FakePc {
  constructor() { this.heard = []; this.connections = 0; this.hellos = []; this.answer = () => undefined; this.policy = () => 'allow'; this.code = new Uint8Array(32).fill(7); this.key = new Uint8Array(32).fill(9); this.codeUsed = false; this.runs = new Map(); this.done = []; this.deaf = false; this.mute = false; }
  codeUrl() { return bytesToBase64(this.code).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
  async attach(page) {
    await page.routeWebSocket(/.*/, (ws) => {
      if (this.gone) { ws.close(); return; } // the PC is out of reach
      this.connections += 1;
      const n = this.connections;
      const challenge = `c${n}-${Math.random().toString(36).slice(2)}`;
      const line = { ws, out: 0, session: null, open: true, n };
      this.line = line;
      ws.onClose(() => { line.open = false; });
      ws.onMessage((data) => {
        if (typeof data === 'string') {
          const hello = JSON.parse(data);
          this.hellos.push(hello);
          void this.hello(line, hello, challenge);
          return;
        }
        const plain = open(line.session, new Uint8Array(data));
        const m = JSON.parse(new TextDecoder().decode(plain));
        if (this.deaf) return; // lost on the way
        this.heard.push(m);
        if (m.t === 'pc') this.type(m, line);
        if (m.t === 'beat') this.say({ t: 'beat' }, line);
        for (const r of [this.answer(m)].flat()) if (r) this.say(r, line);
      });
      setTimeout(() => ws.send(JSON.stringify({ t: 'challenge', c: challenge, v: 1 })), 5);
    });
  }
  /** Typing as the fixed PC does it (remote/server.rs `Typed`): once each, in order, answered. `mute`: done, and the answer lost. */
  type(m, line) {
    if (this.controlOff) return;
    if (typeof m.from !== 'string' || typeof m.n !== 'number') { this.done.push(m); return; }
    const last = this.runs.get(m.from);
    if (last !== undefined && m.n > last + 1) return;
    if (last === undefined || m.n === last + 1) { this.runs.set(m.from, m.n); this.done.push(m); }
    if (!this.mute) this.say({ t: 'typed', from: m.from, n: m.n }, line);
  }
  async hello(line, hello, challenge) {
    if (hello.device) {
      if (hello.device !== 'dev1') return line.ws.send(JSON.stringify({ t: 'refused' }));
      line.session = sessionKey(this.key, challenge);
      return this.ready(line);
    }
    // The scan's own name is inside the sealed hello: the same scan comes back to the same question (server.rs `wait_for_allow`).
    const inside = JSON.parse(new TextDecoder().decode(open(this.code, new Uint8Array(Buffer.from(hello.box, 'base64')))));
    if (this.codeUsed && !(inside.id && inside.id === this.asking?.id)) return line.ws.send(JSON.stringify({ t: 'refused' }));
    if (!this.codeUsed) { this.codeUsed = true; this.asking = { id: inside.id, verdict: Promise.resolve(this.policy()) }; }
    line.ws.send(JSON.stringify({ t: 'waiting' }));
    const verdict = await this.asking.verdict;
    if (!line.open || this.line !== line) return undefined;
    if (verdict !== 'allow') return line.ws.send(JSON.stringify({ t: 'refused', why: 'denied' }));
    line.session = sessionKey(this.code, challenge);
    this.say({ t: 'welcome', device: 'dev1', key: bytesToBase64(this.key) }, line);
    return this.ready(line);
  }
  ready(line) {
    this.say({ t: 'ready', pc: 'OFFICE-PC', pcControl: true, os: 'windows' }, line);
    if (this.state) this.say(this.state, line);
  }
  say(m, line = this.line) {
    line.out += 1;
    line.ws.send(Buffer.from(seal(line.session, new TextEncoder().encode(JSON.stringify({ ...m, s: line.out, d: 'c' })))));
  }
}
export const docState = (over = {}) => ({ t: 'state', doc: { id: 'a:1', version: 1, name: 'Talk.pdf', pages: 3, shapes: [0.75, 0.75, 0.75] }, page: 1, presenting: false, black: false, notes: [], rtl: false, ...over });
export { keyFromText };
