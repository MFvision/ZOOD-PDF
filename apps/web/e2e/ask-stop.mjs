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
import { describe, launch, openIsland, serveDist } from './askHost.mjs';

const only = process.argv.slice(2).filter((word) => !word.includes('/'));
const { base, close } = await serveDist();
const browser = await launch();

/** What may still be asked of the host once the person has stopped: the request let go of, and the island taken away. */
const LETS_GO = new Set(['ask_hide', 'ask_stop_acting', 'ask_tool_drop', 'ai_cancel', 'ask_guide_end', 'ask_command_stop', 'ask_island_aside', 'ask_resize', 'ui_log', 'speech_engine', 'speech_stop']);
/** Watching the person's clicks may be turned off, never on. */
const letsGo = (one) => LETS_GO.has(one.cmd) || one.cmd.startsWith('plugin:') || (one.cmd === 'ask_watch_clicks' && one.args.on === false);

const email = { app: 'Outlook', title: 'RE: Contract', lines: ['Dear Mohammed,', 'Can you send the contract by Thursday?', 'Regards, Sara'] };
/** The window's picture cannot be read: the reading itself (seconds of it) is `ask-tap.mjs`'s to prove. */
const unread = { ask_window_png: null };
const written = 'Hello Sara, you will have it by Thursday.';
const draft = JSON.stringify({ kind: 'reply', say: 'Replying to Sara.', text: written, ideas: [] });

const tapTwice = () => globalThis.__emit('ask://tap', { kind: 'draft', screen: true, app: 'Outlook', title: 'RE: Contract' });

/**
 * `scenario`: the host (`askHost.mjs`). `begins`: how the person asks, `words` typed unless said.
 * `replies`: what the model answers, by the end of the call's id. `presses`: the button the person
 * presses when it is there. `does`: the host call the request is for: the run up to it is swept.
 */
const requests = {
  'a double tap in an email': { scenario: { window: email, answers: unread }, begins: tapTwice, replies: { '-draft': draft }, does: 'ask_paste' },
};

/** Presses the buttons and gives the model's replies as they are waited for, from inside the page. */
const drive = ({ replies, presses }) => {
  globalThis.setInterval(() => {
    for (const id of globalThis.__pending()) {
      const end = Object.keys(replies ?? {}).find((one) => id.endsWith(one));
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
    return `Esc while ${cmd} (call ${at}) was waited for, and then: ${after.map((one) => `${one.cmd} ${JSON.stringify(one.args ?? {}).slice(0, 90)}`).join(', ') || 'nothing'}${card}`;
  } finally {
    await page.close();
  }
}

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

await browser.close();
close();
if (failed.length) {
  console.error(`ask-stop: ${failed.length} failed`);
  process.exit(1);
}
console.log('ask-stop: all passed');
