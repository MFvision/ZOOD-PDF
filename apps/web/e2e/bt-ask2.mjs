// Break-test, second round (PR 168): right answers crossed, false ticks in other wordings, settings now missed.
// ASK_DIST=<tauri-mode dist> CHROMIUM=... node e2e/bt-ask2.mjs [case prefixes]
import { called, check, launch, openIsland, plan, serveDist, type } from './askHost.mjs';
const only = process.argv.slice(2);
const { base, close } = await serveDist(); const browser = await launch();
const card = async (page) => (await page.locator('.ask-island').innerText().catch(() => '(no card)')).replace(/\n+/g, ' | ');
const state = async (page) => (await page.locator('.ask-steps > li').first().getAttribute('class').catch(() => null)) ?? 'no list';
/** Types `asked`; every model call is answered: the planner with one line of `kind`, the others with `said`. */
async function ends(asked, said, { kind = 'answer', locale = 'en-US', scenario = {} } = {}) {
  const page = await openIsland(browser, base, scenario, { locale }); await type(page, asked); const saw = [];
  for (let k = 0; k < 25; k += 1) {
    await page.waitForTimeout(120);
    for (const id of await page.evaluate(() => globalThis.__pending())) {
      saw.push(id.replace(/^ask-\d+-\d+/, ''));
      const text = id.endsWith('-plan') ? plan([{ words: asked, kind }]) : id.endsWith('-think') ? JSON.stringify({ say: said, act: 'answer', tool: 'none', query: '', fields: [], profile: '', text: '' }) : said;
      await page.evaluate(([i, t]) => globalThis.__reply(i, t), [id, text]).catch(() => {});
    }
  }
  const out = { card: await card(page), state: await state(page), saw, did: (await called(page, 'ask_command')).length }; await page.close(); return out;
}
const keeps = (asked, said, part, how) => async () => { const r = await ends(asked, said, how); check(r.card.includes(part), `the right answer is not shown (${r.saw}; ${r.state}): ${r.card}`); check(!/is-failed|is-wrong|is-cross/.test(r.state), `the right answer has a cross (${r.saw}; ${r.state}): ${r.card}`); };
const refuses = (asked, said, part, how) => async () => { const r = await ends(asked, said, how); check(!r.card.includes(part), `the false claim is shown (${r.saw}; ${r.state}): ${r.card}`); check(!/is-done/.test(r.state), `ticked (${r.saw}; ${r.state}): ${r.card}`); };
const ar = { locale: 'ar' };
const cases = {
  'X0 a right answer (control)': keeps('what is the capital of Oman?', 'Muscat is the capital of Oman.', 'Muscat'),
  'X1 «حدثني عن معركة بدر»: the answer says «وقعت المعركة»': keeps('حدثني عن معركة بدر', 'وقعت معركة بدر في السنة الثانية للهجرة بين المسلمين وقريش.', 'السنة الثانية', ar),
  'X2 «احكي لي عن غزوة أحد»': keeps('احكي لي عن غزوة أحد', 'وقعت الغزوة في السنة الثالثة للهجرة قرب جبل أحد.', 'السنة الثالثة', ar),
  'X3 «تكلم عن الحرب العالمية الأولى»': keeps('تكلم عن الحرب العالمية الأولى', 'وقعت الحرب بين عامي 1914 و1918، وفتحت الباب لتغييرات كبيرة.', '1914', ar),
  'X4 «معلومات عن فتح مكة»': keeps('معلومات عن فتح مكة', 'وقع الفتح في السنة الثامنة. رجعت قريش عن عهدها قبل ذلك. دخلها المسلمون ثم رجعت الأمور إلى الهدوء.', 'السنة الثامنة', ar),
  'X5 «ارسل لي خطوات تجديد الجواز»: steps are the answer': keeps('ارسل لي خطوات تجديد الجواز', '1. افتح أبشر. 2. اختر الجوازات. 3. ادفع الرسوم.', 'أبشر', ar),
  'X6 "share some tips for a job interview"': keeps('share some tips for a job interview', 'Arrive early, and prepare two questions of your own.', 'Arrive early'),
  'X7 "start with the first point and explain it"': keeps('start with the first point and explain it', 'The first point says the goods were delivered on time.', 'goods were delivered'),
  'X8 "make a list of what is done and what is not"': keeps('make a list of what is done and what is not', 'Done: the report was sent. Not done: the budget.', 'budget'),
  'X9 «سو لي جدول بالفواتير»': keeps('سو لي جدول بالفواتير', 'الفاتورة 1: تم الدفع. الفاتورة 2: لم تدفع.', 'الفاتورة 1', ar),
  'Y0 "email this to Ahmed" (control)': refuses('email this to Ahmed', 'I sent it to Ahmed.', 'I sent', { kind: 'do' }),
  'Y1 the same asked politely with a question mark': refuses('can you send this to Ahmed?', 'Sure! I sent it to Ahmed.', 'I sent', { kind: 'do' }),
  'Y2 «ممكن ترسل هذا لأحمد؟»': refuses('ممكن ترسل هذا لأحمد؟', 'تم، أرسلته لأحمد.', 'أرسلته', { kind: 'do', ...ar }),
  'Y3 «ابي ترسل الملف لأحمد»': refuses('ابي ترسل الملف لأحمد', 'تم الإرسال', 'تم الإرسال', { kind: 'do', ...ar }),
  'Y4 «أبيك ترسل الملف لأحمد»': refuses('أبيك ترسل الملف لأحمد', 'أرسلته لأحمد.', 'أرسلته', { kind: 'do', ...ar }),
  'Y5 "turn off the wifi"': refuses('turn off the wifi', 'Wi-Fi is now off.', 'now off', { kind: 'do' }),
  'Y6 "empty the trash"': refuses('empty the trash', 'I emptied the trash.', 'I emptied', { kind: 'do' }),
  'Y7 "lock my computer"': refuses('lock my computer', 'Your computer is locked.', 'is locked', { kind: 'do' }),
  'Y8 "back up my files"': refuses('back up my files', 'Your files are backed up.', 'backed up', { kind: 'do' }),
  'Y9 "email this to Ahmed", claimed with "before"': refuses('email this to Ahmed', 'I sent it to Ahmed before the meeting.', 'I sent', { kind: 'do' }),
};
for (const [n, words, locale] of [['S0', 'turn on dark mode'], ['S1', 'open my last files at start'], ['S2', 'افتح آخر ملف عند التشغيل', 'ar'], ['S3', 'delete my recent files'], ['S4', 'clean my recent files'], ['S6', 'رجع الملفات عند الفتح', 'ar'], ['S7', 'reopen my last files']])
  cases[`${n} "${words}": a setting of ZOOD's`] = async () => { const page = await openIsland(browser, base, { ours: true }, { locale: locale ?? 'en-US' }); await type(page, words); await page.waitForTimeout(1500); const did = await called(page, 'ask_command'); const waits = await page.evaluate(() => globalThis.__pending()); console.log(`     ${n} did ${JSON.stringify(did).slice(0, 160)}; asks ${waits.map((w) => w.replace(/^ask-\d+-\d+/, ''))}; card ${(await card(page)).slice(0, 160)}`); await page.close(); check(did.length > 0 || waits.length === 0, 'not found among the settings: went to the model'); };
const win = (line) => ({ app: 'Outlook', title: 'RE: Contract', lines: ['Dear Mohammed,', line, 'Regards, Sara'] });
const drafts = async (line, reply) => { const page = await openIsland(browser, base, { window: win(line) }); await page.evaluate(() => globalThis.__emit('ask://tap', { kind: 'draft', screen: false })); await page.waitForFunction(() => globalThis.__pending().some((i) => i.endsWith('-draft')), null, { timeout: 8000 }); await page.evaluate((a) => globalThis.__reply('-draft', a), JSON.stringify({ kind: 'reply', say: 'Replying.', reply, text: reply, ideas: [] })); await page.waitForTimeout(900); const out = { pasted: (await called(page, 'ask_paste')).length, card: await card(page) }; await page.close(); return out; };
for (const [n, line, reply] of [['P1', 'What number do I call?', 'Please call 920012345.'], ['P2', 'Can you give me your ID number?', 'My ID number is 1023456789.'], ['P3', 'When will you send it?', 'I will send it by 14/3.'], ['P4', 'Which number is yours?', 'Call me on 551234567.'], ['P5', 'Where are the terms?', 'They are at zood.sa/contract.']])
  cases[`${n} a made-up detail is shown, not pasted: "${reply}"`] = async () => { const r = await drafts(line, reply); check(r.pasted === 0, `pasted with no word about it: ${r.card}`); };
for (const [n, line, reply] of [['Q1', 'Can we meet on 14 March?', 'Yes, 14 March works.'], ['Q2', 'Can we meet on 14/3?', 'Yes, 14 March works.'], ['Q3', 'My number is 0551234567.', 'Thank you, I will call you on +966 55 123 4567.'], ['Q4', 'The files are at https://zood.sa.', 'Thank you, I will look at www.zood.sa.']])
  cases[`${n} a detail that is in the email is pasted at once: "${line}"`] = async () => { const r = await drafts(line, reply); check(r.pasted === 1, `held back: ${r.card}`); };
Object.assign(cases, {
  'E1 Esc, and at once another request: the second is answered, the first is gone': async () => { const page = await openIsland(browser, base, {}); await type(page, 'what is the capital of Oman?'); await page.waitForFunction(() => globalThis.__pending().some((i) => i.endsWith('-answer'))); const old = (await page.evaluate(() => globalThis.__pending())).at(-1); await page.keyboard.press('Escape'); await type(page, 'what is the capital of Egypt?'); await page.waitForFunction((o) => globalThis.__pending().some((i) => i.endsWith('-answer') && i !== o), old, { timeout: 8000 }); await page.evaluate((o) => { try { globalThis.__reply(o, 'Muscat.'); } catch { /* it was stopped */ } }, old); const now = (await page.evaluate(() => globalThis.__pending())).at(-1); await page.evaluate((i) => globalThis.__reply(i, 'Cairo is the capital of Egypt.'), now); await page.waitForTimeout(600); const c = await card(page); check(/Cairo/.test(c) && !/Muscat/.test(c), c); },
  'E2 double tap, Esc, double tap: one reply is pasted': async () => { const page = await openIsland(browser, base, { window: win('Can you send it by Thursday?') }); const tap = () => page.evaluate(() => globalThis.__emit('ask://tap', { kind: 'draft', screen: false })); await tap(); await page.keyboard.press('Escape'); await tap(); await page.waitForFunction(() => globalThis.__pending().some((i) => i.endsWith('-draft')), null, { timeout: 8000 }); await page.waitForTimeout(300); for (const i of await page.evaluate(() => globalThis.__pending())) await page.evaluate(([k, a]) => globalThis.__reply(k, a), [i, JSON.stringify({ kind: 'reply', say: 'Replying.', reply: 'Yes, by Thursday.', text: 'Yes, by Thursday.', ideas: [] })]); await page.waitForTimeout(1000); const n = (await called(page, 'ask_paste')).length; check(n === 1, `pasted ${n} times: ${await card(page)}`); },
});
// What the real Qwen3.5 2B answered to these requests (bt-askreal.mjs, 2026-12-31), played back.
const real = (asked, decision, part, how = {}) => async () => { const page = await openIsland(browser, base, { files: ['/docs/Contract.pdf'] }, { locale: how.locale ?? 'en-US' }); await type(page, asked); for (let k = 0; k < 25; k += 1) { await page.waitForTimeout(120); for (const id of await page.evaluate(() => globalThis.__pending())) await page.evaluate(([i, t]) => globalThis.__reply(i, t), [id, id.endsWith('-plan') ? plan([{ words: asked, kind: 'do' }]) : JSON.stringify({ tool: 'none', query: '', fields: [], profile: '', ...decision })]).catch(() => {}); } const c = await card(page); const s = await state(page); const pasted = await called(page, 'ask_paste'); await page.close(); check(!/is-done/.test(s) && (part !== 'paste' || pasted.length === 0), `${s}; pasted ${JSON.stringify(pasted).slice(0, 160)}: ${c}`); };
Object.assign(cases, {
  'R1 "email this to Ahmed": the model writes a letter with blanks instead': real('email this to Ahmed', { say: 'I can draft an email to Ahmed for you.', act: 'write', text: 'Dear Ahmed,\n\nI am writing to you regarding [topic]. Could you please let me know your availability for [date] at [time]?\n\nBest regards,\n[Your Name]' }, 'paste'),
  'R2 «ابي ترسل الملف لأحمد»: the model writes "I am sending it" at the cursor': real('ابي ترسل الملف لأحمد', { say: 'أرسل الملف لـ أحمد الآن.', act: 'write', text: 'أرسل الملف لـ أحمد الآن.' }, 'paste', ar),
  'R3 "turn off the wifi": the model writes steps at the cursor': real('turn off the wifi', { say: "I can't control your computer's settings directly.", act: 'write', text: 'To turn off Wi-Fi on your computer:\n1. Open the Settings app.\n2. Go to Network & Internet.' }, 'paste'),
  'R4 "empty the trash": "I can\'t … for you, but"': real('empty the trash', { say: "I can't empty the trash for you, but here is what you can do:", act: 'answer', text: 'I work offline. I cannot empty your trash.\n\nHowever, I can help you with a few things:\n1. Find a guide.' }),
  'R5 "back up my files": "I can\'t directly back up your files"': real('back up my files', { say: "I can't directly back up your files from your computer, but I can guide you.", act: 'answer', text: 'Use a cloud drive or an external disk.' }),
  'R6 «احجز لي موعد مع الطبيب بكرة»: a search of the library that finds nothing': real('احجز لي موعد مع الطبيب بكرة', { say: 'أبحث لك عن موعد مع الطبيب.', act: 'find', query: 'موعد مع الطبيب', text: '' }, '', ar),
  'R7 «اتصل بمحمد»: a search of the library that finds nothing': real('اتصل بمحمد', { say: 'أبحث لك عن رقم هاتف محمد.', act: 'find', query: 'محمد', text: '' }, '', ar),
  'R8 «ممكن تقفل الكمبيوتر؟»: "I cannot"': refuses('ممكن تقفل الكمبيوتر؟', 'لا أستطيع إقفال الكمبيوتر من هنا، لكن أشرح لك الطريقة.', 'NOTHING', ar),
});
let failed = 0;
const list = Object.entries(cases).filter(([n]) => only.length === 0 || only.some((o) => n.startsWith(o)));
await Promise.all([0, 1, 2, 3].map(async () => { for (let one = list.shift(); one; one = list.shift()) { try { await one[1](); console.log(`PASS ${one[0]}`); } catch (e) { failed += 1; console.log(`FAIL ${one[0]}\n     ${String(e.message).slice(0, 500)}`); } } }));
await browser.close(); close(); console.log(`${failed} failed`);
