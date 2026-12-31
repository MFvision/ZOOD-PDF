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
const seg = new Intl.Segmenter('en', { granularity: 'grapheme' });
/** What the PC's text box would hold (one Backspace takes one letter as a person sees it, an emoji whole). */
const typed = (pc) => { let s = ''; const back = () => { s = [...seg.segment(s)].slice(0, -1).map((x) => x.segment).join(''); };
  for (const m of pc.done) { if (m.k === 'text') s += [...(m.text ?? '')].filter((c) => c >= ' ').slice(0, 500).join(''); else if (m.k === 'erase') for (let i = 0; i < Math.min(500, m.times); i += 1) back(); else if (m.k === 'key' && m.key === 'backspace') back(); else if (m.k === 'key' && m.key === 'enter') s += '\n'; else if (m.k === 'click') s += '|'; else if (m.k === 'shortcut') s += `<${m.key}>`; } return s; };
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
const box = (page) => page.locator('.phone-type');
const start = async (over = {}) => { const pc = new FakePc(); Object.assign(pc, over); pc.state = docState(); const page = await newPhone(pc); await keys(page); await box(page).focus(); return { pc, page, ins: (t) => page.keyboard.insertText(t) }; };
const same = (pc, want) => check(typed(pc) === want, `wanted ${JSON.stringify(want.slice(-80))}, the PC has ${JSON.stringify(typed(pc).slice(-80))}`);
await tc('N1 the PC typed it but its answer was lost with the link: nothing comes twice', async () => {
  const { pc, page, ins } = await start(); await ins('one '); await page.waitForTimeout(150); pc.mute = true; await ins('two '); await page.waitForTimeout(150); await pc.line.ws.close(); pc.mute = false; await ins('three'); await page.keyboard.press('Enter');
  await page.waitForTimeout(3500); same(pc, 'one two three\n');
});
await tc('N2 letters and Enter keep their order over a dropped link', async () => {
  const { pc, page, ins } = await start(); await ins('a'); await page.waitForTimeout(150); await pc.line.ws.close(); await ins('b'); await page.keyboard.press('Enter'); await ins('c'); await page.keyboard.press('Backspace'); await ins('d'); await page.keyboard.press('Enter'); await ins('e');
  await page.waitForTimeout(3000); same(pc, 'ab\nd\ne');
});
await tc('N4 a word the phone keyboard corrects, and one in the middle', async () => {
  const { pc, page, ins } = await start(); await ins('helo world'); await box(page).evaluate((e) => e.setSelectionRange(3, 3)); await ins('l'); await page.waitForTimeout(200); same(pc, 'hello world');
  await box(page).evaluate((e) => e.setSelectionRange(0, 5)); await ins('مرحبًا'); await page.waitForTimeout(200); same(pc, 'مرحبًا world');
});
await tc('N5 Android word-at-a-time typing (composition) in Arabic', async () => {
  const { pc, page } = await start(); const cdp = await page.context().newCDPSession(page);
  for (const t of ['م', 'مر', 'مرح', 'مرحب', 'مرحبا']) await cdp.send('Input.imeSetComposition', { text: t, selectionStart: t.length, selectionEnd: t.length });
  await cdp.send('Input.insertText', { text: 'مرحبا ' }); for (const t of ['ب', 'بك']) await cdp.send('Input.imeSetComposition', { text: t, selectionStart: t.length, selectionEnd: t.length }); await cdp.send('Input.insertText', { text: 'بكم' });
  await page.waitForTimeout(300); same(pc, 'مرحبا بكم'); check((await box(page).inputValue()) === 'مرحبا بكم', 'field');
});
await tc('N6 PC control switched off in the middle: said on the phone, and not typed later', async () => {
  const { pc, page, ins } = await start(); await ins('ok '); await page.waitForTimeout(150); pc.controlOff = true; await ins('secret'); await page.waitForTimeout(100); pc.say({ t: 'pcControl', on: false }); await page.waitForTimeout(300);
  const off = await page.locator('.phone-body').innerText(); pc.controlOff = false; pc.say({ t: 'pcControl', on: true }); await page.waitForTimeout(3000); const now = await page.locator('.phone-body').innerText();
  same(pc, 'ok '); check(/secret/.test(off) || /secret/.test(now), `the phone never says "secret" did not go: ${JSON.stringify(now.slice(0, 200))}`);
});
await tc('N7 500 single letters typed fast all arrive', async () => {
  const { pc, page } = await start(); const text = 'abcdefghij'.repeat(50); await box(page).pressSequentially(text); await page.waitForTimeout(500); same(pc, text);
});
await tc('N8 a long paste, all cleared, then typed again while the link is down', async () => {
  const { pc, page, ins } = await start(); await ins('😀🇸🇦👨‍👩‍👧 x'.repeat(100)); await page.waitForTimeout(400); same(pc, '😀🇸🇦👨‍👩‍👧 x'.repeat(100)); await pc.line.ws.close(); await page.keyboard.press('Control+A'); await page.keyboard.press('Backspace'); await ins('new'); await page.waitForTimeout(3000); same(pc, 'new');
});
await tc('N9 more than 2000 letters: the box empties itself and deleting still goes on', async () => {
  const { pc, page, ins } = await start(); await ins('y'.repeat(2005)); check((await box(page).inputValue()) === '', 'field'); await page.keyboard.press('Backspace'); await page.keyboard.press('Backspace'); await ins('z'); await page.waitForTimeout(400); same(pc, `${'y'.repeat(2003)}z`);
});
await tc('N10 the ⌫, Enter and Esc buttons keep the box and the PC the same', async () => {
  const { pc, page, ins } = await start(); await ins('ab😀'); await page.getByRole('button', { name: '⌫' }).tap(); await page.waitForTimeout(200); same(pc, 'ab'); check((await box(page).inputValue()) === 'ab', 'field'); await page.getByRole('button', { name: '↵' }).tap(); await page.keyboard.insertText('c'); await page.waitForTimeout(200); same(pc, 'ab\nc');
});
await tc('N11 link down over a minute: the phone says what did not go, and it never turns up later', async () => {
  const pc = new FakePc(); pc.state = docState(); const page = await newPhone(pc, (p) => p.clock.install()); await keys(page); await box(page).focus(); await page.keyboard.insertText('ok '); await page.clock.runFor(200);
  pc.gone = true; await pc.line.ws.close(); await page.clock.runFor(200); await page.keyboard.insertText('late words'); await page.clock.runFor(5000); const waits = await page.locator('.phone-body').innerText();
  for (let i = 0; i < 14; i += 1) await page.clock.runFor(5000); const lost = await page.locator('.phone-body').innerText(); pc.gone = false; for (let i = 0; i < 6; i += 1) { await page.clock.runFor(5000); await page.waitForTimeout(60); }
  check(/OFFICE-PC/.test(await page.locator('main').innerText()) && pc.connections > 1, 'never came back'); console.log('   waiting:', JSON.stringify(waits.split('\n').filter((l) => l.length > 30)), '| after 75 s:', JSON.stringify(lost.split('\n').filter((l) => l.length > 20)));
  same(pc, 'ok '); check(/late words/.test(lost), 'the phone does not say the words did not go'); await box(page).focus(); await page.keyboard.insertText('again'); await page.clock.runFor(500); same(pc, 'ok again');
});
await tc('N13 name, click the next box, surname, all while the link is down: the surname does not land in the first box', async () => {
  const { pc, page, ins } = await start(); await pc.line.ws.close(); await ins('name'); await page.getByRole('tab', { name: 'Trackpad' }).tap(); await page.getByRole('button', { name: 'Click', exact: true }).tap(); const said = await page.locator('main').innerText(); await page.getByRole('tab', { name: 'Keyboard' }).tap(); await box(page).focus(); await ins('surname'); await page.waitForTimeout(3000);
  check(typed(pc) !== 'namesurname', `PC box holds "namesurname"; at the click the phone said ${JSON.stringify(said.slice(0, 120))}`);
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
  const pc = new FakePc(); let doc = 'A'; pc.state = docState({ doc: { id: 'a:1', version: 1, name: 'Invoice.pdf', pages: 1, shapes: [0.75] } });
  pc.answer = (m) => m.t === 'picture' ? { t: 'picture', page: m.page, width: m.width, of: m.of, url: `data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='9' height='12' id='${doc}'/>`.replace(/</g, '%3C').replace(/>/g, '%3E') } : undefined;
  const page = await newPhone(pc); const img = page.locator('.phone-stage img'); await img.waitFor(); check((await img.getAttribute('src')).includes("id='A'"), 'A');
  doc = 'B'; pc.say({ ...pc.state, doc: { ...pc.state.doc, id: 'b:1' } }); await page.waitForTimeout(800); check((await img.getAttribute('src')).includes("id='B'"), 'the phone still shows the first document\'s page');
});
await tc('C1 the clipboard is not said to be on the computer when the PC does not take it', async () => {
  const pc = new FakePc(); pc.state = docState(); const page = await newPhone(pc); await page.getByRole('button', { name: 'Send', exact: true }).tap(); await page.getByRole('button', { name: 'Paste on the computer' }).tap();
  await page.locator('.phone-clip-field').fill('secret'); await page.getByRole('button', { name: 'Send to the computer' }).tap(); await page.waitForTimeout(600);
  check(!(await page.getByText(/On the computer’s clipboard/).isVisible()), 'the PC never answered (sharing is off there), the phone says "On the computer’s clipboard"');
});
await tc('M1 the clipboard: said only once the PC took it, and said when it did not', async () => {
  for (const [reply, want] of [[{ t: 'clipGot', ok: true }, /On the computer’s clipboard/], [{ t: 'clipGot', ok: false, off: true }, /./], [{ t: 'clipGot', ok: false }, /./], [undefined, /./]]) {
    const pc = new FakePc(); pc.state = docState(); pc.answer = (m) => (m.t === 'clip' ? reply : undefined); const page = await newPhone(pc); await page.getByRole('button', { name: 'Send', exact: true }).tap(); await page.getByRole('button', { name: 'Paste on the computer' }).tap();
    await page.locator('.phone-clip-field').fill('text'); await page.getByRole('button', { name: 'Send to the computer' }).tap(); await page.waitForTimeout(500); if (!reply) await pc.line.ws.close(); await page.waitForTimeout(300);
    const note = await page.locator('.phone-clip-field, .phone-note-line').last().innerText().catch(() => ''); console.log('   ', JSON.stringify(reply ?? 'link lost'), '->', JSON.stringify(note)); check(want.test(note), `no word for ${JSON.stringify(reply)}`); if (!reply?.ok) check(!/On the computer’s clipboard/.test(note), 'false "On the computer’s clipboard"');
  }
});
await tc('M2 a signature sheet left open on another tab does not block or lose the rest', async () => {
  const pc = new FakePc(); pc.state = docState(); const page = await newPhone(pc); await page.getByRole('button', { name: 'Send', exact: true }).tap(); await page.getByRole('button', { name: /^Sign/ }).first().tap(); await page.waitForTimeout(300); await page.getByRole('button', { name: 'Present', exact: true }).tap(); await page.getByRole('button', { name: 'Start presenting' }).tap({ timeout: 4000 }); check(pc.heard.some((m) => m.t === 'present' && m.on), 'Start presenting did nothing');
  await page.getByRole('button', { name: 'Send', exact: true }).tap(); await page.waitForTimeout(200); const w = await page.evaluate(() => [...document.querySelectorAll('canvas')].filter((c) => c.offsetParent).map((c) => [c.width, c.clientWidth])); check(w.every(([a]) => a > 0), `a canvas is empty after coming back: ${JSON.stringify(w)}`);
});
await tc('M3 two fingers scroll, then a one-finger move and a tap still work', async () => {
  const pc = new FakePc(); pc.state = docState(); const page = await newPhone(pc); await page.getByRole('button', { name: 'Control', exact: true }).tap(); const b = await page.locator('.phone-pad').boundingBox();
  await page.evaluate(async ({ x, y }) => { const el = document.querySelector('.phone-pad'); el.setPointerCapture = () => {}; const ev = (t, id, dx, dy) => el.dispatchEvent(new PointerEvent(t, { bubbles: true, pointerId: id, clientX: x + dx, clientY: y + dy, pointerType: 'touch' })); const w = (n) => new Promise((r) => setTimeout(r, n));
    ev('pointerdown', 1, 0, 0); ev('pointerdown', 2, 40, 0); for (let i = 1; i <= 10; i += 1) { ev('pointermove', 1, 0, i * 6); ev('pointermove', 2, 40, i * 6); } ev('pointerup', 1, 0, 60); ev('pointerup', 2, 40, 60); await w(50);
    ev('pointerdown', 3, 0, 0); for (let i = 1; i <= 10; i += 1) ev('pointermove', 3, i * 3, 0); ev('pointerup', 3, 30, 0); await w(50); ev('pointerdown', 4, 0, 0); ev('pointerup', 4, 0, 0); await w(50); ev('pointerdown', 5, 0, 0); ev('pointerdown', 6, 40, 0); ev('pointerup', 5, 0, 0); ev('pointerup', 6, 40, 0); }, { x: b.x + 60, y: b.y + 60 });
  await page.waitForTimeout(300); const h = pc.heard.filter((m) => m.t === 'pc'); const dy = h.filter((m) => m.k === 'scroll').reduce((s, m) => s + m.dy, 0); check(dy === -4 && h.filter((m) => m.k === 'move').reduce((s, m) => s + m.dx, 0) >= 45 && h.filter((m) => m.k === 'click').map((m) => m.b).join() === 'left,right', JSON.stringify(h.map((m) => [m.k, m.dx, m.dy, m.b])));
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
