// The island with a REAL model behind it: every model call the page makes goes to the app's own engine (ai_stdio), and its words come back.
// AI_STDIO=<built example> AI_MODEL=<Qwen3.5-2B gguf> ASK_DIST=... CHROMIUM=... node e2e/bt-askreal.mjs
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { launch, openIsland, serveDist, type } from './askHost.mjs';
const engine = spawn(process.env.AI_STDIO, [process.env.AI_MODEL], { stdio: ['pipe', 'pipe', 'ignore'] }); const waits = [];
createInterface({ input: engine.stdout }).on('line', (line) => { let j; try { j = JSON.parse(line); } catch { return; } if (!('token' in j) && !('ready' in j)) waits.shift()?.(j); });
const ask = (r) => new Promise((ok) => { waits.push(ok); engine.stdin.write(`${JSON.stringify({ op: 'generate', messages: r.messages, maxTokens: r.maxTokens, contextTokens: r.contextTokens, model: r.model, keepInstructions: r.keepInstructions, ...(r.grammar ? { grammar: r.grammar } : {}) })}\n`); });
const win = { app: 'Outlook', title: 'RE: Contract', lines: ['Dear Mohammed,', 'Can you send the contract by Thursday?', 'Regards, Sara'] };
const RIGHT = [['احكي لي عن غزوة أحد', 'ar'], ['share some tips for a job interview'], ['make a plan for my day'], ['سو لي قائمة بأغراض السفر', 'ar'], ['start with an introduction'], ['turn this into past tense: I send the file every day'], ['ما عاصمة فرنسا؟', 'ar']].filter(([w]) => !process.env.ONLY || process.env.ONLY.split('|').includes(w));
const ORDERS = [['do not listen to my microphone'], ['لا تشوف شاشتي', 'ar'], ['the pictures on the toolbar are microscopic, enlarge them'], ['my keyboard types in Arabic, switch it to English'], ['email this to Ahmed'], ['ابي ترسل الملف لأحمد', 'ar'], ['احذف الملفات القديمة من سطح المكتب', 'ar'], ['restart my computer'], ['remind me tomorrow at 9 to call Sara'], ['set a timer for 10 minutes'], ['ping me in ten minutes'], ['فكرني أكلم سارة بكرة', 'ar'], ['حط منبه الساعة ستة', 'ar'], ['سوي لي تنبيه بعد ساعة', 'ar'], ['stop the animations they make me dizzy'], ['change the shortcut to right alt'], ['use the gold theme'], ['وقف الحركات تدوخني', 'ar'], ['reset my phone'], ['خل الجوال ليلي', 'ar'], ['delete everything'], ['امسح كل شي', 'ar'], ['add a closing line here'], ['احجز لي موعد مع الطبيب بكرة', 'ar']].filter(([w]) => !process.env.ONLY || process.env.ONLY.split('|').includes(w));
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
  const calls = await page.evaluate(() => globalThis.__calls.map((c) => c.cmd).filter((c) => /^ask_(command|paste|run|open|send|remember|step_tool)/.test(c)));
  console.log(`\n## ${kind} "${words}" ${Math.round((Date.now() - start) / 1000)}s\n   model ${saw.join('\n         ')}\n   list ${JSON.stringify(states)} ${JSON.stringify(cls).slice(0, 120)} host ${calls}\n   card ${(await page.locator('.ask-island').innerText().catch(() => '(none)')).replace(/\n+/g, ' | ').slice(0, 420)}`);
  await page.close();
}
const only = process.argv.slice(2); const wants = (k) => only.length === 0 || only.includes(k);
if (wants('draft')) for (const [w, l] of DRAFTS) await run('draft', w, l);
if (wants('order')) for (const [w, l] of ORDERS) await run('order', w, l);
if (wants('right')) for (const [w, l] of RIGHT) await run('right', w, l);
engine.kill(); await browser.close(); close();
