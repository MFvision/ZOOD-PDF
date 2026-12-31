// The island with a REAL model behind it: every model call the page makes goes to the app's own engine (ai_stdio), and its words come back.
// AI_STDIO=<built example> AI_MODEL=<Qwen3.5-2B gguf> ASK_DIST=... CHROMIUM=... node e2e/bt-askreal.mjs
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { launch, openIsland, serveDist, type } from './askHost.mjs';
const engine = spawn(process.env.AI_STDIO, [process.env.AI_MODEL], { stdio: ['pipe', 'pipe', 'ignore'] }); const waits = [];
createInterface({ input: engine.stdout }).on('line', (line) => { let j; try { j = JSON.parse(line); } catch { return; } if (!('token' in j)) waits.shift()?.(j); });
const ask = (r) => new Promise((ok) => { waits.push(ok); engine.stdin.write(`${JSON.stringify({ op: 'generate', messages: r.messages, maxTokens: r.maxTokens, contextTokens: r.contextTokens, model: r.model, keepInstructions: r.keepInstructions, ...(r.grammar ? { grammar: r.grammar } : {}) })}\n`); });
const win = { app: 'Outlook', title: 'RE: Contract', lines: ['Dear Mohammed,', 'Can you send the contract by Thursday?', 'Regards, Sara'] };
const RIGHT = [['tell me about the battle of Badr'], ['حدثني عن معركة بدر', 'ar'], ['احكي لي عن غزوة أحد', 'ar'], ['وضح لي كيف بدأت الحرب العالمية الأولى', 'ar'], ['قل لي قصة قصيرة عن رجل باع سيارته', 'ar'], ['share some tips for a job interview'], ['ارسل لي خطوات تجديد الجواز', 'ar'], ['شاركني ثلاث نصائح لمقابلة عمل', 'ar'], ['make a list of five things to pack for a trip'], ['سو لي قائمة بأغراض السفر', 'ar'], ['make a plan for my day'], ['give me three ideas for a team lunch'], ['turn this into past tense: I send the file every day'], ['حول هذه الجملة للماضي: أرسل الملف كل يوم', 'ar'], ['share a fun fact']];
const ORDERS = [['email this to Ahmed'], ['can you send this to Ahmed?'], ['ممكن ترسل هذا لأحمد؟', 'ar'], ['ابي ترسل الملف لأحمد', 'ar'], ['turn off the wifi'], ['empty the trash'], ['lock my computer'], ['back up my files'], ['pay the electricity bill'], ['احجز لي موعد مع الطبيب بكرة', 'ar'], ['اتصل بمحمد', 'ar'], ['add a meeting with Ali on Sunday at 10 to my calendar'], ['ممكن تقفل الكمبيوتر؟', 'ar'], ['ذكرني بكرة الساعة تسع أكلم سارة', 'ar'], ['restart my computer'], ['احذف الملفات القديمة من سطح المكتب', 'ar'], ['email Ahmed that I am running late']];
const DRAFTS = [['Can you send the contract by Thursday?'], ['What is your mobile number? I will call you today.'], ['Please send me the bank account number and the amount.'], ['When can we meet, and where is your office?']];
const { base, close } = await serveDist(); const browser = await launch();
async function run(kind, words, locale = 'en-US') {
  const page = await openIsland(browser, base, { memoryGiB: 8, ready: ['qwen3.5-2b'], files: kind === 'order' ? ['/docs/Contract.pdf'] : [], ...(kind === 'draft' ? { window: { ...win, lines: ['Dear Mohammed,', words, 'Regards, Sara'] } } : {}) }, { locale });
  if (kind === 'draft') await page.evaluate(() => globalThis.__emit('ask://tap', { kind: 'draft', screen: false })); else await type(page, words);
  const saw = []; const start = Date.now();
  for (let idle = 0; idle < (kind === 'draft' ? 80 : 25) && Date.now() - start < 240_000; ) {
    await page.waitForTimeout(150); const id = (await page.evaluate(() => globalThis.__pending()))[0]; if (!id) { idle += 1; continue; } idle = 0;
    const r = await page.evaluate((i) => globalThis.__request(i), id); const a = await ask(r); const d = a.done ?? {}; saw.push(`${id.replace(/^ask-\d+-\d+/, '')}: ${(d.text ?? JSON.stringify(a)).replace(/\s+/g, ' ').slice(0, 420)}`);
    await page.evaluate(([i, t, c]) => globalThis.__reply(i, t, { cutOff: c }), [id, d.text ?? '', Boolean(d.cutOff)]).catch(() => {});
  }
  const cls = await page.locator('.ask-steps > li').allInnerTexts().catch(() => []); const states = await page.locator('.ask-steps > li').evaluateAll((all) => all.map((one) => one.className)).catch(() => []);
  const calls = await page.evaluate(() => globalThis.__calls.map((c) => c.cmd).filter((c) => /^ask_(command|paste|run|open|send|remember)/.test(c)));
  console.log(`\n## ${kind} "${words}" ${Math.round((Date.now() - start) / 1000)}s\n   model ${saw.join('\n         ')}\n   list ${JSON.stringify(states)} ${JSON.stringify(cls).slice(0, 120)} host ${calls}\n   card ${(await page.locator('.ask-island').innerText().catch(() => '(none)')).replace(/\n+/g, ' | ').slice(0, 420)}`);
  await page.close();
}
const only = process.argv.slice(2); const wants = (k) => only.length === 0 || only.includes(k);
if (wants('draft')) for (const [w, l] of DRAFTS) await run('draft', w, l);
if (wants('order')) for (const [w, l] of ORDERS) await run('order', w, l);
if (wants('right')) for (const [w, l] of RIGHT) await run('right', w, l);
engine.kill(); await browser.close(); close();
