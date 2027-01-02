// The desktop host stood in for, for the scripts that draw Ask ZOOD's island with the real interface
// (`ask-list.mjs`, `ask-island.mjs`). The model's replies are given by the test, one call at a time,
// so each case is the same every run.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { chromium } from '@playwright/test';

// The built desktop interface: `dist` after `vite build --mode tauri`, or the folder `ASK_DIST`
// names (`e2e/ask.mjs` builds into one of its own, so the web build in `dist` is left as it is).
const dist = process.env.ASK_DIST ? `${resolve(process.env.ASK_DIST)}/` : new URL('../dist/', import.meta.url).pathname;

/** The browser the scripts drive: the one `CHROMIUM` names, or the Google Chrome on the machine, as the click-through suite uses. */
export const launch = () => chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : { channel: 'chrome' });
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };

/** Serves the built interface (`vite build --mode tauri`); returns its address and what closes it. */
export async function serveDist() {
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    try {
      const body = await readFile(join(dist, path === '/' ? 'index.html' : path));
      res.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

/**
 * The desktop host, in the page. A call to the model waits until the test answers it (`__reply`),
 * and is ended by `ai_cancel` as the engine ends it, unless the scenario says the model is stuck.
 * `scenario.holds` names commands that wait for the test too (`__release`). `scenario.window` is the
 * window the person was in (its app, its title and the lines its picture shows, from the right when
 * `rtl`; or `png`, a picture taken beforehand, in base64), `scenario.files`
 * the files selected, `scenario.words` what the ear hears, `scenario.storage` what Settings keeps,
 * `scenario.label` the window this page is (the island unless said), `scenario.notch` the screen's
 * notch, as on a MacBook that has one, `scenario.struck` the models this computer could not carry
 * (the list of one host for every window of the script, where `oneHost` made it so),
 * `scenario.answers` what a host command answers, by its name, `scenario.refuses` the error it gives, `scenario.ours` that ZOOD PDF itself
 * was in front, `scenario.screen` that a picture of the screen was taken. `scenario.pauseAt` holds the host call of that number, counted from the first one
 * after `__arm()`, until `__resume()`: what a slow computer would do there (`ask-stop.mjs`).
 */
export function host(scenario) {
  const callbacks = new Map();
  const listeners = [];
  const pending = new Map();
  const held = [];
  let next = 1;
  let ticket = 40;
  globalThis.__calls = [];
  globalThis.__saved = [];
  globalThis.__emit = (event, payload) => {
    for (const one of listeners) if (one.event === event) callbacks.get(one.handler)?.({ event, payload });
  };
  const find = (suffix) => [...pending.keys()].find((id) => id.endsWith(suffix) || id.includes(suffix)) ?? null;
  globalThis.__pending = () => [...pending.keys()];
  globalThis.__request = (suffix) => pending.get(find(suffix))?.request ?? null;
  globalThis.__tokens = (suffix, text) => {
    const id = find(suffix);
    if (id) globalThis.__emit('warraq://ai-token', { id, text });
    return id;
  };
  globalThis.__reply = (suffix, text, more) => {
    const id = find(suffix);
    if (!id) return null;
    const one = pending.get(id);
    pending.delete(id);
    one.resolve({ text, cutOff: false, timedOut: false, tokens: 40, ms: 900, ...(more ?? {}) });
    return id;
  };
  globalThis.__fail = (suffix, message) => {
    const id = find(suffix);
    if (!id) return null;
    const one = pending.get(id);
    pending.delete(id);
    one.reject(message);
    return id;
  };
  globalThis.__held = () => held.map((one) => one.cmd);
  globalThis.__release = (cmd, value, fails) => {
    const at = held.findIndex((one) => one.cmd === cmd);
    if (at < 0) return false;
    const [one] = held.splice(at, 1);
    if (fails) one.reject(value);
    else one.resolve(value);
    return true;
  };
  globalThis.__ticket = () => ticket;
  // Counted: the calls that make up a request, not the page's own housekeeping.
  const housekeeping = (cmd) => cmd.startsWith('plugin:') || ['ask_resize', 'ui_log', 'ask_notch', 'ask_window_ready', 'ask_hear_esc', 'ask_stop_acting'].includes(cmd);
  let armed = false;
  const counted = [];
  let resume = null;
  globalThis.__arm = () => void (armed = true);
  globalThis.__counted = () => counted;
  globalThis.__paused = null;
  globalThis.__resume = () => {
    resume?.();
    resume = null;
  };
  // What Settings keeps for the person, set before the island reads it.
  for (const [key, value] of Object.entries(scenario.storage ?? {})) localStorage.setItem(key, JSON.stringify(value));
  /** The window the person tapped in (`scenario.window`), drawn as a picture: what the host's capture would take. */
  async function windowPicture() {
    // A picture taken beforehand, handed over as the host's capture would be.
    if (scenario.window.png) return Uint8Array.from(atob(scenario.window.png), (c) => c.charCodeAt(0)).buffer;
    const canvas = new globalThis.OffscreenCanvas(1100, 420);
    const g = canvas.getContext('2d');
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, 1100, 420);
    g.fillStyle = '#111111';
    // In the faces the app ships (Inter, and Cairo for Arabic): the picture is the same on every machine, whatever fonts it has.
    const words = scenario.window.lines.join(' ');
    await Promise.all([globalThis.document.fonts.load('30px Inter', words), globalThis.document.fonts.load('30px Cairo', words)]).catch(() => []);
    g.font = '30px Inter, Cairo, Arial, sans-serif';
    g.direction = scenario.window.rtl ? 'rtl' : 'ltr';
    g.textAlign = scenario.window.rtl ? 'right' : 'left';
    scenario.window.lines.forEach((line, k) => g.fillText(line, scenario.window.rtl ? 1060 : 40, 70 + k * 56));
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    return await blob.arrayBuffer();
  }
  const wallet = {
    v: 2,
    profiles: [{ id: 'p1', name: 'Me', details: scenario.details ?? {}, addresses: [], banks: [], custom: [] }],
    memory: [],
    memoryOn: true,
    memoryToCloud: false,
    labels: {},
  };
  // The models downloaded here: the two that plan and answer, and the ear. Not the small decider, so
  // every request is read by the planner the test answers for.
  const ready = scenario.ready ?? ['qwen3.5-4b', 'qwen3.5-2b', 'qwen3-asr-1.7b'];
  const struck = [...(scenario.struck ?? [])];
  globalThis.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: scenario.label ?? 'ask' } },
    transformCallback(callback) {
      const id = next++;
      callbacks.set(id, callback);
      return id;
    },
    unregisterCallback(id) {
      callbacks.delete(id);
    },
    async invoke(cmd, args, options) {
      globalThis.__calls.push({ cmd, args: args instanceof Uint8Array ? { bytes: args.length } : args });
      if (armed && !housekeeping(cmd)) {
        counted.push(cmd);
        if (counted.length === scenario.pauseAt) {
          globalThis.__paused = cmd;
          await new Promise((ok) => (resume = ok));
        }
      }
      if (scenario.refuses && cmd in scenario.refuses) throw scenario.refuses[cmd];
      if (scenario.answers && cmd in scenario.answers) return structuredClone(scenario.answers[cmd]);
      if ((scenario.holds ?? []).includes(cmd)) return new Promise((resolve, reject) => held.push({ cmd, resolve, reject }));
      switch (cmd) {
        case 'plugin:event|listen':
          listeners.push({ event: args.event, handler: args.handler });
          return listeners.length;
        case 'plugin:event|unlisten':
          return null;
        case 'ai_memory_bytes':
          return (scenario.memoryGiB ?? 16) * 1024 ** 3;
        case 'ai_model_status':
          return { state: ready.includes(args.id) ? 'ready' : 'missing' };
        case 'ai_struck':
          return globalThis.__hostStruck ? await globalThis.__hostStruck() : [...struck];
        case 'ai_forgive':
          if (globalThis.__hostForgive) await globalThis.__hostForgive(args.model);
          else struck.splice(0, struck.length, ...struck.filter((id) => id !== args.model));
          return null;
        case 'ask_notch':
          return scenario.notch ?? null;
        case 'ask_moment':
          return {
            files: scenario.files ?? [],
            screen: scenario.screen === true,
            app: scenario.window?.app ?? '',
            title: scenario.window?.title ?? '',
            readable: Boolean(scenario.window),
            ours: scenario.ours === true,
          };
        case 'ask_file_sizes':
          // `sizes`: how big each file chosen is, by its name; one that is not there cannot be read.
          return (scenario.files ?? []).map((path) => path.split(/[\\/]/).pop()).map((name) => ({ name, bytes: (scenario.sizes ?? {})[name] ?? null }));
        case 'ask_window_png':
          return scenario.window ? await windowPicture() : null;
        case 'profile_get':
          return JSON.stringify(wallet);
        case 'ask_transcribe':
          // `heard`: what it hears when held to a language, by the languages sent ("ar", "ar,en").
          return scenario.heard?.[(args.langs ?? []).join()] ?? scenario.words ?? '';
        case 'ask_point_last':
          return scenario.point ?? null;
        case 'ask_think':
          return new Promise((resolve, reject) => pending.set(args.request.id, { resolve, reject, request: args.request }));
        case 'ai_cancel': {
          const one = pending.get(args.id);
          if (one && !scenario.stuck) {
            pending.delete(args.id);
            one.reject('E_CANCELLED: stopped');
          }
          return null;
        }
        case 'ask_step_tool': {
          const count = args.files ? args.files.length : (scenario.files ?? []).length;
          if (count === 0) throw 'E_ASK: no files were selected';
          ticket += 1;
          return { ticket, count };
        }
        case 'ask_made_check': {
          const name = args.path.split(/[\\/]/).pop();
          return { name, exists: true, bytes: 48_213, opens: true, why: '', ...((scenario.made ?? {})[name] ?? {}) };
        }
        case 'ask_made_open':
          if ((scenario.gone ?? []).includes(args.path.split(/[\\/]/).pop())) throw 'E_ASK: that file is not there any more';
          return null;
        case 'ask_save_deck': {
          const name = decodeURIComponent(options.headers['x-warraq-name']);
          const kind = options.headers['x-warraq-kind'];
          let binary = '';
          for (const byte of args) binary += String.fromCharCode(byte);
          globalThis.__saved.push({ name, kind, open: options.headers['x-warraq-open'], base64: btoa(binary) });
          return `/Users/me/Documents/ZOOD PDF/${name}.${kind}`;
        }
        case 'ask_web_search':
          if (scenario.offline) throw 'E_NET: no connection';
          return scenario.hits ?? [];
        case 'ask_web_read':
          return (scenario.pages ?? {})[args.url] ?? { url: args.url, title: '', text: '' };
        default:
          return null;
      }
    },
  };
}

/**
 * One host for several windows, as the app has: its pages share what Settings keeps (a choice in
 * one reaches the others as it does in the app) and the host's list of the models this computer
 * could not carry (`struck`), which `ai_forgive` from any window shortens for all. Pass `context`
 * to `openEditor` and `openIsland`; `out` is the list as it stands.
 */
export async function oneHost(browser, struck, { locale = 'en-US' } = {}) {
  const context = await browser.newContext({ locale });
  const out = [...struck];
  await context.exposeFunction('__hostStruck', () => [...out]);
  await context.exposeFunction('__hostForgive', (model) => void out.splice(0, out.length, ...out.filter((id) => id !== model)));
  return { context, out };
}

/** A window of the script's own, or one more window of a host that several share (`oneHost`). */
async function newWindow(browser, context, width, height, locale) {
  if (!context) return browser.newPage({ viewport: { width, height }, locale });
  const page = await context.newPage();
  await page.setViewportSize({ width, height });
  return page;
}

/**
 * The editor's own window with that host, as on a Mac (Ask ZOOD is in the desktop app on a Mac or
 * Windows only), once it listens for the island.
 */
export async function openEditor(browser, base, scenario, { locale = 'en-US', width = 1180, height = 860, context = null } = {}) {
  const page = await newWindow(browser, context, width, height, locale);
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await page.addInitScript(() => Object.defineProperty(globalThis.navigator, 'platform', { get: () => 'MacIntel' }));
  await page.addInitScript(host, { ...scenario, label: 'main' });
  await page.goto(`${base}/index.html`);
  await page.waitForFunction(() => globalThis.__calls.some((c) => c.cmd === 'plugin:event|listen' && c.args.event === 'ask://command'));
  return page;
}

/** The island's page with that host, once it listens. `clock`: its time is the test's to move. */
export async function openIsland(browser, base, scenario, { clock = false, locale = 'en-US', height = 720, context = null } = {}) {
  const page = await newWindow(browser, context, 460, height, locale);
  page.on('pageerror', (e) => console.error('page error:', e.message));
  if (clock) await page.clock.install();
  await page.addInitScript(host, scenario);
  await page.goto(`${base}/index.html?ask=1`);
  // The tap is the last thing it listens for: sent before that, on a busy computer, it was lost and the test waited for nothing.
  await page.waitForFunction(() => ['ask://listen', 'ask://tap'].every((event) => globalThis.__calls.some((c) => c.cmd === 'plugin:event|listen' && c.args.event === event)));
  return page;
}

/** A quick tool's window with that host (`scenario.answers.quick_job` is its work), as Ask ZOOD has it opened for a step. */
export async function openQuick(browser, base, scenario, { locale = 'en-US' } = {}) {
  const page = await newWindow(browser, null, 680, 620, locale);
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await page.addInitScript(host, { ...scenario, label: 'quick-1' });
  await page.goto(`${base}/index.html?quick=1`);
  await page.waitForFunction(() => globalThis.__calls.some((c) => c.cmd === 'quick_job'));
  return page;
}

/** A typed request, as the keys open the box for it. */
export async function type(page, words) {
  await page.evaluate(() => globalThis.__emit('ask://tap', { kind: 'type', screen: false }));
  await page.locator('.ask-type textarea').fill(words);
  await page.locator('.ask-type textarea').press('Enter');
}

/** A spoken request: the keys held, then let go; the host's ear gives `scenario.words`. */
export async function say(page) {
  await page.evaluate(() => globalThis.__emit('ask://listen', { screen: false }));
  await page.evaluate(() => globalThis.__emit('ask://level', 0.8));
  await page.evaluate(() => globalThis.__emit('ask://heard', { seconds: 1.8, short: false }));
}

/** What the card says and what the island asked of the host, for a case that did not go as written. */
export async function describe(page) {
  const card = await page.locator('.ask-island').innerText().catch(() => '(no card)');
  const seen = await page.evaluate(() => ({
    pending: globalThis.__pending(),
    calls: globalThis.__calls.map((one) => one.cmd).filter((cmd) => !cmd.startsWith('plugin:') && cmd !== 'ask_resize' && cmd !== 'ai_model_status' && cmd !== 'ai_memory_bytes'),
  }));
  return `the card: ${card.replace(/\n+/g, ' | ')}\nwaiting model calls: ${seen.pending.join(', ') || 'none'}\nhost calls: ${seen.calls.join(', ')}`;
}

/** Waits for a call to the model whose id holds `suffix` ("-plan", "-answer", "-web", "-pick", "-think"). */
export async function thinks(page, suffix) {
  try {
    await page.waitForFunction((s) => globalThis.__pending().some((id) => id.includes(s)), suffix, { timeout: 15_000 });
  } catch {
    throw new Error(`the model was never asked for ${suffix}\n${await describe(page)}`);
  }
}

/** Answers that call as the model would. */
export async function reply(page, suffix, text, more) {
  await thinks(page, suffix);
  const id = await page.evaluate(([s, t, m]) => globalThis.__reply(s, t, m), [suffix, text, more ?? null]);
  if (!id) throw new Error(`no model call ${suffix} to answer`);
}

/** What that call asked. */
export const asked = (page, suffix) => page.evaluate((s) => globalThis.__request(s), suffix);
/** The arguments of every call of a host command so far. */
export const called = (page, cmd) => page.evaluate((c) => globalThis.__calls.filter((one) => one.cmd === c).map((one) => one.args), cmd);
/** Waits until a host command has been called. */
export async function calls(page, cmd) {
  try {
    await page.waitForFunction((c) => globalThis.__calls.some((one) => one.cmd === c), cmd, { timeout: 15_000 });
  } catch {
    throw new Error(`the host was never asked for ${cmd}\n${await describe(page)}`);
  }
}
/** A planner's reply. */
export const plan = (list) => JSON.stringify({ steps: list });
export const check = (truth, what) => {
  if (!truth) throw new Error(what);
};
