// Stop means stop. Every request Ask ZOOD can be given is run once to its end, to count what it asks
// of the host on the way; then once more for each of those calls, held as a slow computer would hold
// it, with Esc pressed meanwhile and everything it waited for given after. After Esc nothing more may
// be asked of the host than what lets go of the request (`LETS_GO`), and the island stays away: no
// reply pasted, no command run, no file saved, no model asked.
//
// Until 1.0 the check for "is this request still wanted" stood in some lanes and not in others, so
// Esc while the window was being read still pasted the reply into the email.
//
// Run with the others by `pnpm --filter @warraq/web e2e:ask`, or alone after
// `vite build --mode tauri`:  node e2e/ask-stop.mjs [words of a case's name]
import { describe, launch, openEditor, openIsland, openQuick, plan, serveDist } from './askHost.mjs';

const only = process.argv.slice(2).filter((word) => !word.includes('/'));
const { base, close } = await serveDist();
const browser = await launch();

/** What may still be asked of the host once the person has stopped: the request let go of, and the island taken away. */
const LETS_GO = new Set(['ask_hide', 'ask_stop_acting', 'ask_hear_esc', 'ai_cancel', 'ask_guide_end', 'ask_command_stop', 'ask_island_aside', 'ask_resize', 'ui_log', 'speech_engine', 'speech_stop']);
/** Watching the person's clicks may be turned off, never on; the small model may be made ready for the next request (it is asked nothing). */
const letsGo = (one) => LETS_GO.has(one.cmd) || one.cmd === 'ai_decide_warm' || one.cmd.startsWith('plugin:') || (one.cmd === 'ask_watch_clicks' && one.args.on === false);

const email = { app: 'Outlook', title: 'RE: Contract', lines: ['Dear Mohammed,', 'Can you send the contract by Thursday?', 'Regards, Sara'] };
/** The window's picture cannot be read: the reading itself (seconds of it) is `ask-tap.mjs`'s to prove. */
const unread = { ask_window_png: null };
const written = 'Hello Sara, you will have it by Thursday.';
const draft = JSON.stringify({ kind: 'reply', say: 'Replying to Sara.', text: written, ideas: [] });

const decided = (more) => JSON.stringify({ say: 'Doing it.', act: 'answer', tool: 'none', query: '', fields: [], profile: 'Me', text: '', ...more });

const longer = 'Muscat is the capital of Oman.\nIt lies on the Gulf of Oman and has about 1.4 million people.';
const slides = JSON.stringify({ title: 'Solar energy', subtitle: 'In short', slides: Array.from({ length: 8 }, (_, k) => ({ title: `Part ${k + 1}`, points: ['One', 'Two', 'Three'] })) });
const book = { entries: [{ id: 'rotate', label: 'Rotate page', menu: 'Page', enabled: true }, { id: 'protect', label: 'Protect with a password…', menu: 'Tools', enabled: true }] };
const tidy = { folder: '/Users/me/Downloads', folderName: 'Downloads', how: 'type', moves: [['a.pdf', 'PDF/a.pdf']], count: 1 };
const models = ['qwen3.5-4b', 'qwen3.5-2b', 'qwen3-asr-1.7b'];
const buttons = ['Insert', 'Home', 'Draw', 'Design', 'Layout', 'References', 'Mailings', 'Review', 'View'].map((name, k) => ({ name, role: 'button', x: 100 + k * 50, y: 60 }));

const speak = () => {
  globalThis.__emit('ask://listen', { screen: false });
  globalThis.__emit('ask://heard', { seconds: 1.8, short: false });
};
const tapTwice = () => globalThis.__emit('ask://tap', { kind: 'draft', screen: true, app: 'Outlook', title: 'RE: Contract' });

/**
 * `scenario`: the host (`askHost.mjs`). `begins`: how the person asks, `words` typed unless said.
 * `replies`: what the model answers, by a part of the call's id. `presses`: the button the person
 * presses when it is there. `does`: the host call the request is for: the run up to it is swept.
 */
const requests = {
  'a double tap in an email': { scenario: { window: email, answers: unread }, begins: tapTwice, replies: { '-draft': draft }, does: 'ask_paste' },
  'a setting asked for aloud': { scenario: { words: 'turn on dark mode' }, begins: speak, does: 'ask_command' },
  'a file tool asked for aloud': {
    scenario: { words: 'جهز لي هذين للإرسال بالإيميل', files: ['/docs/A.pdf'] },
    begins: speak,
    replies: { '-plan': plan([{ words: 'جهز لي هذين للإرسال بالإيميل', kind: 'do' }]), '-think': decided({ act: 'tool', tool: 'compress' }) },
    presses: '.ask-do',
    does: 'ask_step_tool',
  },
  'a web site': { words: 'go to amazon.sa', does: 'open_url' },
  'a search of the web': {
    scenario: { hits: [{ title: 'Lamps', url: 'https://example.com/lamps', snippet: 'Desk lamps' }] },
    words: 'search the internet for a good desk lamp',
    does: 'ask_think',
  },
  'an answer kept as Word': { words: 'what is the capital of Oman?', replies: { '-answer': longer }, presses: '.ask-keep button:nth-of-type(2)', does: 'ask_save_deck' },
  'a presentation': { words: 'make me a presentation about solar energy', replies: { 'ask-deck': slides }, presses: '.ask-deck .ask-do', does: 'ask_save_deck' },
  'a reply written where the cursor is': {
    scenario: { window: { app: 'WhatsApp', title: 'Ali', lines: [] }, answers: unread },
    words: 'reply that I am free on Thursday',
    replies: { '-plan': plan([{ words: 'reply that I am free on Thursday', kind: 'do' }]), '-think': decided({ act: 'write', text: 'I am free on Thursday.' }) },
    does: 'ask_paste',
  },
  'saved details typed': {
    scenario: { details: { nationalId: '1012345678', phone: '0500000000' } },
    words: 'put my ID and phone in here',
    replies: { '-plan': plan([{ words: 'put my ID and phone in here', kind: 'do' }]), '-think': decided({ act: 'fill', fields: ['nationalId', 'phone'] }) },
    presses: '.ask-do',
    does: 'ask_type',
  },
  "one of ZOOD PDF's own commands": { scenario: { ours: true, answers: { ask_book: book } }, words: 'rotate the page', does: 'ask_command' },
  'a command named by its words only': { scenario: { ours: true, answers: { ask_book: book } }, words: 'lock it with a password', does: 'ask_command' },
  "another app's shortcut": { scenario: { window: { app: 'Chrome', title: 'News', lines: [] } }, words: 'refresh the page', does: 'ask_shortcut' },
  "another app's button": {
    scenario: { window: { app: 'Word', title: 'Letter', lines: [] }, answers: { ask_controls: buttons, ask_point: { x: 0.4, y: 0.4 } } },
    words: 'click Insert',
    presses: '.ask-guide-card .ask-do',
    does: 'ask_click',
  },
  'steps clicked in ZOOD PDF': {
    scenario: { ours: true, screen: true, answers: { ask_point: { x: 0.4, y: 0.4 } } },
    words: 'do it for me: make this page look nicer',
    replies: { '-plan': plan([{ words: 'do it for me: make this page look nicer', kind: 'do' }]), '-think': decided({ act: 'do', say: 'Open the page tools', x: 400, y: 400 }) },
    does: 'ask_click',
  },
  'something remembered in My details': { words: 'احفظ أن رقم هويتي 1012345678', replies: { '-plan': plan([{ words: 'احفظ أن رقم هويتي 1012345678', kind: 'remember' }]) }, does: 'profile_set' },
  'files tidied': {
    scenario: { ready: [...models, 'jev-style-0.8b'], answers: { ai_decide: { ranked: [{ key: 'organize', p: 0.99 }], ms: 5 }, ask_tidy_plan: tidy } },
    words: 'tidy my downloads by type',
    presses: '.ask-do',
    does: 'ask_tidy_apply',
  },
  'files put back': {
    scenario: { ready: [...models, 'jev-style-0.8b'], answers: { ai_decide: { ranked: [{ key: 'undo', p: 0.99 }], ms: 5 }, ask_tidy_last: { count: 3 }, ask_tidy_undo: 3 } },
    words: 'رجع الملفات مثل ما كانت',
    does: 'ask_tidy_undo',
  },
  'two things in one message': {
    words: 'turn on dark mode and then write a haiku about rain',
    replies: { '-plan': plan([{ words: 'turn on dark mode', kind: 'do' }, { words: 'write a haiku about rain', kind: 'answer' }]) },
    does: 'ask_command',
  },
};

/** Presses the buttons and gives the model's replies as they are waited for, from inside the page. */
const drive = ({ replies, presses }) => {
  globalThis.setInterval(() => {
    for (const id of globalThis.__pending()) {
      const end = Object.keys(replies ?? {}).find((one) => id.includes(one));
      if (end) globalThis.__reply(id, replies[end]);
    }
    if (presses) for (const button of globalThis.document.querySelectorAll(presses)) if (!button.disabled) button.click();
  }, 20);
};

/** The request begun, on an island of its own. */
async function begin(request, pauseAt = 0) {
  const page = await openIsland(browser, base, { ...request.scenario, pauseAt });
  await page.evaluate(drive, { replies: request.replies, presses: request.presses });
  // The island's own start is over: what is counted from here is the request's.
  await page.waitForFunction(() => globalThis.__calls.some((one) => one.cmd === 'ask_window_ready'));
  await page.evaluate(() => globalThis.__arm());
  if (request.begins) await page.evaluate(request.begins);
  else {
    await page.evaluate(() => globalThis.__emit('ask://tap', { kind: 'type', screen: false }));
    await page.locator('.ask-type textarea').fill(request.words);
    await page.locator('.ask-type textarea').press('Enter');
  }
  return page;
}

/** Runs the request to its end: how many host calls it makes up to the one it is for. */
async function toItsEnd(name, request) {
  const page = await begin(request);
  try {
    await page.waitForFunction((does) => globalThis.__calls.some((one) => one.cmd === does), request.does, { timeout: 20_000 });
  } catch {
    throw new Error(`${name}: never got as far as ${request.does}\n${await describe(page)}`);
  }
  const count = await page.evaluate((does) => globalThis.__counted().indexOf(does) + 1, request.does);
  await page.close();
  return count;
}

/** The same request with Esc pressed while its host call number `at` is waited for: what was still done, or null. */
async function stopped(request, at) {
  const page = await begin(request, at);
  try {
    await page.waitForFunction(() => globalThis.__paused !== null, null, { timeout: 20_000 });
    const [cmd, before] = await page.evaluate(() => {
      const calls = globalThis.__calls.length;
      globalThis.dispatchEvent(new globalThis.KeyboardEvent('keydown', { key: 'Escape' }));
      return [globalThis.__paused, calls];
    });
    // Held until the island has gone, then given: what came of it is looked at for a while.
    await page.waitForTimeout(260);
    await page.evaluate(() => globalThis.__resume());
    await page.waitForTimeout(900);
    const after = (await page.evaluate((from) => globalThis.__calls.slice(from), before)).filter((one) => !letsGo(one));
    const there = await page.locator('.ask-island').isVisible();
    if (after.length === 0 && !there) return null;
    const card = there ? `; the card came back: ${(await page.locator('.ask-island').innerText()).replace(/\n+/g, ' | ').slice(0, 120)}` : '';
    return `Esc while ${cmd} (call ${at}) was waited for, and then: ${[...new Set(after.map((one) => one.cmd))].join(', ') || 'nothing'}${card}`;
  } finally {
    await page.close();
  }
}

/**
 * Moments the sweep cannot reach, each on its own: what comes from the host by itself around the
 * time the person stops.
 */
const moments = {
  'Esc while it listens, and the words heard come after': async () => {
    const page = await openIsland(browser, base, { words: 'turn on dark mode' });
    await page.evaluate(() => globalThis.__emit('ask://listen', { screen: false, tapped: true }));
    await page.locator('.ask-listen').waitFor();
    await page.evaluate(() => globalThis.dispatchEvent(new globalThis.KeyboardEvent('keydown', { key: 'Escape' })));
    await page.evaluate(() => globalThis.__emit('ask://heard', { seconds: 1.8, short: false }));
    await page.waitForTimeout(900);
    const done = (await page.evaluate(() => globalThis.__calls.map((one) => one.cmd))).filter((cmd) => cmd === 'ask_transcribe' || cmd === 'ask_command');
    if (done.length) throw new Error(`what was said was still taken: ${done.join(', ')}`);
    if (await page.locator('.ask-island').isVisible()) throw new Error('the card came back');
    await page.close();
  },
  // Found once in four runs on a busy computer (the thread that joins 1.0, 2027-01-01): nothing looked between the wait and the next look.
  'Esc just after a guided click, while what it opened has time to show: the screen is not looked at again': async () => {
    const page = await begin(requests['steps clicked in ZOOD PDF']);
    await page.waitForFunction(() => globalThis.__calls.some((one) => one.cmd === 'ask_click'), null, { timeout: 20_000 });
    await page.waitForTimeout(250);
    await page.evaluate(() => globalThis.dispatchEvent(new globalThis.KeyboardEvent('keydown', { key: 'Escape' })));
    await page.waitForTimeout(1600);
    const looks = await page.evaluate(() => globalThis.__calls.filter((one) => one.cmd === 'ask_look_again').length);
    if (looks) throw new Error(`looked again ${looks} time(s) after Esc`);
    await page.close();
  },
  'Esc right after "Keep it as Word" was pressed: nothing is saved or opened': async () => {
    const page = await openIsland(browser, base, {});
    await page.evaluate(drive, { replies: { '-answer': longer } });
    await page.evaluate(() => globalThis.__emit('ask://tap', { kind: 'type', screen: false }));
    await page.locator('.ask-type textarea').fill('what is the capital of Oman?');
    await page.locator('.ask-type textarea').press('Enter');
    await page.locator('.ask-keep').waitFor();
    await page.evaluate(() => {
      globalThis.document.querySelector('.ask-keep button:nth-of-type(2)').click();
      globalThis.dispatchEvent(new globalThis.KeyboardEvent('keydown', { key: 'Escape' }));
    });
    await page.waitForTimeout(2500);
    const saved = await page.evaluate(() => globalThis.__saved.map((one) => `${one.name}.${one.kind}`));
    if (saved.length) throw new Error(`saved and opened after Esc: ${saved.join(', ')}`);
    await page.close();
  },
  'the keys again while the first words are being worked out: it listens, and says so': async () => {
    const page = await openIsland(browser, base, { holds: ['ask_transcribe'] });
    await page.evaluate(speak);
    await page.waitForFunction(() => globalThis.__held().includes('ask_transcribe'));
    await page.evaluate(() => globalThis.__emit('ask://listen', { screen: false }));
    await page.evaluate(() => globalThis.__release('ask_transcribe', 'E_CANCELLED: stopped', true));
    await page.waitForTimeout(400);
    const title = await page.locator('.ask-title').innerText();
    if (!/Listening/.test(title)) throw new Error(`the microphone is on and the card says "${title}"`);
    await page.close();
  },
  // What the host has begun is the host's to stop: it is told in the same breath, not once the card has faded.
  'Esc while a paste is on its way: the host is told at once to let go of it': async () => {
    const page = await openIsland(browser, base, { ...requests['a double tap in an email'].scenario, holds: ['ask_paste'] });
    await page.evaluate(drive, { replies: { '-draft': draft } });
    await page.evaluate(tapTwice);
    await page.waitForFunction(() => globalThis.__held().includes('ask_paste'), null, { timeout: 15_000 });
    const told = await page.evaluate(() => {
      const from = globalThis.__calls.length;
      globalThis.dispatchEvent(new globalThis.KeyboardEvent('keydown', { key: 'Escape' }));
      return globalThis.__calls.slice(from).find((one) => one.cmd === 'ask_stop_acting')?.args ?? null;
    });
    const paste = await page.evaluate(() => globalThis.__calls.find((one) => one.cmd === 'ask_paste').args);
    if (!told) throw new Error('the host was not told: the reply is pasted all the same');
    if (!(told.upTo >= paste.act)) throw new Error(`told to stop up to ${told.upTo}, and the paste is ${paste.act}`);
    await page.close();
  },
  'Stop, and Close, while a file tool works: the host is told to stop the tool too': async () => {
    for (const button of ['.ask-actions .ask-cancel', '.ask-close']) {
      const page = await openIsland(browser, base, requests['a file tool asked for aloud'].scenario);
      await page.evaluate(drive, { replies: requests['a file tool asked for aloud'].replies, presses: '.ask-do' });
      await page.evaluate(speak);
      await page.waitForFunction(() => globalThis.__calls.some((one) => one.cmd === 'ask_step_tool'), null, { timeout: 15_000 });
      await page.waitForTimeout(200);
      await page.locator(button).first().click();
      const told = await page.evaluate(() => globalThis.__calls.filter((one) => one.cmd === 'ask_stop_acting').pop()?.args ?? null);
      const tool = await page.evaluate(() => globalThis.__calls.find((one) => one.cmd === 'ask_step_tool').args);
      if (!told?.tools || !(told.upTo >= tool.act)) throw new Error(`${button}: the tool goes on (${JSON.stringify(told)})`);
      await page.close();
    }
  },
  // After a double tap the email keeps the keyboard, so the island never sees the key itself.
  'Esc pressed in the email while the reply is written: the host passes it on, and it stops': async () => {
    const page = await openIsland(browser, base, requests['a double tap in an email'].scenario);
    await page.evaluate(tapTwice);
    await page.waitForFunction(() => globalThis.__pending().some((id) => id.includes('-draft')), null, { timeout: 15_000 });
    const hears = () => page.evaluate(() => globalThis.__calls.filter((one) => one.cmd === 'ask_hear_esc').pop()?.args.on ?? null);
    if ((await hears()) !== true) throw new Error('the host is not asked to listen for Esc');
    await page.evaluate(() => globalThis.__emit('ask://esc', null));
    await page.waitForTimeout(500);
    if (await page.locator('.ask-island').isVisible()) throw new Error('the island is still there');
    if (await page.evaluate(() => globalThis.__calls.some((one) => one.cmd === 'ask_paste'))) throw new Error('the reply was pasted');
    if ((await hears()) !== false) throw new Error('Esc is still taken from the other apps after it stopped');
    await page.close();
  },
  'a file tool told to stop while it works: nothing is written, and its window goes': async () => {
    const files = [{ name: 'A.pdf', path: '/docs/A.pdf', size: 1000 }, { name: 'B.pdf', path: '/docs/B.pdf', size: 1000 }];
    const page = await openQuick(browser, base, { answers: { quick_job: { tool: 'combine', files } }, holds: ['read_file_bytes'] });
    await page.waitForFunction(() => globalThis.__held().includes('read_file_bytes'), null, { timeout: 15_000 });
    await page.evaluate(() => globalThis.__emit('quick://stop', null));
    await page.waitForFunction(() => globalThis.__calls.some((one) => one.cmd === 'quick_close'), null, { timeout: 3000 }).catch(() => {
      throw new Error('its window is still open and the tool goes on');
    });
    if (await page.evaluate(() => globalThis.__calls.some((one) => one.cmd === 'batch_write'))) throw new Error('a file was written');
    await page.close();
  },
  "a file tool's window that waits for the person's choices stays: what they have filled in is theirs": async () => {
    const page = await openQuick(browser, base, { answers: { quick_job: { tool: 'watermark', files: [{ name: 'A.pdf', path: '/docs/A.pdf', size: 1000 }] } } });
    await page.locator('.quick-options').waitFor();
    await page.evaluate(() => globalThis.__emit('quick://stop', null));
    await page.waitForTimeout(400);
    if (await page.evaluate(() => globalThis.__calls.some((one) => one.cmd === 'quick_close'))) throw new Error('the window was closed over the person');
    await page.close();
  },
  "Esc while a button of ZOOD PDF is lit, about to be pressed: it is not": async () => {
    const page = await openEditor(browser, base, {});
    await page.getByRole('button', { name: 'Phone remote' }).first().waitFor();
    const lit = await page.evaluate(async () => {
      globalThis.__emit('ask://command', { request: 1, step: { id: 'phone-remote', label: 'Phone remote' }, mode: 'do' });
      await new Promise((ok) => globalThis.setTimeout(ok, 200));
      const there = globalThis.document.querySelector('.ask-spot') !== null;
      globalThis.__emit('ask://command-stop', null);
      return there;
    });
    if (!lit) throw new Error('the button was never lit: this case proves nothing');
    await page.waitForTimeout(1200);
    const answers = await page.evaluate(() => globalThis.__calls.filter((one) => one.cmd === 'ask_relay_reply').map((one) => one.args.answer));
    if (answers[0]?.ran !== false) throw new Error(`it ran: ${JSON.stringify(answers)}`);
    await page.close();
  },
  'Esc while a setting is about to be changed: it is not': async () => {
    const page = await openEditor(browser, base, {});
    const theme = () => page.evaluate(() => globalThis.document.documentElement.dataset.theme ?? '');
    const before = await theme();
    await page.evaluate(() => {
      globalThis.__emit('ask://command', { request: 2, step: { id: 'setting', setting: 'theme', value: 'dark', label: 'Dark' }, mode: 'do' });
      globalThis.setTimeout(() => globalThis.__emit('ask://command-stop', null), 700);
    });
    await page.waitForTimeout(3500);
    const answers = await page.evaluate(() => globalThis.__calls.filter((one) => one.cmd === 'ask_relay_reply').map((one) => one.args.answer));
    if ((await theme()) !== before || answers[0]?.ran !== false) throw new Error(`the look went from "${before}" to "${await theme()}": ${JSON.stringify(answers)}`);
    await page.close();
  },
};

const failed = [];
/** Runs `jobs`, a few at once: each has an island of its own. */
async function together(jobs, most = 8) {
  const queue = [...jobs];
  await Promise.all(Array.from({ length: most }, async () => { for (let job = queue.shift(); job; job = queue.shift()) await job(); }));
}

const chosen = Object.entries(requests).filter(([name]) => only.length === 0 || only.some((word) => name.includes(word)));
/** Every place of every request: its request, and the host call Esc comes at. */
const places = [];
await together(chosen.map(([name, request]) => async () => {
  try {
    const count = await toItsEnd(name, request);
    // The last one is what the request was for: begun before Esc, it is the host's to stop (`ask/still.rs`).
    for (let at = 1; at < count; at += 1) places.push({ name, request, at });
  } catch (error) {
    failed.push(name);
    console.error(`FAILED: ${error.message}`);
  }
}));
await together(places.map((place) => async () => {
  place.wrong = await stopped(place.request, place.at).catch((error) => `call ${place.at}: ${error.message}`);
}));
for (const [name] of chosen) {
  const mine = places.filter((place) => place.name === name);
  if (mine.length === 0) continue;
  const wrong = mine.filter((place) => place.wrong);
  if (wrong.length === 0) console.log(`ok: ${name}: stopped at each of its ${mine.length} steps, and nothing more was done`);
  else {
    failed.push(name);
    console.error(`FAILED: ${name}: ${wrong.length} of ${mine.length} places went on after Esc\n     ${wrong.map((place) => place.wrong).join('\n     ')}`);
  }
}

await together(
  Object.entries(moments)
    .filter(([name]) => only.length === 0 || only.some((word) => name.includes(word)))
    .map(([name, run]) => async () => {
      try {
        await run();
        console.log(`ok: ${name}`);
      } catch (error) {
        failed.push(name);
        console.error(`FAILED: ${name}: ${error.message}`);
      }
    }),
);

await browser.close();
close();
if (failed.length) {
  console.error(`ask-stop: ${failed.length} failed`);
  process.exit(1);
}
console.log('ask-stop: all passed');
