// A stand-in for the PC's side of the phone remote, for the phone page alone (remote.html).
// It speaks the real protocol (challenge, hello, sealed and numbered messages).
import { open, seal, sessionKey, keyFromText, bytesToBase64 } from '../../../packages/ui/src/remote/phone/seal.ts';
export class FakePc {
  constructor() { this.heard = []; this.connections = 0; this.hellos = []; this.answer = () => undefined; this.policy = () => 'allow'; this.code = new Uint8Array(32).fill(7); this.key = new Uint8Array(32).fill(9); this.codeUsed = false; }
  codeUrl() { return bytesToBase64(this.code).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
  async attach(page) {
    await page.routeWebSocket(/.*/, (ws) => {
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
        this.heard.push(m);
        for (const r of [this.answer(m)].flat()) if (r) this.say(r, line);
      });
      setTimeout(() => ws.send(JSON.stringify({ t: 'challenge', c: challenge, v: 1 })), 5);
    });
  }
  async hello(line, hello, challenge) {
    if (hello.device) {
      if (hello.device !== 'dev1') return line.ws.send(JSON.stringify({ t: 'refused' }));
      line.session = sessionKey(this.key, challenge);
      return this.ready(line);
    }
    if (this.codeUsed) return line.ws.send(JSON.stringify({ t: 'refused' }));
    this.codeUsed = true;
    line.ws.send(JSON.stringify({ t: 'waiting' }));
    const verdict = await this.policy();
    if (!line.open) return undefined;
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
export const docState = (over = {}) => ({ t: 'state', doc: { name: 'Talk.pdf', pages: 3, shapes: [0.75, 0.75, 0.75] }, page: 1, presenting: false, black: false, notes: [], rtl: false, ...over });
export { keyFromText };
