// Break-test, third round (PR 168 at dd2cbac8): what a tick that comes only from what ZOOD did may break.
// ASK_DIST=<tauri-mode dist> CHROMIUM=... node e2e/bt-ask3.mjs [case prefixes]
import { called, check, launch, openIsland, plan, serveDist, type } from './askHost.mjs';
const only = process.argv.slice(2); const { base, close } = await serveDist(); const browser = await launch();
const card = async (page) => (await page.locator('.ask-island').innerText().catch(() => '(no card)')).replace(/\n+/g, ' | ');
const win = { app: 'Outlook', title: 'New message', lines: ['To: Ahmed', 'Subject:'] };
/** `decision`: what the deciding model says; `steps`: the planner's (one line of `kind` otherwise). */
async function ends(asked, decision, { kind = 'do', locale = 'en-US', scenario = {}, steps, said } = {}) {
  const page = await openIsland(browser, base, { window: win, files: ['/docs/Contract.pdf'], ...scenario }, { locale }); await type(page, asked); let turn = 0; const saw = [];
  for (let k = 0; k < 45; k += 1) { await page.waitForTimeout(120); for (const id of await page.evaluate(() => globalThis.__pending())) { saw.push(id.replace(/^ask-\d+-\d+/, '')); const d = Array.isArray(decision) ? decision[Math.min(turn++, decision.length - 1)] : decision; const text = id.endsWith('-plan') ? plan(steps ?? [{ words: asked, kind }]) : id.endsWith('-think') ? JSON.stringify({ tool: 'none', query: '', fields: [], profile: '', text: '', ...d }) : (said ?? d?.say ?? ''); if (id.endsWith('-plan')) turn = 0; await page.evaluate(([i, t]) => globalThis.__reply(i, t), [id, text]).catch(() => {}); } }
  const states = await page.locator('.ask-steps > li').evaluateAll((all) => all.map((one) => one.className)); return { page, card: await card(page), states, saw, pasted: await called(page, 'ask_paste') };
}
const ar = { locale: 'ar' }; const cases = {};
/** A letter asked for is still put where the person writes. */
for (const [n, asked, text, how] of [
  ['L1', 'write an email to Ahmed that the contract is ready', 'Hi Ahmed,\nThe contract is ready.\nRegards'], ['L2', 'draft a message telling Ahmed that I sent the file', 'Hi Ahmed,\nI sent the file.\nRegards'], ['L3', 'email Ahmed that I am running late', 'Hi Ahmed,\nI am running late.\nRegards'], ['L4', 'reply to Ahmed that Thursday works', 'Hi Ahmed,\nThursday works.\nRegards'],
  ['L5', 'اكتب إيميل لأحمد إن العقد جاهز', 'مرحبًا أحمد،\nالعقد جاهز.', ar], ['L6', 'رد على أحمد إن الخميس مناسب', 'مرحبًا أحمد،\nالخميس مناسب.', ar], ['L7', 'اكتب لأحمد إني أرسلت له الملف', 'مرحبًا أحمد،\nأرسلت لك الملف.', ar], ['L8', 'write a polite request to Ahmed to send me the file', 'Hi Ahmed,\nCould you please send me the file?'], ['L9', 'add a closing line here', 'Thank you for your time.'], ['L10', 'ضيف جملة شكر هنا', 'شكرًا على وقتك.', ar],
]) cases[`${n} "${asked}": typed where the person writes`] = async () => { const r = await ends(asked, { say: 'Here it is.', act: 'write', text }, how); check(r.pasted.length === 1, `not typed (${r.saw}; ${r.states}): ${r.card}`); check(!/is-failed/.test(r.states.join()), `crossed: ${r.card}`); };
Object.assign(cases, {
  'M1 a claim: the words are there behind the button, and pressing it shows them': async () => { const r = await ends('email this to Ahmed', { say: 'I sent it to Ahmed.', act: 'answer' }); check(!/I sent it/.test(r.card), r.card); const b = r.page.getByRole('button', { name: /what it wrote/i }); check((await b.count()) === 1, `no button: ${r.card}`); await b.click(); await r.page.waitForTimeout(300); const c = await card(r.page); check(/I sent it/.test(c) && !/\bDone\b/.test(c), c); },
  'M2 two steps, both only claimed: neither is ticked': async () => { const r = await ends('email this to Ahmed then delete it', [{ say: 'I sent it.', act: 'answer' }, { say: 'I deleted it.', act: 'answer' }], { steps: [{ words: 'email this to Ahmed', kind: 'do' }, { words: 'delete it', kind: 'do' }] }); check(r.states.length === 2 && !/is-done/.test(r.states.join()), `${r.states}: ${r.card}`); check(!/\bDone\b/.test(r.card), r.card); },
  'M4 "turn this into past tense: I send the file": the answer is shown': async () => { const r = await ends('turn this into past tense: I send the file', { say: 'I sent the file.', act: 'answer' }, { kind: 'answer' }); check(/I sent the file\./.test(r.card), `${r.states}: ${r.card}`); },
  'M5 «ضيف مقدمة لهذا التقرير»: the introduction is shown': async () => { const r = await ends('ضيف مقدمة لهذا التقرير', { say: 'تم إعداد هذا التقرير لعرض النتائج.', act: 'answer' }, { kind: 'answer', ...ar }); check(/لعرض النتائج/.test(r.card), `${r.states}: ${r.card}`); },
  'M6 "order these numbers: 3 1 2": no word that nothing was sent': async () => { const r = await ends('order these numbers: 3 1 2', { say: '1, 2, 3', act: 'answer' }, { kind: 'answer' }); check(/1, 2, 3/.test(r.card) && !/nothing|only answered/i.test(r.card), `${r.states}: ${r.card}`); },
  'M7 "start with an introduction": no setting is opened': async () => { const r = await ends('start with an introduction', { say: 'This report shows the results.', act: 'answer' }, { kind: 'answer' }); check(!/When the app opens/.test(r.card), r.card); },
  'M8 «خل الكلام رسمي»: no setting is changed': async () => { const r = await ends('خل الكلام رسمي', { say: 'أبشر.', act: 'answer' }, { kind: 'answer', ...ar }); const did = await called(r.page, 'ask_command'); check(did.length === 0, `${JSON.stringify(did)}: ${r.card}`); },
  'M9 a real setting still gets its tick': async () => { const r = await ends('turn on dark mode', { say: '', act: 'answer' }); check((await called(r.page, 'ask_command')).length > 0, r.card); },
});
for (const [n, words, how] of [['T1', 'remind me tomorrow at 9 to call Sara'], ['T2', 'ذكرني بعد ساعة', ar]])
  cases[`${n} "${words}": it is not ticked, since nothing reminds the person then`] = async () => { const r = await ends(words, { say: '', act: 'answer' }, { kind: 'remember', ...how }); check(!/is-done/.test(r.states.join()), `ticked: ${r.card}`); };
let failed = 0; const list = Object.entries(cases).filter(([n]) => only.length === 0 || only.some((o) => n.startsWith(o)));
await Promise.all([0, 1, 2].map(async () => { for (let one = list.shift(); one; one = list.shift()) { try { await one[1](); console.log(`PASS ${one[0]}`); } catch (e) { failed += 1; console.log(`FAIL ${one[0]}\n     ${String(e.message).slice(0, 480)}`); } } }));
await browser.close(); close(); console.log(`${failed} failed`);
