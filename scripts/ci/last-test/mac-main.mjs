// The main things, done in the installed Mac app as a person does them, with
// the system's own hands (mac-hands.swift): correct a bold and a coloured
// word and save, take a word out for good, fill a form and sign it, PDF to
// Word, print, search in Arabic. What was saved is read back with the engine's
// browser build, which is another program than the one that is tested.
//   node mac-main.mjs <hands> <ZOOD PDF.app> <tested tree> [only these, by name]
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

const [, , HANDS, APP, TREE, ...ONLY] = process.argv;
if (!process.env.GITHUB_ACTIONS) throw new Error('only on a GitHub machine: this empties the app\'s data');
const { callOn, textOf, wordsSeen } = await import(pathToFileURL(join(TREE, 'apps/web/e2e/pdfBytes.ts')).href);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const work = mkdtempSync(join(tmpdir(), 'zood-main-'));
const out = join(process.env.RUNNER_TEMP, 'mac-main');
mkdirSync(out, { recursive: true });

/* ---- hands */
const child = spawn(HANDS, [], { stdio: ['pipe', 'pipe', 'inherit'] });
const waiting = [];
createInterface({ input: child.stdout }).on('line', (line) => waiting.shift()?.(JSON.parse(line)));
const answer = () => new Promise((done) => waiting.push(done));
const ready = await answer();
if (!ready.trusted) throw new Error('this machine does not let a test use the keyboard and the mouse');
async function ask(what) {
  const reply = answer();
  child.stdin.write(`${JSON.stringify(what)}\n`);
  const said = await reply;
  if (said.error) throw new Error(`${JSON.stringify(what)}: ${said.error}`);
  return said;
}
const tree = async () => (await ask({ do: 'tree' })).seen;
const is = (one, role, name) => (!role || one.r === role) && (typeof name === 'string' ? one.n === name : name.test(one.n) || (one.r === 'AXStaticText' && name.test(one.v)));
async function until(what, test, ms = 30_000) {
  const end = Date.now() + ms;
  for (;;) {
    const got = await test();
    if (got) return got;
    if (Date.now() > end) throw new Error(`waited ${ms / 1000} s for ${what}`);
    await sleep(300);
  }
}
const see = (role, name, ms) => until(`${role ?? 'anything'} called ${name}`, async () => (await tree()).find((one) => is(one, role, name)), ms);
const middle = (one) => ({ x: one.b[0] + one.b[2] / 2, y: one.b[1] + one.b[3] / 2 });
/** The mouse, on the thing with that name, once it lies still. */
async function click(role, name, times = 1) {
  let was = await see(role, name);
  for (let n = 0; n < 10; n++) {
    await sleep(250);
    const now = await see(role, name);
    if (String(now.b) === String(was.b)) break;
    was = now;
  }
  await ask({ do: 'click', ...middle(was), times });
  await sleep(400);
  return was;
}
/** By its name alone, where a part of it may be out of sight. */
const press = async (role, name) => { const one = await see(role, name); await ask({ do: 'press', role: one.r, name: one.n }); await sleep(400); };
const KEY = { enter: 36, tab: 48, escape: 53, a: 0, s: 1, f: 3, p: 35, right: 124, comma: 43, q: 12 };
const key = async (name, keys = {}) => { await ask({ do: 'key', code: KEY[name], ...keys }); await sleep(250); };
const type = (text) => ask({ do: 'type', text });
/** Words into a text box, in place of what it holds. By its name: in a scrolled panel it may lie under the panel's head, where a click hits something else. */
async function fill(name, text) {
  for (let n = 0; n < 4; n++) {
    await ask({ do: 'select', name, from: 0, length: (await see('AXTextField', name)).v.length });
    await type(text);
    await sleep(400);
    if ((await see('AXTextField', name)).v.trim() === text) return;
  }
  throw new Error(`the box ${name} holds "${(await see('AXTextField', name)).v}" and not "${text}"`);
}
/** The Save of the window in front, which lies lower than the toolbar's. */
async function ownSave() {
  const own = (await tree()).filter((one) => is(one, 'AXButton', 'Save')).sort((a, b) => b.b[1] - a.b[1])[0];
  must(own, 'the window in front has a Save');
  await ask({ do: 'click', ...middle(own) });
  await sleep(400);
}

/* ---- the app */
const binary = `${APP}/Contents/MacOS/warraq-desktop`;
function stop() {
  spawnSync('pkill', ['-f', `^${binary}`]);
  spawnSync('sleep', ['2']);
}
async function open(file) {
  stop();
  for (const one of ['Application Support/app.warraq.desktop', 'WebKit/app.warraq.desktop', 'Caches/app.warraq.desktop']) rmSync(join(homedir(), 'Library', one), { recursive: true, force: true });
  const folder = mkdtempSync(join(work, 'file-'));
  const copy = join(folder, basename(file));
  copyFileSync(file, copy);
  execFileSync('open', ['-a', APP, copy]);
  await until('a window', async () => (await tree()).some((one) => one.r === 'AXWindow'), 60_000);
  await sleep(4000);
  await ask({ do: 'front' });
  await key('escape'); // the welcome tour of a first start
  await see('AXRadioButton', basename(file).replace(/\.pdf$/, ''), 60_000);
  // A build under test calls itself 0.1.0, and is told of a newer one eight seconds after its start.
  await until('the line about a newer version', async () => (await tree()).some((one) => is(one, 'AXButton', 'Later')), 9_000).catch(() => undefined);
  for (const note of ['Later', 'Not now', 'Close']) if ((await tree()).some((one) => is(one, 'AXButton', note))) await press('AXButton', note).catch(() => undefined);
  await until('the page drawn', async () => (await tree()).some((one) => one.r === 'AXImage' && one.b[2] > 300), 60_000);
  await sleep(1500);
  return { folder, copy };
}
/** What the system's Save window writes, under a name of our own beside the file. */
async function saveAs(folder, name) {
  await until('the Save window', async () => (await tree()).some((one) => is(one, 'AXButton', 'Save') && one.b[2] > 50 && one.b[1] > 120), 30_000);
  await sleep(800);
  await key('a', { cmd: true });
  await type(name);
  await sleep(300);
  const asked = (await tree()).filter((one) => one.r !== 'AXImage');
  console.log(`the Save window, as it is answered:\n${describe(asked.slice(-25))}`);
  await key('enter');
  // Beside the file, or in the folder the system's window offers for what is made from it.
  const places = [folder, ...readdirSync(work).map((one) => join(work, one)), ...['Downloads', 'Documents', 'Desktop'].map((one) => join(homedir(), one)), homedir()];
  const into = await until(`${name} on the disk`, () => places.find((one) => existsSync(join(one, name))), 60_000).catch((why) => {
    const made = spawnSync('find', [homedir(), work, '/private/tmp', '-type', 'f', '-mmin', '-2', '-iname', '*.pdf'], { encoding: 'utf8' }).stdout;
    throw new Error(`${why.message}; PDFs written in the last two minutes: ${made.trim() || 'none'}`);
  });
  const path = join(into, name);
  if (!path.startsWith(folder)) console.log(`${name} was written in ${path}, the folder the window offered`);
  await sleep(700);
  return path;
}
const save = async (folder, name = 'saved.pdf') => { await key('s', { cmd: true }); return saveAs(folder, name); };
const tool = async (name) => { await press('AXButton', name); await sleep(800); };
const equal = (got, wanted, what) => { if (JSON.stringify(got) !== JSON.stringify(wanted)) throw new Error(`${what}\n  wanted ${JSON.stringify(wanted)}\n  got    ${JSON.stringify(got)}`); };
const must = (ok, what) => { if (!ok) throw new Error(what); };
const fixture = (name) => join(TREE, 'tests', name);

const looks = async (path) => (await wordsSeen(path)).map(({ text, bold, leaning, color }) => [text, bold && 'bold', leaning && 'leaning', color !== '000000' && color].filter(Boolean).join(' '));
async function correct(has, old, now) {
  await press('AXButton', new RegExp(`^(Edit paragraph|Change the text).*${has}`));
  const area = await see('AXTextArea', /^Text of/);
  const at = area.v.indexOf(old);
  must(at >= 0, `"${old}" is in the text that is open: ${area.v}`);
  await ask({ do: 'select', name: area.n, from: at, length: old.length });
  await type(now);
  await see(null, /^Text of/);
  await key('enter', { cmd: true });
  await until('the correction to be taken', async () => !(await tree()).some((one) => is(one, 'AXTextArea', /^Text of/)));
  await sleep(1000);
}

const THINGS = {
  // Asked of the installed app itself: what is tested follows from it.
  async 'which engine draws'() {
    stop();
    const log = join(work, 'engine.log');
    const app = spawn('sh', ['-c', `WARRAQ_DEBUG=1 exec "${binary}" > "${log}" 2>&1`], { stdio: 'ignore' });
    const line = await until('the app to say it', () => existsSync(log) && readFileSync(log, 'utf8').split('\n').find((one) => one.includes('core engine =')), 60_000);
    app.kill();
    const library = execFileSync('find', [APP, '-name', '*pdfium*.dylib'], { encoding: 'utf8' }).trim();
    console.log(`ENGINE on the Mac: the installed app says "${line.split('=')[1].trim()}"; PDFium's library in it: ${library || 'none'}`);
  },
  async 'correct a bold word and a red one, in English and Arabic'() {
    const file = fixture('fixtures/convert-quality/mixed-looks.pdf');
    const was = await looks(file);
    const { folder } = await open(file);
    await tool('Edit');
    await correct('The plain words', 'heavy', 'heavier');
    await correct('The plain words', 'crimson', 'scarlet');
    await correct('يبدأ السطر', 'عريض', 'عريضة');
    const now = was.map((word) => word.replace('heavy', 'heavier').replace('crimson', 'scarlet').replace('عريض', 'عريضة'));
    equal(await looks(await save(folder)), now, 'the words of the saved file, with their looks');
  },
  async 'take a word out for good'() {
    const { folder } = await open(fixture('fixtures/redact/gradient-titles.pdf'));
    await tool('Redact');
    for (const words of ['Grow with confidence', 'تقرير الأداء السنوي']) {
      await fill('Words to find', words);
      await press('AXButton', 'Find');
      await press('AXButton', /^Mark selected/);
    }
    await press('AXButton', 'Apply redactions');
    await sleep(3000);
    const text = await textOf(await save(folder));
    must(!text.includes('Grow with confidence') && !text.includes('تقرير الأداء السنوي'), `the words are gone: ${text}`);
    must(text.includes('Annual review'), `the others stay: ${text}`);
  },
  async 'search in Arabic'() {
    await open(fixture('corpus/arabic/generated/chrome-cairo-mixed-invoice.pdf'));
    await key('f', { cmd: true });
    await sleep(800);
    await type('الكمية');
    await key('enter');
    await see(null, /Matches: [1-9]/);
  },
  async 'PDF to Word'() {
    const { folder } = await open(fixture('corpus/arabic/generated/chrome-cairo-mixed-invoice.pdf'));
    await tool('Export');
    await press('AXRadioButton', /^Word/);
    await press('AXButton', 'Export');
    const path = await saveAs(folder, 'made.docx');
    const xml = execFileSync('unzip', ['-p', path, 'word/document.xml'], { encoding: 'utf8', maxBuffer: 1e8 });
    for (const word of ['الوصف', 'الكمية', 'Warraq Pro', '<w:tbl>', '<w:bidi']) must(xml.includes(word), `the Word file has ${word}`);
  },
  async 'fill a form and sign it'() {
    const { folder } = await open(fixture('fixtures/forms/choices-plain.pdf'));
    await tool('Fill & sign');
    await sleep(2000);
    console.log(`the form:\n${describe((await tree()).filter((one) => one.b[0] > 180 && one.b[0] < 744))}`);
    // The first box that takes words, and the first tick.
    const box = (await tree()).filter((one) => one.r === 'AXTextField' && one.b[1] > 160 && one.b[0] > 190 && one.b[0] < 740)[0];
    must(box, 'a box to type into is on the page');
    await ask({ do: 'click', ...middle(box) });
    await type('Salem 42');
    await key('tab');
    await press('AXButton', 'Create a signature');
    await press('AXButton', 'Type');
    await click('AXTextField', /John Smith/);
    await type('Test Signer');
    await ownSave();
    await sleep(1500);
    await press('AXCheckBox', 'Place signature');
    await sleep(1000);
    console.log(`the signatures offered:\n${describe(await tree())}`);
    // The mouse itself: the picture is no button, and does not answer a press by name.
    await click('AXImage', 'Signature');
    await sleep(1200);
    // In a window this narrow the list lies over the page and stays after the choice: the first click closes it, the next one signs.
    const listed = async () => (await tree()).some((one) => is(one, 'AXButton', 'Remove signature'));
    if (await listed()) {
      console.log('the list of signatures stays after one is chosen; a click beside it closes it');
      await ask({ do: 'click', x: 540, y: 200 });
      await until('the list to close', async () => !(await listed()));
      await sleep(600);
    }
    await ask({ do: 'move', x: 560, y: 215 });
    await ask({ do: 'click', x: 540, y: 200 });
    await sleep(2000);
    spawnSync('screencapture', ['-x', join(out, 'signed.png')]);
    spawnSync('sips', ['-Z', '800', '-s', 'format', 'jpeg', '-s', 'formatOptions', '40', join(out, 'signed.png'), '--out', join(out, 'signed.jpg')]);
    if (existsSync(join(out, 'signed.jpg'))) console.log(`PICTURE-BEGIN ${readFileSync(join(out, 'signed.jpg')).toString('base64')} PICTURE-END`);
    const path = await save(folder);
    const bytes = readFileSync(path).toString('latin1');
    const { result } = await callOn('forms.inspect', path);
    must(JSON.stringify(result).includes('Salem 42'), `the words are in the field: ${JSON.stringify(result).slice(0, 600)}`);
    must(/\/Subj\s*\(Signature\)|\/Subtype\s*\/(Stamp|Ink)/.test(bytes), 'the signature is on the page of the saved file');
  },
  // Row L171: the page view showed the document opened first, under the name of the second. One
  // stands upright and the other lies on its side, so the page's own shape says which it is.
  async 'two files, the second while ZOOD starts'() {
    const { folder } = await open(fixture('fixtures/redact/contract.pdf'));
    copyFileSync(fixture('fixtures/forms-scanned/schedule.pdf'), join(folder, 'schedule.pdf'));
    await sleep(75_000); // the welcome that is over reaches the disk up to a minute later
    const wrong = [];
    const waits = [0, 200, 400, 600, 800, 1000, 1200, 1400, 1700, 2000, 2500, 3000];
    for (const wait of waits) {
      stop();
      rmSync(join(DATA, 'session.json'), { force: true });
      execFileSync('open', ['-a', APP, join(folder, 'contract.pdf')]);
      await sleep(wait);
      execFileSync('open', ['-a', APP, join(folder, 'schedule.pdf')]);
      await sleep(7000);
      const seen = await tree();
      const windows = seen.filter((one) => one.r === 'AXWindow').length;
      const tabs = seen.filter((one) => one.r === 'AXRadioButton' && /^(contract|schedule)/.test(one.n));
      const front = tabs.find((one) => one.v === '1')?.n ?? 'none';
      const page = seen.filter((one) => one.r === 'AXImage' && one.b[2] > 250).sort((a, b) => b.b[2] * b.b[3] - a.b[2] * a.b[3])[0];
      const shown = !page ? 'nothing' : page.b[2] > page.b[3] ? 'schedule' : 'contract';
      const right = windows === 1 && tabs.length === 2 && front.startsWith(shown);
      if (!right) wrong.push(`${wait} ms`);
      console.log(`RACE on the Mac, second file after ${wait} ms: ${windows} windows, ${tabs.length} tabs, in front ${front}, page shows ${shown} [${page?.b.map(Math.round)}] ${right ? 'right' : 'WRONG'}`);
    }
    must(!wrong.length, `wrong in ${wrong.length} of ${waits.length}: ${wrong.join(', ')}`);
  },
  async print() {
    const { folder } = await open(fixture('fixtures/redact/contract.pdf'));
    await key('p', { cmd: true });
    await until('the print window', async () => (await tree()).some((one) => is(one, 'AXButton', 'Print')), 60_000);
    await sleep(2500);
    console.log(`the print window:\n${describe(await tree())}`);
    // macOS's own "Save as PDF", from the PDF list of the print window.
    // The list's press may answer "refused" and open all the same: what is on the screen counts.
    await press(null, /^PDF/).catch((why) => console.log(String(why)));
    await sleep(1200);
    if ((await tree()).some((one) => is(one, null, /^Save as PDF/))) await press(null, /^Save as PDF/).catch((why) => console.log(String(why)));
    const path = await saveAs(folder, 'printed.pdf');
    const first = await callOn('images.list', path, { page: 0 });
    const words = (await textOf(path)).trim();
    must(first.result.images.length > 0 || words.length > 20, 'something is on the printed sheet');
    console.log(`printed: ${words.replace(/\s+/g, ' ').slice(0, 400)}`);
    for (const word of ['Contract between', 'Keep this line']) must(words.includes(word), `the printed sheet has "${word}"`);
  },
};

/* ---- the update from the version people have: OLD_DMG names its disk image */
const DATA = join(homedir(), 'Library/Application Support/app.warraq.desktop');
function everyFile(root, at = root, found = {}) {
  for (const one of existsSync(at) ? readdirSync(at, { withFileTypes: true }) : []) {
    const path = join(at, one.name);
    if (one.isDirectory()) everyFile(root, path, found);
    else if (one.isFile()) found[path.slice(root.length + 1)] = createHash('sha256').update(readFileSync(path)).digest('hex');
  }
  return found;
}
const versionOf = (app) => execFileSync('defaults', ['read', `${app}/Contents/Info`, 'CFBundleShortVersionString'], { encoding: 'utf8' }).trim();
const signedBy = (app) => (spawnSync('codesign', ['-dv', app], { encoding: 'utf8' }).stderr.match(/TeamIdentifier=(.*)/) ?? [])[1] ?? 'nobody';
async function myDetails() {
  await key('comma', { cmd: true });
  await press('AXButton', 'My details');
  await sleep(1000);
}
if (process.env.OLD_DMG) {
  for (const name of Object.keys(THINGS)) delete THINGS[name];
  THINGS['the update keeps everything a person had'] = async () => {
    const fresh = join(work, 'new.app');
    execFileSync('ditto', [APP, fresh]);
    const disk = join(work, 'old');
    execFileSync('hdiutil', ['attach', '-nobrowse', '-readonly', '-mountpoint', disk, process.env.OLD_DMG]);
    rmSync(APP, { recursive: true, force: true });
    execFileSync('ditto', [join(disk, readdirSync(disk).find((one) => one.endsWith('.app'))), APP]);
    execFileSync('hdiutil', ['detach', disk]);
    console.log(`the old version: ${versionOf(APP)}, signed by team ${signedBy(APP)}; the new one: ${versionOf(fresh)}, signed by team ${signedBy(fresh)}`);

    // The old version, used: a file on its third page, My details, a signature, models and voices.
    await open(fixture('corpus/arabic/generated/chrome-notonaskh-justified-3pages.pdf'));
    await click('AXTextField', 'Current page');
    await key('a', { cmd: true });
    await type('3');
    await key('enter');
    await myDetails();
    await click('AXTextField', 'Name (English)');
    await type('Salem Test Alnajdi');
    await press('AXButton', 'Save my details');
    await sleep(1500);
    await key('escape');
    await tool('Fill & sign');
    await press('AXButton', 'Create a signature');
    await press('AXButton', 'Type');
    await click('AXTextField', /John Smith/);
    await type('Test Signer');
    await ownSave();
    for (const folder of ['models', 'voices']) {
      mkdirSync(join(DATA, folder), { recursive: true });
      writeFileSync(join(DATA, folder, 'kept-by-the-update.bin'), Buffer.alloc(3_000_000, folder));
    }
    // The page's own storage reaches the disk up to a minute after a change.
    await sleep(75_000);
    await key('q', { cmd: true });
    await until('the old version to end', () => spawnSync('pgrep', ['-x', 'warraq-desktop']).status !== 0, 30_000);
    const was = everyFile(DATA);
    console.log(`kept by the old version: ${Object.keys(was).join(', ')}`);

    // The update, as the app's updater does it: the new app in the old one's place, and started again.
    rmSync(APP, { recursive: true, force: true });
    execFileSync('ditto', [fresh, APP]);
    execFileSync('open', ['-a', APP]);
    await until('a window', async () => (await tree()).some((one) => one.r === 'AXWindow'), 60_000);
    await sleep(6000);
    await ask({ do: 'front' });
    const now = everyFile(DATA);
    for (const name of Object.keys(was).filter((one) => /^(models|voices)|signatures/.test(one))) must(now[name] === was[name], `${name} is as it was`);
    // What is new since the old version is told once: closed as a person closes it.
    if ((await tree()).some((one) => is(one, 'AXButton', /^(Skip|Close|Done)/))) await key('escape');
    await see('AXRadioButton', 'chrome-notonaskh-justified-3pages', 60_000);
    await until('page 3 again', async () => (await tree()).some((one) => is(one, 'AXTextField', 'Current page') && one.v === '3'));
    await tool('Fill & sign');
    await press('AXCheckBox', 'Place signature');
    await see('AXImage', 'Signature');
    await key('escape');
    await myDetails();
    await until('My details as they were', async () => (await tree()).some((one) => one.r === 'AXTextField' && one.v === 'Salem Test Alnajdi'));
  };
}

const describe = (seen) => seen.filter((one) => one.n || one.v || /Button|Field|Area|Window|Sheet|Image/.test(one.r)).map((one) => `  ${one.r} "${one.n}"${one.v ? ` = ${one.v.slice(0, 60)}` : ''} [${one.b.map(Math.round)}]`).join('\n');
const results = [];
for (const [name, doIt] of Object.entries(THINGS)) {
  if (ONLY.length && !ONLY.some((part) => name.includes(part))) continue;
  const began = Date.now();
  try {
    await doIt();
    results.push(`ok      ${name} (${Math.round((Date.now() - began) / 1000)} s)`);
  } catch (error) {
    results.push(`FAILED  ${name}: ${error.message}`);
    const picture = join(out, `${name.replace(/\W+/g, '-')}.png`);
    spawnSync('screencapture', ['-x', picture]);
    spawnSync('sips', ['-Z', '800', '-s', 'format', 'jpeg', '-s', 'formatOptions', '40', picture, '--out', `${picture}.jpg`]);
    console.log(`what was on the screen (${name}):\n${describe(await tree().catch(() => []))}`);
    if (existsSync(`${picture}.jpg`)) console.log(`PICTURE-BEGIN ${readFileSync(`${picture}.jpg`).toString('base64')} PICTURE-END`);
  }
  console.log(results.at(-1));
}
stop();
console.log(`\n${results.join('\n')}`);
if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, `\nMac, the main things:\n\n${results.map((one) => `- ${one}`).join('\n')}\n`, { flag: 'a' });
child.kill();
process.exit(results.some((one) => one.startsWith('FAILED')) ? 1 : 0);
