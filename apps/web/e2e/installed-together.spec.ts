import { expect, test } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { INSTALLED, attach, begin, ended } from './installed';
import { readSaved } from './bigFile';
import { sheets } from './desk';

/**
 * Several PDFs chosen together with ZOOD closed: Explorer starts ZOOD once for
 * each, a few milliseconds apart. One ZOOD must run, with every file in it.
 */
test.skip(!INSTALLED, 'starts the installed app');
test.setTimeout(1_200_000);
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const copies = () => (execFileSync('tasklist', ['/FI', 'IMAGENAME eq warraq-desktop.exe'], { encoding: 'utf8' }).match(/^warraq-desktop/gm) ?? []).length;

test('files chosen together are all in one ZOOD', async ({ baseURL: _ }, info) => {
  const mine = mkdtempSync(join(tmpdir(), 'together-'));
  const names = ['one', 'two', 'three'];
  names.forEach((name, i) => writeFileSync(join(mine, `${name}.pdf`), sheets(3 + 2 * i)));
  const { page: first } = await begin(info);
  await first.goto('/');
  await pause(70_000);
  await ended('Task Manager');
  const session = join(process.env.APPDATA ?? '', 'app.warraq.desktop', 'session.json');
  const wrong: string[] = [];
  let n = 0;
  let logs: string[] = [];
  const start = (what: string, ...given: string[]) => {
    logs.push(join(mine, `${n}-${what}.log`));
    const out = openSync(logs.at(-1)!, 'a');
    spawn(INSTALLED!, given, { detached: true, stdio: ['ignore', out, out], env: { ...process.env, WARRAQ_DEBUG: '1' } }).unref();
  };
  const said = () => logs.forEach((log) => console.log(`--- ${log}\n${existsSync(log) ? readFileSync(log, 'utf8').split('\n').slice(0, 30).join('\n') : 'none'}`));
  // -1: all at once as well, with ZOOD started by Windows before and waiting by the clock.
  for (const gap of [0, 10, 20, 50, 100, 150, 200, 300, -1, 0, 10, 20, 50, 100, 150, 200, 300, -1]) {
    writeFileSync(session, '{"tabs":[],"groups":[],"active":null}');
    n += 1;
    logs = [];
    if (gap < 0) {
      start('waiting', '--background');
      await pause(8000);
    }
    for (const name of names) {
      start(name, join(mine, `${name}.pdf`));
      if (gap > 0) await pause(gap);
    }
    await pause(9000);
    const running = copies();
    const { browser } = await attach(info);
    const windows = browser.contexts().flatMap((one) => one.pages()).filter((one) => one.url() === 'http://tauri.localhost/');
    const tabs = await Promise.all(windows.map((one) => one.getByRole('tablist', { name: 'Open documents' }).getByRole('tab').allTextContents().catch(() => ['?'])));
    const good = running === 1 && tabs.length === 1 && tabs[0]!.length === names.length;
    const what = gap < 0 ? 'at once, ZOOD waiting by the clock' : `${gap} ms apart`;
    if (!good) wrong.push(what);
    console.log(`TOGETHER ${what}: ${running} copies running, tabs ${JSON.stringify(tabs)} ${good ? 'right' : 'WRONG'}`);
    if (!good && wrong.length <= 2) said();
    await ended('Task Manager');
  }

  // A right-click tool on two files with ZOOD closed: Explorer starts it once for each.
  for (const gap of [0, 20, 100]) {
    writeFileSync(session, '{"tabs":[],"groups":[],"active":null}');
    n += 1;
    logs = [];
    for (const name of ['one', 'two']) {
      start(name, '--quick', '--tool=combine', join(mine, `${name}.pdf`));
      if (gap) await pause(gap);
    }
    await pause(9000);
    const running = copies();
    // The window of a tool that is done closes by itself: what counts is the file it made, both in it, in the order chosen.
    const made = readdirSync(mine).filter((name) => name.includes('(combined)'));
    const heads = made.length === 1 ? (await readSaved(readFileSync(join(mine, made[0]!)))).text.map((text) => /\d+/.exec(text)?.[0]).join(' ') : '';
    const good = running === 1 && heads === '1 2 3 1 2 3 4 5';
    const what = `Combine on two files ${gap} ms apart`;
    if (!good) wrong.push(what);
    console.log(`TOGETHER ${what}: ${running} copies running, made ${JSON.stringify(made)}, its sheets ${heads} ${good ? 'right' : 'WRONG'}`);
    if (!good) said();
    made.forEach((name) => rmSync(join(mine, name)));
    await ended('Task Manager');
  }
  console.log(`TOGETHER wrong in ${wrong.length} of ${n}: ${wrong.join(', ')}`);
  expect(wrong).toEqual([]);
});
