/* global document, window, PointerEvent */
// Break-test of the phone page. ASK_DIST = a `vite build --mode tauri` folder. node e2e/bt-phone.mjs [case…]
import { chromium } from '@playwright/test';
import { serveDist, check } from './askHost.mjs';
import { FakePc, docState } from './bt-fakePc.mjs';
const only = process.argv.slice(2);
const { base, close } = await serveDist();
const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
const phone = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, locale: 'en-US' };
const results = [];
async function newPhone(pc, setup) {
  const ctx = await browser.newContext(phone);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('  page error:', e.message));
  await pc.attach(page);
  if (setup) await setup(page, ctx);
  await page.goto(`${base}/remote.html#k=${pc.codeUrl()}`);
  return page;
}
async function tc(name, run) {
  if (only.length && !only.some((o) => name.startsWith(o))) return;
  try { await run(); results.push([name, 'ok']); console.log('PASS', name); }
  catch (e) { results.push([name, 'FAIL']); console.log('FAIL', name, '\n    ', String(e.message).split('\n').slice(0, 6).join('\n     ')); }
}
const keys = async (page) => { await page.getByRole('button', { name: 'Control', exact: true }).tap(); await page.getByRole('tab', { name: 'Keyboard' }).tap(); };
/** What the PC's text box would hold after the messages (one Backspace takes one letter as a person sees it, an emoji whole). */
const typed = (pc) => { const seg = new Intl.Segmenter('en', { granularity: 'grapheme' }); let s = ''; for (const m of pc.heard) if (m.t === 'pc') { if (m.k === 'text') s += [...(typeof m.text === 'string' ? m.text : typeof m.s === 'string' ? m.s : '')].filter((c) => c >= ' ').slice(0, 500).join(''); else if (m.k === 'key' && m.key === 'backspace') s = [...seg.segment(s)].slice(0, -1).map((x) => x.segment).join(''); else if (m.k === 'key' && m.key === 'enter') s += '\n'; } return s; };

await tc('K0 plain typing, English and Arabic, and Enter reach the PC', async () => {
  const pc = new FakePc(); pc.state = docState(); const page = await newPhone(pc); await keys(page);
  await page.locator('.phone-type').pressSequentially('Hello مرحبا'); await page.locator('.phone-type').press('Enter');
  await page.waitForTimeout(300); check(typed(pc) === 'Hello مرحبا\n', `PC got ${JSON.stringify(typed(pc))}`);
});
await tc('K1 deleting an emoji on the phone deletes only the emoji on the PC', async () => {
  const pc = new FakePc(); pc.state = docState(); const page = await newPhone(pc); await keys(page);
  const f = page.locator('.phone-type'); await f.focus(); await page.keyboard.insertText('Thanks'); await page.keyboard.insertText('😀');
  await page.keyboard.press('Backspace'); await page.waitForTimeout(300);
  check((await f.inputValue()) === 'Thanks', 'field'); check(typed(pc) === 'Thanks', `phone shows "Thanks", the PC has ${JSON.stringify(typed(pc))}`);
});
await tc('K2 clearing a long line on the phone clears it on the PC', async () => {
  const pc = new FakePc(); pc.state = docState(); const page = await newPhone(pc); await keys(page);
  const f = page.locator('.phone-type'); await f.focus(); await page.keyboard.insertText('x'.repeat(120)); await page.keyboard.press('Control+A'); await page.keyboard.press('Backspace');
  await page.waitForTimeout(300); check((await f.inputValue()) === '', 'field'); check(typed(pc) === '', `phone is empty, the PC still has ${typed(pc).length} letters`);
});
await tc('K3 a long text pasted into the typing box arrives whole', async () => {
  const pc = new FakePc(); pc.state = docState(); const page = await newPhone(pc); await keys(page);
  const f = page.locator('.phone-type'); await f.focus(); await page.keyboard.insertText('word '.repeat(200));
  await page.waitForTimeout(300); check(typed(pc).length === 1000, `1000 letters pasted, the PC types ${typed(pc).length} (remote/input.rs MAX_TEXT)`);
});
await tc('K4 correcting a word after the box emptied itself at 200 letters keeps the PC right', async () => {
  const pc = new FakePc(); pc.state = docState(); const page = await newPhone(pc); await keys(page);
  const f = page.locator('.phone-type'); await f.focus(); await page.keyboard.insertText('a'.repeat(198)); await page.keyboard.insertText('bcd');
  await page.keyboard.press('Backspace'); await page.waitForTimeout(300); check(typed(pc) === 'a'.repeat(198) + 'bc', `PC has …${typed(pc).slice(-6)}`);
});
await tc('K5 one emoji replaced by another of the same family', async () => {
  const pc = new FakePc(); pc.state = docState(); const page = await newPhone(pc); await keys(page);
  const f = page.locator('.phone-type'); await f.focus(); await page.keyboard.insertText('Hi😀');
  await page.keyboard.press('Shift+ArrowLeft'); await page.keyboard.insertText('😁'); await page.waitForTimeout(300);
  const lone = pc.heard.some((m) => m.k === 'text' && /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(m.text ?? ''));
  check(!lone, `half an emoji was sent: ${JSON.stringify(pc.heard.filter((m) => m.k === 'text').map((m) => m.text))}`);
});
await tc('K6 words typed while the link is down are not lost without a word', async () => {
  const pc = new FakePc(); pc.state = docState(); const page = await newPhone(pc); await keys(page);
  const f = page.locator('.phone-type'); await f.focus(); await page.keyboard.insertText('one ');
  await page.waitForTimeout(200); await pc.line.ws.close(); await page.keyboard.insertText('two '); await page.waitForTimeout(1500); await page.keyboard.insertText('three');
  await page.waitForTimeout(400); check(typed(pc) === 'one two three', `typed "one two three", the PC has ${JSON.stringify(typed(pc))}; phone field ${JSON.stringify(await f.inputValue())}`);
});
await tc('P1 the phone\'s Wi-Fi blinks while waiting for Allow: it still ends up paired', async () => {
  const pc = new FakePc(); pc.state = docState(); let allow; pc.policy = () => new Promise((r) => { allow = r; });
  const page = await newPhone(pc); await page.getByText('press Allow').waitFor(); await pc.line.ws.close(); await page.waitForTimeout(1200); allow('allow'); await page.waitForTimeout(800);
  const text = await page.locator('main').innerText(); check(!/already used/.test(text), `the phone says: ${text}`);
});
await tc('P2 the page opens with one connection, not two', async () => {
  const pc = new FakePc(); pc.state = docState(); const page = await newPhone(pc); await page.getByText('Page 1 of 3').waitFor(); check(pc.connections === 1, `${pc.connections} connections`);
});
await tc('P3 focus events right after scanning do not spend the code', async () => {
  const pc = new FakePc(); pc.state = docState(); const page = await newPhone(pc, async (p) => p.addInitScript(() => { const S = WebSocket.prototype.send; WebSocket.prototype.send = function (d) { S.call(this, d); if (typeof d === 'string' && d.includes('hello') && !window.__once) { window.__once = 1; window.dispatchEvent(new Event('focus')); } }; }));
  await page.waitForTimeout(1500); const text = await page.locator('main').innerText(); check(!/already used/.test(text), `the phone says: ${text}`);
});
await tc('V1 another document with the same name and length shows its own pages', async () => {
  const pc = new FakePc(); let doc = 'A'; pc.state = docState({ doc: { name: 'Invoice.pdf', pages: 1, shapes: [0.75] } });
  pc.answer = (m) => m.t === 'picture' ? { t: 'picture', page: m.page, width: m.width, url: `data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='9' height='12' id='${doc}'/>`.replace(/</g, '%3C').replace(/>/g, '%3E') } : undefined;
  const page = await newPhone(pc); const img = page.locator('.phone-stage img'); await img.waitFor(); check((await img.getAttribute('src')).includes("id='A'"), 'A');
  doc = 'B'; pc.say(pc.state); await page.waitForTimeout(800); check((await img.getAttribute('src')).includes("id='B'"), 'the phone still shows the first document\'s page');
});
await tc('C1 the clipboard is not said to be on the computer when the PC does not take it', async () => {
  const pc = new FakePc(); pc.state = docState(); const page = await newPhone(pc); await page.getByRole('button', { name: 'Send', exact: true }).tap(); await page.getByRole('button', { name: 'Paste on the computer' }).tap();
  await page.locator('.phone-clip-field').fill('secret'); await page.getByRole('button', { name: 'Send to the computer' }).tap(); await page.waitForTimeout(600);
  check(!(await page.getByText(/On the computer’s clipboard/).isVisible()), 'the PC never answered (sharing is off there), the phone says "On the computer’s clipboard"');
});
await tc('S1 leaving the Send tab in the middle keeps the file and its result', async () => {
  const pc = new FakePc(); pc.state = docState(); const got = []; pc.answer = (m) => m.t === 'putStart' ? { t: 'putOk', id: m.id } : m.t === 'putPart' ? (got.push(m.n), { t: 'putGot', id: m.id, n: m.n }) : m.t === 'putEnd' ? { t: 'landed', id: m.id, name: 'a.bin', ok: true } : undefined;
  const page = await newPhone(pc); await page.getByRole('button', { name: 'Send', exact: true }).tap();
  await page.locator('.phone-hero input[type=file]').setInputFiles({ name: 'a.bin', mimeType: 'application/zip', buffer: Buffer.alloc(3e6, 1) });
  const st = page.locator('.phone-launch-card'); await st.waitFor(); await page.waitForTimeout(500); const b = await st.boundingBox(); await page.mouse.move(b.x + 40, b.y + 40); await page.mouse.down(); await page.mouse.move(b.x + 40, b.y - 260, { steps: 5 }); await page.mouse.up();
  await page.waitForTimeout(100); await page.getByRole('button', { name: 'Present', exact: true }).tap({ timeout: 5000 }); await page.waitForTimeout(1500); await page.getByRole('button', { name: 'Send', exact: true }).tap();
  const n = await page.locator('.phone-flick').count(); check(n === 1, `parts that went: ${got.length}; the file is ${n ? 'there' : 'gone from the list, nothing says if it arrived'}`);
});
await tc('S2 a file asked for with "Save this PDF" that never comes is said', async () => {
  const pc = new FakePc(); pc.state = docState(); const page = await newPhone(pc); await page.getByRole('button', { name: 'Send', exact: true }).tap(); await page.getByRole('button', { name: /Save this PDF on my phone/ }).tap();
  await page.waitForTimeout(300); await pc.line.ws.close(); await page.waitForTimeout(4000);
  const note = await page.locator('.phone-note-line').innerText().catch(() => ''); check(!/Sending/.test(note), `the link dropped and came back; the phone still says "${note}" for good`);
});
await tc('S3 a link lost in the middle of sending says so soon, not after 30 s', async () => {
  const pc = new FakePc(); pc.state = docState(); let parts = 0; pc.answer = (m) => m.t === 'putStart' ? { t: 'putOk', id: m.id } : m.t === 'putPart' ? (parts += 1, parts === 4 ? (pc.line.ws.close(), undefined) : parts < 4 ? { t: 'putGot', id: m.id, n: m.n } : undefined) : undefined;
  const page = await newPhone(pc); await page.getByRole('button', { name: 'Send', exact: true }).tap();
  await page.locator('.phone-hero input[type=file]').setInputFiles({ name: 'a.bin', mimeType: 'application/zip', buffer: Buffer.alloc(2.6e6, 1) });
  const st = page.locator('.phone-launch-card'); await st.waitFor(); await page.waitForTimeout(500); const b = await st.boundingBox(); await page.mouse.move(b.x + 40, b.y + 40); await page.mouse.down(); await page.mouse.move(b.x + 40, b.y - 260, { steps: 5 }); await page.mouse.up();
  await page.waitForTimeout(8000); const t = await page.locator('.phone-flick').first().innerText(); check(/Not sent/.test(t), `8 s after the link dropped the card says ${JSON.stringify(t)}`);
});
await tc('T1 slow careful finger moves move the pointer', async () => {
  const pc = new FakePc(); pc.state = docState(); const page = await newPhone(pc); await page.getByRole('button', { name: 'Control', exact: true }).tap(); const b = await page.locator('.phone-pad').boundingBox();
  await page.evaluate(({ x, y }) => { const el = document.querySelector('.phone-pad'); el.setPointerCapture = () => {}; const ev = (t, dx) => el.dispatchEvent(new PointerEvent(t, { bubbles: true, pointerId: 5, clientX: x + dx, clientY: y, pointerType: 'touch' })); ev('pointerdown', 0); for (let i = 1; i <= 100; i += 1) ev('pointermove', i * 0.3); ev('pointerup', 30); }, { x: b.x + 60, y: b.y + 60 });
  await page.waitForTimeout(300); const dx = pc.heard.filter((m) => m.k === 'move').reduce((s, m) => s + m.dx, 0); check(dx >= 30, `the finger moved 30 px slowly, the pointer ${dx} px`);
});
await tc('T2 a touch the phone takes away (a system swipe) is not a click', async () => {
  const pc = new FakePc(); pc.state = docState(); const page = await newPhone(pc); await page.getByRole('button', { name: 'Control', exact: true }).tap(); const b = await page.locator('.phone-pad').boundingBox();
  await page.evaluate(({ x, y }) => { const el = document.querySelector('.phone-pad'); el.setPointerCapture = () => {}; const ev = (t) => el.dispatchEvent(new PointerEvent(t, { bubbles: true, pointerId: 5, clientX: x, clientY: y, pointerType: 'touch' })); ev('pointerdown'); ev('pointercancel'); }, { x: b.x + 60, y: b.y + 60 });
  await page.waitForTimeout(300); check(!pc.heard.some((m) => m.k === 'click'), 'the PC was clicked');
});
await tc('T3 leaving the trackpad in the middle of a drag lets the button go', async () => {
  const pc = new FakePc(); pc.state = docState(); const page = await newPhone(pc); await page.getByRole('button', { name: 'Control', exact: true }).tap(); const b = await page.locator('.phone-pad').boundingBox();
  await page.evaluate(({ x, y }) => { const el = document.querySelector('.phone-pad'); el.setPointerCapture = () => {}; el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 5, clientX: x, clientY: y, pointerType: 'touch' })); }, { x: b.x + 60, y: b.y + 60 });
  await page.waitForTimeout(700); check(pc.heard.some((m) => m.k === 'press'), 'no press'); await page.getByRole('tab', { name: 'Keyboard' }).click(); await page.waitForTimeout(400); check(pc.heard.some((m) => m.k === 'release'), 'the mouse button stays held on the PC');
});
await browser.close(); close();
console.log(`\n${results.filter((r) => r[1] === 'ok').length} pass, ${results.filter((r) => r[1] !== 'ok').length} fail`);
