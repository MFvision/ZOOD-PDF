// A working day in the web build: the app starting, files opened, scrolled and
// closed again, several tabs open together, and an unsaved file left alone
// while autosave runs. web.mjs times the steps of one file; this one is about
// what stays behind and what goes on when nobody is doing anything.
//
//   LANG=C.UTF-8 node scripts/bench/day.mjs <files-dir> [--runs 3] [--port 4418] [--out day.jsonl]
//                                           [--parts start,one,tabs,autosave] [--file scan-100.pdf]
//
// Each run of each part is one JSON line (scripts/bench/make-files.mjs writes
// the files), in a fresh browser:
//   start     startColdMs / startWarmMs   from asking for the page to the home screen painted,
//             nothing kept, and then again with the browser's own cache
//   one       open --file, wheel through it, close its tab:
//             firstPageMs, frames (how long each frame of the wheel took: middle, 95th of a
//             hundred, longest, and how many took over 50 ms), and the renderer's memory
//             before, open, scrolled, closed, and opened again
//   tabs      five files in five tabs, then round them twice: switchMs is from pressing a tab
//             to a page of that file on screen (the middle one and the slowest)
//   autosave  one page of --file deleted and left unsaved for two autosaves: cpuMs is the
//             processor time the renderer used in the second minute, peakMb the most memory
// Memory and processor time are read from /proc, so Linux only.
/* global document, requestAnimationFrame */
import { appendFileSync, readFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { basename, join } from 'node:path';
import { BENCH_FILES } from './make-files.mjs';
import { chromium, memory, serve, sleep } from './web-lib.mjs';

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? fallback : args[at + 1];
};
const dir = args[0];
if (!dir || dir.startsWith('--')) {
  console.error('usage: node scripts/bench/day.mjs <files-dir> [--runs 3] [--port 4418] [--out day.jsonl] [--parts start,one,tabs,autosave] [--file scan-100.pdf]');
  process.exit(2);
}
const RUNS = Number(flag('runs', 3));
const PORT = Number(flag('port', 4418));
const OUT = flag('out', '');
const PARTS = flag('parts', 'start,one,tabs,autosave').split(',');
const FILE = flag('file', 'scan-100.pdf');
const TABS = ['text-10.pdf', 'text-100.pdf', 'text-500.pdf', 'scan-100.pdf', 'text-2000.pdf'];
const pagesOf = (name) => BENCH_FILES.find((file) => file.name === name).pages;
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

async function begin(browser, settings = {}) {
  const context = await browser.newContext({ viewport: { width: 1400, height: 1000 }, locale: 'en-US', acceptDownloads: true, serviceWorkers: 'block', baseURL: `http://127.0.0.1:${PORT}` });
  const page = await context.newPage();
  page.setDefaultTimeout(120_000);
  await page.addInitScript((kept) => {
    localStorage.setItem('warraq.fontLibrary', JSON.stringify({ allowed: false }));
    localStorage.setItem('zood.settings', JSON.stringify({ hiddenHomeSections: [], ...kept }));
    localStorage.setItem('warraq.preferences', JSON.stringify({ lang: 'en', theme: 'system' }));
  }, settings);
  const cdp = await context.newCDPSession(page);
  await cdp.send('Performance.enable');
  const browserCdp = await browser.newBrowserCDPSession();
  return { page, read: async () => Math.round((await memory(page, cdp, browserCdp)).rendererRssMb) };
}

/** From asking for the page to two frames after its file input is there. */
async function start(page) {
  const asked = Date.now();
  await page.goto('/', { waitUntil: 'commit' });
  await page.locator('input[type="file"]').first().waitFor({ state: 'attached' });
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  return Date.now() - asked;
}

/** Until the view shows a drawn page of a file of `pages` pages. Looked at every frame, inside the page. */
const shown = (page, pages) =>
  page.evaluate(async (count) => {
    for (const until = Date.now() + 60_000; Date.now() < until; ) {
      const container = document.querySelector('embedpdf-container');
      const registry = await container?.registry;
      const active = registry?.getPlugin('document-manager')?.provides?.().getActiveDocument();
      const drawn = () => [...container.shadowRoot.querySelectorAll('img')].some((image) => image.naturalWidth > 100 && image.getBoundingClientRect().width > 300);
      if (active?.pages.length === count && drawn()) return;
      await new Promise((done) => requestAnimationFrame(done));
    }
    throw new Error(`no page of a file of ${count} pages was drawn in a minute`);
  }, pages);

async function open(page, name) {
  const asked = Date.now();
  await page.locator('input[type="file"]').first().setInputFiles(join(dir, name));
  await shown(page, pagesOf(name));
  return Date.now() - asked;
}

/** Four seconds of the wheel over the page, and how long each frame of it took. */
async function wheel(page) {
  await page.mouse.move(600, 600);
  await page.evaluate(() => {
    const times = [];
    let last = performance.now();
    globalThis.benchFrames = times;
    const tick = (now) => {
      times.push(now - last);
      last = now;
      if (globalThis.benchFrames === times) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  for (let turn = 0; turn < 80; turn += 1) {
    await page.mouse.wheel(0, 240);
    await sleep(50);
  }
  const times = await page.evaluate(() => {
    const taken = globalThis.benchFrames.slice(1);
    globalThis.benchFrames = null;
    return taken;
  });
  const sorted = [...times].sort((a, b) => a - b);
  const at = (part) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * part))]);
  return { count: times.length, middleMs: at(0.5), p95Ms: at(0.95), longestMs: at(1), over50Ms: times.filter((time) => time > 50).length };
}

const parts = {
  async start(browser) {
    const { page, read } = await begin(browser);
    const startColdMs = await start(page);
    await sleep(3000);
    const idleMb = await read();
    const startWarmMs = await start(page);
    return { startColdMs, startWarmMs, idleMb };
  },

  async one(browser) {
    const { page, read } = await begin(browser);
    await start(page);
    await sleep(3000);
    const beforeMb = await read();
    const firstPageMs = await open(page, FILE);
    await sleep(2000);
    const openMb = await read();
    const frames = await wheel(page);
    const scrolledMb = await read();
    await page.getByRole('button', { name: `Close ${FILE}` }).click();
    await page.locator('embedpdf-container').waitFor({ state: 'detached' });
    await sleep(4000);
    const closedMb = await read();
    const againMs = await open(page, FILE);
    await sleep(2000);
    return { file: FILE, firstPageMs, frames, beforeMb, openMb, scrolledMb, closedMb, againMs, againMb: await read() };
  },

  async tabs(browser) {
    const { page, read } = await begin(browser);
    await start(page);
    const openMs = [];
    for (const name of TABS) openMs.push(await open(page, name));
    await sleep(2000);
    const openMb = await read();
    const switches = [];
    for (const name of [...TABS, ...TABS]) {
      const asked = Date.now();
      await page.locator(`.tab-name[title="${name}"]`).click();
      await shown(page, pagesOf(name));
      switches.push(Date.now() - asked);
    }
    await sleep(2000);
    const switchedMb = await read();
    for (const name of TABS) {
      await page.getByRole('button', { name: `Close ${name}` }).click();
      await page.getByRole('button', { name: `Close ${name}` }).waitFor({ state: 'detached' });
    }
    await sleep(4000);
    return { openMs, openMb, switchMs: median(switches), slowestSwitchMs: Math.max(...switches), switches, switchedMb, closedMb: await read() };
  },

  async autosave(browser) {
    const { page, read } = await begin(browser, { autosave: true, autosaveMinutes: 1 });
    await start(page);
    await open(page, FILE);
    const pane = page.locator('.pane-end');
    await pane.locator('.tool-card', { hasText: 'Organize pages' }).first().click();
    const grid = page.getByRole('listbox', { name: 'Pages' });
    await grid.getByRole('option', { name: 'Page 2', exact: true }).click();
    await pane.getByRole('button', { name: 'Delete', exact: true }).click();
    await pane.getByRole('button', { name: 'Done', exact: true }).click();
    await shown(page, pagesOf(FILE) - 1);
    // The first autosave after the change keeps the copy; the ones after it have nothing new to keep.
    await sleep(65_000);
    const { processInfo } = await (await browser.newBrowserCDPSession()).send('SystemInfo.getProcessInfo');
    const kb = (id, what) => Number(new RegExp(`${what}:\\s+(\\d+)`).exec(readFileSync(`/proc/${id}/status`, 'utf8'))?.[1] ?? 0);
    const { id } = processInfo.filter((one) => one.type === 'renderer').sort((a, b) => kb(b.id, 'VmRSS') - kb(a.id, 'VmRSS'))[0];
    // utime and stime, in hundredths of a second.
    const cpu = () => {
      const fields = readFileSync(`/proc/${id}/stat`, 'utf8').split(') ')[1].split(' ');
      return (Number(fields[11]) + Number(fields[12])) * 10;
    };
    const before = cpu();
    let peakMb = 0;
    for (let tick = 0; tick < 600; tick += 1) {
      peakMb = Math.max(peakMb, Math.round(kb(id, 'VmRSS') / 1024));
      await sleep(100);
    }
    return { file: FILE, cpuMs: cpu() - before, peakMb, restMb: await read() };
  },
};

const server = await serve(PORT);
try {
  for (const part of PARTS) {
    for (let run = 1; run <= RUNS; run += 1) {
      const load = loadavg()[0];
      const browser = await chromium.launch({ channel: 'chrome', headless: true });
      let result;
      try {
        result = await parts[part](browser);
      } catch (error) {
        result = { error: String(error?.message ?? error).split('\n')[0].slice(0, 200) };
      } finally {
        await browser.close();
      }
      const line = JSON.stringify({ part, run, load, files: basename(dir), ...result });
      console.log(line);
      if (OUT) appendFileSync(OUT, `${line}\n`);
    }
  }
} finally {
  server.kill();
}
