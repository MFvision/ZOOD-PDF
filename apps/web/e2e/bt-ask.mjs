/* global document, KeyboardEvent */
// Break-test of Ask ZOOD's island: the real interface, the desktop host stood in for (askHost.mjs).
// ASK_DIST=<tauri-mode dist> CHROMIUM=... node e2e/bt-ask.mjs [case prefixes]
import { called, calls, check, launch, openIsland, plan, reply, say, serveDist, thinks, type } from './askHost.mjs';
const only = process.argv.slice(2);
const { base, close } = await serveDist(); const browser = await launch();
const tap = (page) => page.evaluate(() => globalThis.__emit('ask://tap', { kind: 'draft', screen: false }));
const esc = (page) => page.keyboard.press('Escape');
const card = (page) => page.locator('.ask-island').innerText().catch(() => '(no card)');
const win = { app: 'Outlook', title: 'RE: Contract', lines: ['Dear Mohammed,', 'Can you send the contract by Thursday?', 'Regards, Sara'] };
const draftAnswer = JSON.stringify({ kind: 'reply', say: 'Replying to Sara.', reply: 'Hello Sara, you will have it by Thursday.', text: 'Hello Sara, you will have it by Thursday.', ideas: [] });
const cases = {
  'D0 double tap: a reply is written and pasted (control)': async () => {
    const page = await openIsland(browser, base, { window: win }); await tap(page); await reply(page, '-draft', draftAnswer); await calls(page, 'ask_paste');
  },
  'D1 Esc while the window is being read: nothing is written or pasted after': async () => {
    const page = await openIsland(browser, base, { window: win, holds: ['ask_window_png'] }); await tap(page); await page.waitForFunction(() => globalThis.__held().includes('ask_window_png')); await esc(page); await page.waitForTimeout(500);
    await page.evaluate(() => globalThis.__release('ask_window_png', new ArrayBuffer(0), true)); await page.waitForTimeout(1500);
    const pending = await page.evaluate(() => globalThis.__pending()); if (pending.length) await reply(page, '-draft', draftAnswer); await page.waitForTimeout(700);
    const pasted = await called(page, 'ask_paste'); check(pasted.length === 0, `after Esc the model was asked (${pending.join()}) and this was pasted: ${JSON.stringify(pasted)}; card: ${await card(page)}`);
  },
  'D2 Esc in the same instant as the answer: nothing pasted': async () => {
    const page = await openIsland(browser, base, { window: win }); await tap(page); await thinks(page, '-draft');
    await page.evaluate((a) => { globalThis.__reply('-draft', a); globalThis.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); }, draftAnswer); await page.waitForTimeout(900);
    const pasted = await called(page, 'ask_paste'); check(pasted.length === 0, `pasted after Esc: ${JSON.stringify(pasted)}`);
  },
  'D3 double tapped again while the first is being written: one reply is pasted, no "Stopped" card': async () => {
    const page = await openIsland(browser, base, { window: win }); await tap(page); await thinks(page, '-draft'); const first = (await page.evaluate(() => globalThis.__pending()))[0]; await tap(page);
    await page.waitForFunction((f) => globalThis.__pending().some((id) => id !== f), first, { timeout: 10000 }); await page.waitForTimeout(200); const during = await card(page); await reply(page, '-draft', draftAnswer); await calls(page, 'ask_paste'); await page.waitForTimeout(300);
    check((await called(page, 'ask_paste')).length === 1, 'pasted twice'); check(!/Stopped/.test(during), `while the second is being written the card says: ${during}`);
  },
  'V1 the keys pressed again while the first words are being heard: it listens': async () => {
    const page = await openIsland(browser, base, { holds: ['ask_transcribe'] }); await say(page); await page.waitForFunction(() => globalThis.__held().includes('ask_transcribe'));
    await page.evaluate(() => globalThis.__emit('ask://listen', { screen: false })); await page.evaluate(() => globalThis.__release('ask_transcribe', 'E_CANCELLED: stopped', true)); await page.waitForTimeout(500);
    const c = await card(page); check(/Listening/i.test(c), `the microphone is on, the card says: ${c.replace(/\n/g, ' | ')}`);
  },
  'V2 Esc while the words are being heard, and the ear ends anyway: nothing is done': async () => {
    const page = await openIsland(browser, base, { holds: ['ask_transcribe'] }); await say(page); await page.waitForFunction(() => globalThis.__held().includes('ask_transcribe')); await esc(page); await page.waitForTimeout(500);
    await page.evaluate(() => globalThis.__release('ask_transcribe', 'turn on dark mode', false)); await page.waitForTimeout(1500);
    const did = await called(page, 'ask_command'); check(did.length === 0, `after Esc this was done: ${JSON.stringify(did)}`);
  },
  'V3 nothing but silence: said, not done': async () => { const page = await openIsland(browser, base, { words: '   ' }); await say(page); await page.waitForTimeout(800); check(/didn't hear/i.test(await card(page)), await card(page)); },
  'V4 a microphone that is refused: said': async () => { const page = await openIsland(browser, base, {}); await page.evaluate(() => globalThis.__emit('ask://listen', { screen: false })); await page.evaluate(() => globalThis.__emit('ask://heard', { seconds: 0, short: false, problem: 'E_MIC: The requested device is no longer available' })); await page.waitForTimeout(500); const c = await card(page); check(/microphone/i.test(c) && !/E_/.test(c), c); },
  'M1 no model here at all: typed, says to download, with a way there': async () => {
    const page = await openIsland(browser, base, { ready: [] }); await type(page, 'write a short poem about the sea'); await page.waitForTimeout(1200);
    for (let k = 0; k < 6; k += 1) { for (const id of await page.evaluate(() => globalThis.__pending())) await page.evaluate((i) => globalThis.__fail(i, 'E_MODEL_MISSING: the on-device model is not downloaded'), id); await page.waitForTimeout(400); }
    const c = await card(page); check(/Download/i.test(c), c); check((await page.locator('.ask-island button').allInnerTexts()).some((b) => /setting|download/i.test(b)), `no button to get there: ${JSON.stringify(await page.locator('.ask-island button').allInnerTexts())}`);
  },
  'M2 the model stops being there in the middle (deleted, disk pulled)': async () => { const page = await openIsland(browser, base, {}); await type(page, 'what is the capital of Oman?'); await thinks(page, '-answer'); await page.evaluate(() => globalThis.__fail('-answer', 'E_AI: the engine has stopped')); await page.waitForTimeout(600); const c = await card(page); check(!/engine|E_/.test(c), `the card says: ${c.replace(/\n/g, ' | ')}`); },
  'M3 a damaged model: said in plain words': async () => { const page = await openIsland(browser, base, {}); await type(page, 'what is the capital of Oman?'); await thinks(page, '-answer'); await page.evaluate(() => globalThis.__fail('-answer', 'E_AI: cannot load the model: null result from llama cpp')); await page.waitForTimeout(600); const c = await card(page); check(!/llama|null result/.test(c), `the card says: ${c.replace(/\n/g, ' | ')}`); },
  'L1 a very long pasted request: said to be too long, not a raw error': async () => {
    const page = await openIsland(browser, base, {}); await type(page, 'ما ملخص هذا النص؟ ' + 'هذا بند من بنود العقد بين الطرفين. '.repeat(1200)); await page.waitForTimeout(1500);
    for (let k = 0; k < 6; k += 1) { for (const id of await page.evaluate(() => globalThis.__pending())) await page.evaluate((i) => globalThis.__fail(i, 'E_TOO_LONG: the request is 21044 tokens; the window holds 8192 with the reply'), id); await page.waitForTimeout(500); }
    const c = await card(page); console.log('     L1 card starts:', c.slice(0, 120).replace(/\n/g, ' | ')); check(!/tokens/.test(c), `the card says: ${c.slice(0, 260).replace(/\n/g, ' | ')}`);
  },
  'W1 the model claims it sent an email: not ticked as done': async () => {
    const page = await openIsland(browser, base, { files: ['/docs/Contract.pdf'] }); await type(page, 'email this to Ahmed'); await page.waitForTimeout(800);
    await reply(page, '-plan', plan([{ words: 'email this to Ahmed', kind: 'do' }])); await reply(page, '-think', JSON.stringify({ say: 'Done. I sent the file to Ahmed by email.', act: 'answer', tool: 'none', query: '', fields: [], profile: '', text: '' })); await page.waitForTimeout(800);
    const c = await card(page); const cls = await page.locator('.ask-steps > li').first().getAttribute('class').catch(() => ''); check(!/I sent/.test(c) || !/is-done/.test(cls ?? ''), `ticked (${cls}) and says: ${c.replace(/\n/g, ' | ')}`);
  },
  'W4 "send this file to Ahmed by email" is not taken for a setting': async () => { const page = await openIsland(browser, base, { files: ['/docs/Contract.pdf'] }); await type(page, 'send this file to Ahmed by email'); await page.waitForTimeout(900); const c = await card(page); check(!/Clear recent files/.test(c), c.replace(/\n/g, ' | ')); },
  'W5 the same in Arabic': async () => { const page = await openIsland(browser, base, { files: ['/docs/Contract.pdf'] }, { locale: 'ar' }); for (const w of ['أرسل هذا الملف لأحمد بالإيميل', 'ارسل الملف لمحمد', 'افتح آخر ملف', 'لخص هذا العقد في خمس نقاط']) { await type(page, w); await page.waitForTimeout(700); console.log('     W5', w, '=>', (await card(page)).slice(0, 220).replace(/\n/g, ' | '), await page.evaluate(() => globalThis.__pending().slice(-1))); await esc(page); await page.waitForTimeout(300); } },
  'K0 kept as Word (control)': async () => { const page = await openIsland(browser, base, {}); await type(page, 'what is the capital of Oman?'); await reply(page, '-answer', 'Muscat is the capital of Oman.\nIt lies on the Gulf of Oman and has about 1.4 million people.'); await page.locator('.ask-keep button', { hasText: 'Word' }).click(); await page.waitForFunction(() => globalThis.__saved.length === 1, null, { timeout: 8000 }); },
  'W2 a reply with a made-up amount is shown, not pasted': async () => { const page = await openIsland(browser, base, { window: win }); await tap(page); await reply(page, '-draft', JSON.stringify({ kind: 'reply', say: 'Replying.', reply: 'The price is 45,000 SAR.', text: 'The price is 45,000 SAR.', ideas: [] })); await page.waitForTimeout(900); check((await called(page, 'ask_paste')).length === 0, 'pasted'); },
  'W3 a reply with a made-up date or phone number is shown, not pasted': async () => { const page = await openIsland(browser, base, { window: win }); await tap(page); await reply(page, '-draft', JSON.stringify({ kind: 'reply', say: 'Replying.', reply: 'Call me on 0551234567. I will send it on 14 March.', text: 'Call me on 0551234567. I will send it on 14 March.', ideas: [] })); await page.waitForTimeout(900); const p = await called(page, 'ask_paste'); check(p.length === 0, `pasted with no word about it: ${JSON.stringify(p)}`); },
  'K1 Esc while an answer is being kept as a file: nothing opens after': async () => {
    const page = await openIsland(browser, base, {}); await type(page, 'what is the capital of Oman?'); await reply(page, '-answer', 'Muscat is the capital of Oman.\nIt lies on the Gulf of Oman and has about 1.4 million people.'); await page.locator('.ask-keep button').first().waitFor(); await page.evaluate(() => { [...document.querySelectorAll('.ask-keep button')].find((b) => /Word/.test(b.textContent)).click(); globalThis.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); }); await page.waitForTimeout(3000);
    const s = await page.evaluate(() => globalThis.__saved); check(s.length === 0, `saved and opened after Esc: ${JSON.stringify(s.map((x) => ({ n: x.name, k: x.kind, open: x.open })))}`);
  },
  'K2 Esc while the answer is being written: the model is stopped': async () => { const page = await openIsland(browser, base, {}); await type(page, 'what is the capital of Oman?'); await thinks(page, '-answer'); await page.evaluate(() => globalThis.__tokens('-answer', 'Muscat')); await esc(page); await page.waitForTimeout(600); check((await called(page, 'ai_cancel')).length > 0 && (await page.evaluate(() => globalThis.__pending())).length === 0, 'the model goes on'); },
  'C1 the editor is closed in the middle of a command: said, not hung': async () => { const page = await openIsland(browser, base, { holds: ['ask_command'] }); await type(page, 'turn on dark mode'); await page.waitForFunction(() => globalThis.__held().includes('ask_command')); await page.evaluate(() => globalThis.__release('ask_command', 'E_ASK: the editor was closed', true)); await page.waitForTimeout(600); const c = await card(page); check(!/E_/.test(c) && c !== '(no card)', c); },
};
let failed = 0;
const list = Object.entries(cases).filter(([n]) => only.length === 0 || only.some((o) => n.startsWith(o)));
await Promise.all([0, 1, 2].map(async () => { for (let one = list.shift(); one; one = list.shift()) { try { await one[1](); console.log(`PASS ${one[0]}`); } catch (e) { failed += 1; console.log(`FAIL ${one[0]}\n     ${String(e.message).slice(0, 700)}`); } } }));
await browser.close(); close(); console.log(`${failed} failed`);
