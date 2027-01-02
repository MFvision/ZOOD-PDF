import { chromium } from '@playwright/test';
import type { Browser, Page, TestInfo } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

/**
 * The same specs, in the installed Windows app (`installed.config.ts`).
 *
 * The browser the specs run in everywhere else shares the interface with the
 * desktop app and not the engine: there the work is done by the engine built
 * into the app, with PDFium, and a repair can be right in one and missing in
 * the other (found on 2027-01-01). So `ZOOD_APP`, the path of an installed
 * `warraq-desktop.exe`, puts that app behind `page`: started anew for every
 * test, with nothing kept from the one before.
 *
 * Nothing in the app is changed for it. Playwright reaches the app's page
 * through a port that WebView2 opens when the machine's own policy says so
 * (`scripts/ci/last-test/`), and the windows in which Windows asks where to
 * save or what to open are real: `installed.ps1` writes the name in them and
 * presses their button. A person's own computer must never run this: it
 * empties the app's data.
 */
export const INSTALLED = process.env.ZOOD_APP;
const PORT = Number(process.env.ZOOD_APP_PORT ?? 9333);
const HOME = 'http://tauri.localhost';
/** The app's own commands and its page: not "leaving the app". */
export const ownAddress = (url: string) => url.startsWith(`${HOME}/`) || url.startsWith('http://ipc.localhost/') || url.startsWith('http://asset.localhost/');

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function until<T>(what: string, ask: () => T | Promise<T>, ms: number, every = 200): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const answer = await ask();
    if (answer) return answer;
    if (Date.now() > end) throw new Error(`waited ${ms / 1000} s for ${what}`);
    await pause(every);
  }
}

/* ------------------------------------------------ Windows' file windows */

let child: ChildProcessWithoutNullStreams | null = null;
const waiting: ((line: string) => void)[] = [];

async function hands(request: string): Promise<string> {
  if (!child) {
    child = spawn('pwsh', ['-NoProfile', '-NonInteractive', '-File', fileURLToPath(new URL('installed.ps1', import.meta.url))]);
    createInterface({ input: child.stdout }).on('line', (line) => waiting.shift()?.(line));
    child.stderr.on('data', (words) => console.log(`installed.ps1: ${String(words).trim()}`));
    await new Promise<void>((done) => waiting.push(() => done()));
  }
  const answer = await new Promise<string>((done) => {
    waiting.push(done);
    child?.stdin.write(`${request}\n`);
  });
  if (!answer.startsWith('ok')) throw new Error(`installed.ps1, ${request}: ${answer}`);
  return answer.slice(3);
}

/** Keys pressed on the keyboard itself: an opened list is a window of Windows', which the page's own keys do not reach. */
export async function pressKeys(keys: string): Promise<void> {
  console.log(`keys ${keys} to ${await hands(`keys ${keys}`)}`);
}

/** A click of the mouse itself, for a window that is not the page's. */
export const pressAt = (x: number, y: number) => hands(`press ${x} ${y}`);

/** What is in the name's box of the file window that is open, or null. */
async function panel(): Promise<string | null> {
  const said = await hands('panel');
  return said === 'none' ? null : said.slice(said.indexOf('|') + 1);
}

/** A file the app wrote, in the shape of the browser's download the specs wait for. */
class Written {
  constructor(private readonly at: string, private readonly name: string) {}
  suggestedFilename = () => this.name;
  path = async () => this.at;
  failure = async () => null;
  saveAs = async (to: string) => {
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(this.at, to);
  };
}

/* --------------------------------------------------------------- the app */

interface App {
  browser: Browser;
  page: Page;
  folder: string;
  /** Files the app was given or wrote, which a Save writes over without asking. */
  known: Set<string>;
}
let app: App | null = null;

/** The window's own close button, as a person closes the app, and then whatever of it still runs. */
export async function end(): Promise<void> {
  await hands('close');
  await pause(4000);
  if (execFileSync('tasklist', ['/FI', 'IMAGENAME eq warraq-desktop.exe'], { encoding: 'utf8' }).includes('warraq-desktop')) console.log('4 s after its window was closed the app still runs; it is ended');
  await app?.browser.close().catch(() => undefined);
  stop();
  await pause(1500);
}

const runs = () => execFileSync('tasklist', ['/FI', 'IMAGENAME eq warraq-desktop.exe'], { encoding: 'utf8' }).includes('warraq-desktop');

/**
 * Ends the app in one of the ways it ends for a person: by Task Manager (or a
 * crash), by the window's X, by Windows signing out or restarting, or by Quit
 * in its own menu. What does not end by itself is ended, as Windows does
 * with a program that is still there five seconds later.
 */
export async function ended(way: 'Task Manager' | 'the X' | 'sign-out' | 'Quit'): Promise<string> {
  let said = '';
  if (way === 'the X') await hands('close');
  if (way === 'sign-out') said = `, told to ${await hands('signout')} windows`;
  if (way === 'Quit') {
    // Out of Settings first, which lies over the menu.
    await app!.page.keyboard.press('Escape');
    await pause(500);
    await app!.page.getByRole('menubar').getByRole('menuitem', { name: 'ZOOD PDF' }).click();
    await app!.page.getByRole('menuitem', { name: /^Quit/ }).click().catch(() => undefined);
  }
  if (way !== 'Task Manager') await pause(5000);
  said += runs() ? ', still running and ended' : ', gone by itself';
  stop();
  await app?.browser.close().catch(() => undefined);
  await pause(2500);
  return `${way}${said}`;
}

function stop(): void {
  try {
    execFileSync('taskkill', ['/F', '/T', '/IM', 'warraq-desktop.exe'], { stdio: 'ignore' });
  } catch {
    /* it did not run */
  }
}

async function empty(): Promise<void> {
  for (const root of [process.env.APPDATA, process.env.LOCALAPPDATA]) {
    if (!root) continue;
    await until('the app to let go of its data', () => {
      try {
        rmSync(join(root, 'app.warraq.desktop'), { recursive: true, force: true });
        return true;
      } catch {
        return false;
      }
    }, 20_000);
  }
  // Its signatures' key, My details and sign-ins are in Windows' own store.
  const kept = execFileSync('cmdkey', ['/list'], { encoding: 'utf8' });
  for (const [, name] of kept.matchAll(/target=(\S*app\.warraq\.desktop\S*)/g)) execFileSync('cmdkey', [`/delete:${name}`], { stdio: 'ignore' });
}

export function launch(files: string[], log: string): void {
  spawn(INSTALLED!, files, { detached: true, stdio: 'ignore', env: { ...process.env, WARRAQ_DEBUG: '1', WARRAQ_DEBUG_LOG: log } }).unref();
}

/**
 * Starts the app and puts Playwright on its main window. `fresh`: with its
 * data emptied first; otherwise as it was left (the update test).
 */
export async function begin(info: TestInfo, fresh = true, finer?: number): Promise<App> {
  // Only a machine that is thrown away afterwards: the app's data is emptied.
  if (!process.env.GITHUB_ACTIONS) throw new Error('the installed app is tried on a GitHub machine only');
  if (fresh) {
    stop();
    await empty();
  }
  launch([], info.outputPath('app.log'));
  return attach(info, finer);
}

/** Puts Playwright on the main window of the app that runs. `finer`: dots for each point, where a spec asks for its own. */
export async function attach(_info: TestInfo, finer?: number): Promise<App> {
  const folder = mkdtempSync(join(tmpdir(), 'zood-app-'));
  const browser = await until('the app to answer', () => chromium.connectOverCDP(`http://127.0.0.1:${PORT}`).catch(() => null), 60_000);
  const page = await until('the main window', async () => {
    const all = browser.contexts().flatMap((one) => one.pages()).filter((one) => one.url() === `${HOME}/`);
    if (all.length < 2) return all[0];
    // Two starts at once once made two main windows, one of them empty (row L176, `installed-together.spec.ts`).
    console.log(`${all.length} main windows are open; the one with tabs in it is looked at`);
    for (const one of all) if (await one.getByRole('tab').count()) return one;
    return all[0];
  }, 30_000);
  // The dots of the screen it is really on, or those a spec asks for: with a
  // size of its own Playwright draws at 100 % unless told otherwise, and then
  // the specs "at 200%", and all of them on a screen at 175 %, were at 100 %.
  const dots = finer ?? (await page.evaluate(() => devicePixelRatio));
  const view = await page.context().newCDPSession(page);
  const resize = page.setViewportSize.bind(page);
  page.setViewportSize = async (size) => {
    await resize(size);
    await view.send('Emulation.setDeviceMetricsOverride', { ...size, deviceScaleFactor: dots, mobile: false });
  };
  await page.setViewportSize({ width: 1400, height: 1000 });
  const drawn = await page.evaluate(() => devicePixelRatio);
  // Windows says 2.0000001 for 2.
  if (Math.abs(drawn - dots) > 0.001) throw new Error(`the app is drawn at ${drawn * 100} %, not at ${dots * 100} %`);
  app = { browser, page, folder, known: new Set() };
  // And its own pictures are taken at 100 %, after which the page stays so.
  if (Math.abs(dots - 1) > 0.001) {
    page.screenshot = async ({ clip, path, type = 'png', quality } = {}) => {
      const { data } = await view.send('Page.captureScreenshot', { format: type, quality, clip: clip && { ...clip, scale: 1 } });
      const picture = Buffer.from(data, 'base64');
      if (path) writeFileSync(path, picture);
      return picture;
    };
  }

  const goto = page.goto.bind(page);
  page.goto = (url, options) => goto(new URL(url, HOME).href, options);

  const waitForEvent = page.waitForEvent.bind(page) as (event: string, options?: unknown) => Promise<unknown>;
  (page as unknown as { waitForEvent: typeof waitForEvent }).waitForEvent = (event, options) => {
    const ms = (options as { timeout?: number } | undefined)?.timeout ?? 60_000;
    if (event === 'download') return written(ms);
    if (event === 'filechooser') return Promise.race([waitForEvent(event, options), chooser(ms)]);
    return waitForEvent(event, options);
  };

  // Every file the app writes from here on, for a spec that listens instead of waiting.
  const listening = new Set<unknown>();
  const on = page.on.bind(page) as (event: string, heard: (given: unknown) => void) => unknown;
  const off = page.off.bind(page) as typeof on;
  const patched = page as unknown as { on: typeof on; off: typeof on };
  patched.on = (event, heard) => {
    if (event !== 'download') return on(event, heard);
    listening.add(heard);
    void (async () => {
      // One look for the whole time it listens: two Saves in a row are told apart by it.
      const seen = stamps();
      while (listening.has(heard) && app?.page === page) {
        const file = await written(3_600_000, () => listening.has(heard), seen).catch((why: unknown) => {
          if (listening.has(heard)) console.log(`a file was not taken: ${String(why)}`);
          return null;
        });
        if (file && listening.has(heard)) heard(file);
      }
    })();
    return page;
  };
  patched.off = (event, heard) => {
    if (event !== 'download') return off(event, heard);
    listening.delete(heard);
    return page;
  };

  // The desktop's own first words: the welcome tour is over.
  // And it does not look for a newer version: a build under test calls itself
  // 0.1.0, and the line "Version … is ready" came 8 s after the start and
  // pushed the page down in the middle of a test.
  await page.addInitScript(() => {
    localStorage.setItem('warraq.tour', JSON.stringify({ seen: true, version: 100000 }));
    // A new person's Home shows the grid of every tool, as the specs expect it (`helpers.ts`, which finds these settings there already).
    const settings = JSON.parse(localStorage.getItem('zood.settings') ?? '{"hiddenHomeSections":[]}') as Record<string, unknown>;
    if (!('checkUpdates' in settings)) localStorage.setItem('zood.settings', JSON.stringify({ ...settings, checkUpdates: false }));
  });
  return app;
}

const stamp = (path: string) => (existsSync(path) ? `${statSync(path).mtimeMs} ${statSync(path).size}` : 'none');
let copies = 0;

const stamps = () => new Map([...app!.known].map((path) => [path, stamp(path)]));

/** The next file the app writes: where its Save window is told to, or over a file it knows. `before` is how those were, and is kept up to date. */
async function written(ms: number, wanted: () => boolean = () => true, before = stamps()): Promise<Written> {
  const { folder, known } = app!;
  const into = join(folder, `saved-${++copies}`);
  const done = (path: string) => {
    known.add(path);
    before.set(path, stamp(path));
    const copy = join(folder, `copy-${++copies}`, basename(path));
    mkdirSync(dirname(copy), { recursive: true });
    copyFileSync(path, copy);
    return new Written(copy, basename(path));
  };
  let looked = 0;
  return until('the app to save', async () => {
    if (!wanted()) throw new Error('no longer listened for');
    for (const path of known) {
      const was = before.get(path);
      if (was === undefined) before.set(path, stamp(path));
      else if (stamp(path) !== was) return done(path);
    }
    // The file's time is looked at all the while, the windows of Windows now and then: that takes longer.
    if (Date.now() - looked < 400) return null;
    looked = Date.now();
    const name = await panel();
    if (name === null) return null;
    mkdirSync(into, { recursive: true });
    // Windows hides the ending of a kind it knows, and puts it back when it saves: the file's own name is read from the disk.
    await hands(`fill ${join(into, basename(name))}`);
    const file = await until(`${name} on the disk`, () => readdirSync(into).find((one) => !one.startsWith('.zood-saving-')), 60_000);
    return done(join(into, file));
  }, ms, 15);
}

/** Answers the next file window with a path of the test's own, and gives the path back once the file is there and whole. */
export async function answerWith(name: string, ms: number): Promise<string> {
  const into = join(app!.folder, `printed-${++copies}`, name);
  mkdirSync(dirname(into), { recursive: true });
  // Windows may offer no name at all: an empty box is a window too.
  const offered = await until('a window that asks where to save', async () => {
    const name = await panel();
    return name === null ? null : { name };
  }, ms);
  console.log(`the Save window offers “${offered.name}”`);
  await hands(`fill ${into}`);
  let last = '';
  return until(`${name}, whole`, async () => {
    const now = stamp(into);
    await pause(1500);
    const whole = now !== 'none' && !now.endsWith(' 0') && now === last;
    last = now;
    return whole ? into : null;
  }, ms);
}

/** A picture of the whole screen, kept with the test's results and shown in the log. */
export async function picture(path: string): Promise<void> {
  await hands(`screen ${path}`).catch(() => undefined);
}

type Files = string | string[] | { name: string; buffer: Buffer } | { name: string; buffer: Buffer }[];

/** A path in the test's own folder for each file: the app never gets the repository's own, which a Save would write over. */
function handed(files: Files): string[] {
  const into = join(app!.folder, `given-${++copies}`);
  mkdirSync(into, { recursive: true });
  return [files].flat().map((file) => {
    const to = join(into, typeof file === 'string' ? basename(file) : file.name);
    if (typeof file === 'string') copyFileSync(file, to);
    else writeFileSync(to, file.buffer);
    app!.known.add(to);
    return to;
  });
}

/** Windows' own Open window, in the shape of the browser's file chooser. */
async function chooser(ms: number): Promise<unknown> {
  await until('an Open window', async () => (await panel()) !== null, ms).catch(() => new Promise(() => undefined));
  return {
    isMultiple: () => true,
    setFiles: async (files: Files) => {
      const paths = handed(files);
      await hands(`fill ${paths.length === 1 ? paths[0] : paths.map((path) => `"${path}"`).join(' ')}`);
    },
  };
}

/** Opens a file as a double-click does: a second start of the app, which hands it to the window that is open. */
export async function openInstalled(file: string): Promise<void> {
  launch(handed(resolve(file)), join(app!.folder, 'second.log'));
}

/** The fixture `page`, when the specs run in the installed app. */
export async function installedPage(info: TestInfo, use: (page: Page) => Promise<void>, finer?: number): Promise<void> {
  const { browser, page, folder } = await begin(info, true, finer);
  try {
    await use(page);
  } finally {
    if (info.status !== info.expectedStatus) {
      await hands(`screen ${info.outputPath('screen.png')}`).catch(() => undefined);
      console.log(`windows: ${await hands('windows').catch(String)}`);
      const small = info.outputPath('screen.jpg');
      if (existsSync(small)) console.log(`PICTURE-BEGIN ${readFileSync(small).toString('base64')} PICTURE-END`);
      const log = info.outputPath('app.log');
      if (existsSync(log)) console.log(readFileSync(log, 'utf8').split('\n').slice(-25).join('\n'));
      await page.screenshot({ path: info.outputPath('page.png') }).catch(() => undefined);
    }
    await browser.close().catch(() => undefined);
    stop();
    app = null;
    await pause(500);
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  }
}
