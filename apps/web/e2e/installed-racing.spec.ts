import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, openSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { embedDocument, pageBox } from './helpers';
import { INSTALLED, answerWith, attach, begin, ended, launch } from './installed';
import { sheets } from './desk';

/**
 * A file that arrives while ZOOD is starting, or right behind another one:
 * is the document on the page the one whose tab is in front, and what does
 * Save write? Each round starts the installed app as a person does and gives
 * it the second file a given time later. It reports, and with `ZOOD_RACE=must`
 * it also insists (`right-document.spec.ts` has the same in a browser).
 */
test.skip(!INSTALLED, 'starts the installed app');
test.setTimeout(1_500_000);

const SESSION = join(process.env.APPDATA ?? '', 'app.warraq.desktop', 'session.json');
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const front = (page: Page) => page.getByRole('tablist', { name: 'Open documents' }).getByRole('tab', { selected: true });
/** Pages by file, so that the page view's own count says which file it shows. */
const PAGES: Record<string, number> = { old: 3, new: 5, more: 7 };

interface Round {
  /** When the app's log said so, in ms after the start. */
  at: Record<string, number>;
  shown: string;
  inFront: string;
}

test('which document is on the page', async ({ baseURL: _ }, info) => {
  const mine = mkdtempSync(join(tmpdir(), 'race-'));
  const path = (name: string) => join(mine, `${name}.pdf`);
  const fresh = () => {
    writeFileSync(path('old'), sheets(3, 'Older'));
    writeFileSync(path('new'), sheets(5, 'Newer'));
    writeFileSync(path('more'), sheets(7, 'Third'));
  };
  fresh();
  // Once as a new person, so that the welcome is over; then last time's tab.
  const { page: first } = await begin(info);
  await first.goto('/');
  await pause(3000);
  launch([path('old')], join(mine, 'x.log'));
  await pause(75_000);
  await ended('the X');
  expect(existsSync(SESSION), SESSION).toBe(true);
  const session = readFileSync(SESSION);
  console.log(`session: ${session.toString('utf8')}`);

  const wrong: string[] = [];
  /** The second file has no tab in front at all. */
  const lost: string[] = [];
  let n = 0;
  /** Starts the app with `first`, gives it `then` after `wait`, and looks once all is quiet. Leaves it running. */
  const round = async (what: string, first: string[], then: string, wait: number, tab: boolean): Promise<{ page: Page; round: Round }> => {
    writeFileSync(SESSION, tab ? session : '{"tabs":[],"groups":[],"active":null}');
    const log = join(mine, `app-${(n += 1)}.log`);
    const began = Date.now();
    const at: Record<string, number> = {};
    // 0.4.45 writes its log to its own output only, later ones to a file as well.
    const out = openSync(log, 'a');
    spawn(INSTALLED!, first.map(path), { detached: true, stdio: ['ignore', out, out], env: { ...process.env, WARRAQ_DEBUG: '1' } }).unref();
    let given = false;
    while (Date.now() - began < Math.max(7000, wait + 4000)) {
      if (!given && Date.now() - began >= wait) {
        given = true;
        at.given = Date.now() - began;
        launch([path(then)], join(mine, 'x.log'));
      }
      const said = existsSync(log) ? readFileSync(log, 'utf8') : '';
      for (const [name, words] of [['asked', 'open requests'], ['first file read', 'opened #1,'], ['second file read', 'opened #2,'], ['view ready', 'embedpdf ready'], ['drawn', 'embedpdf drew']] as const) if (at[name] === undefined && said.includes(words)) at[name] = Date.now() - began;
      await pause(15);
    }
    const { page } = await attach(info);
    page.setDefaultTimeout(30_000);
    const pages = await embedDocument(page).then((seen) => seen.pages, () => 0);
    const shown = pages === 0 ? 'nothing' : Object.keys(PAGES).find((name) => PAGES[name] === pages) ?? `${pages} pages`;
    const inFront = (await front(page).count()) ? ((await front(page).textContent()) ?? '').trim() : 'none';
    const right = inFront.includes(shown);
    if (!right) wrong.push(`${what}, ${wait} ms`);
    if (!inFront.includes(then)) lost.push(`${what}, ${wait} ms`);
    console.log(`RACE ${what}, second file after ${wait} ms: tab ${inFront}, page shows ${shown} ${right ? 'right' : 'WRONG'}${inFront.includes(then) ? '' : ' SECOND FILE LOST'} ${JSON.stringify(at)}`);
    return { page, round: { at, shown, inFront } };
  };

  let tried = 0;
  let harm: [string, string[], string, number, boolean] | null = null;
  for (const [what, first, then, tab] of [
    ['last time’s tab, then a double-click', [], 'new', true],
    ['two files chosen together, ZOOD closed', ['new'], 'more', false],
  ] as const) {
    // Two starts to see when this machine is ready, then close steps over that time.
    let ready = 0;
    let asked = 99_999;
    for (let start = 0; start < 2; start += 1) {
      const { round: seen } = await round(`${what} (looking)`, [...first], then, 6000, tab);
      ready = Math.max(ready, seen.at['view ready'] ?? 3000);
      asked = Math.min(asked, seen.at.asked ?? 1000);
      await ended('Task Manager');
    }
    const steps = [0, 20, 50, 100, 200, 400];
    for (let ms = Math.max(500, asked - 300); ms <= ready + 150; ms += 60) steps.push(ms);
    tried += steps.length;
    for (const wait of steps) {
      const { round: seen } = await round(what, [...first], then, wait, tab);
      if (!harm && !seen.inFront.includes(seen.shown)) harm = [what, [...first], then, wait, tab];
      await ended('Task Manager');
    }
  }
  console.log(`RACE wrong in ${wrong.length} of ${tried}: ${wrong.join('; ')}`);
  console.log(`RACE second file lost in ${lost.length} of ${tried}: ${lost.join('; ')}`);

  // What Save does then: a line drawn over the page, Save, and the file opened again.
  // Where no round was wrong, the same in the middle of the time that used to be.
  const known = harm !== null;
  harm ??= ['two files chosen together, ZOOD closed', ['new'], 'more', 800, false];
  for (let attempt = 0; attempt < 12; attempt += 1) {
    fresh();
    const { page, round: seen } = await round(...harm);
    if (known && seen.inFront.includes(seen.shown)) {
      await ended('Task Manager');
      continue;
    }
    const target = harm[2];
    const before = readFileSync(path(target));
    await page.locator('.pane-end .tool-card', { hasText: 'Comment' }).first().click();
    await page.locator('.pane-end').getByRole('button', { name: 'Draw', exact: true }).click();
    await pause(1000);
    const box = await pageBox(page);
    await page.mouse.move(box.x + box.width * 0.2, box.y + 200);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.7, box.y + 260, { steps: 20 });
    await page.mouse.up();
    await pause(2500);
    console.log(`HARM ${known ? 'on the wrong page' : 'on the right page'}, drawn: tab ${await front(page).textContent()}`);
    await page.getByRole('toolbar').getByRole('button', { name: 'Save', exact: true }).click();
    // 0.4.45 waits 20 s for the page view and then asks where; its own suggestion is the file just opened.
    const asks = await answerWith(`${target}.pdf`, 45_000).catch(() => null);
    console.log(`HARM Save ${asks ? 'asked where to save, and was given another folder' : 'did not ask'}`);
    if (asks) copyFileSync(asks, path(target));
    await pause(4000);
    const after = readFileSync(path(target));
    console.log(`HARM saved: tab ${await front(page).textContent()}, ${target}.pdf ${before.length} -> ${after.length} bytes, ${after.equals(before) ? 'unchanged' : 'CHANGED'}, its own first bytes ${after.subarray(0, before.length).equals(before) ? 'kept' : 'gone'}`);
    await page.screenshot({ path: info.outputPath('harm.png'), type: 'png' });
    await ended('Task Manager');
    copyFileSync(path(target), info.outputPath('saved.pdf'));
    writeFileSync(SESSION, '{"tabs":[],"groups":[],"active":null}');
    launch([path(target)], join(mine, 'again.log'));
    await pause(9000);
    const { page: again } = await attach(info);
    const pages = (await embedDocument(again)).pages;
    console.log(`HARM opened again: ${target}.pdf had ${PAGES[target]} pages and has ${pages} (${statSync(path(target)).size} bytes)${pages === PAGES[target] ? '' : ': THE OTHER DOCUMENT WAS WRITTEN OVER IT'}`);
    const shot = await again.screenshot({ type: 'jpeg', quality: 50 });
    console.log(`PICTURE-BEGIN ${shot.toString('base64')} PICTURE-END`);
    await ended('Task Manager');
    break;
  }
  if (process.env.ZOOD_RACE === 'must') expect(wrong).toEqual([]);
});
