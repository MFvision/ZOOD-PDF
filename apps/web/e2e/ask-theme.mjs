// Ask ZOOD in the look chosen in Settings, drawn by the real interface with the desktop host stood in
// for (`askHost.mjs`): the island, the bubble, the pointer and the glow take the look's colours and
// its light or dark side, follow a choice made in another window at once, and every pair of words
// and surface on the island reads in every look, on both sides, with every accent.
// Run with the others by `pnpm --filter @warraq/web e2e:ask`, or alone after
// `vite build --mode tauri`:  node e2e/ask-theme.mjs [out-dir]  (CHROMIUM=… names another browser).
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect } from '@playwright/test';
import { calls, check, host, launch, plan, reply, serveDist, thinks } from './askHost.mjs';

// Ask ZOOD shows only once the catalogue names a model that hears (its checksums pinned).
const catalogue = JSON.parse(await readFile(new URL('../../../packages/ui/src/ai/device/models.json', import.meta.url), 'utf8'));
if (!catalogue.models.some((model) => model.hears)) {
  console.log('skipped: models.json names no model that hears yet, so the island never shows');
  process.exit(0);
}

const out = process.argv[2] ?? null;
if (out) await mkdir(out, { recursive: true });
const { base, close } = await serveDist();
const browser = await launch();

const LOOKS = ['zood', 'glass', 'concept', 'workbench', 'mono', 'lantern', 'garden', 'silver', 'amethyst', 'walnut', 'latte', 'terra', 'atlas'];
const SIDES = ['light', 'dark'];
const ACCENTS = ['look', 'blue', 'purple', 'pink', 'red', 'orange', 'green', 'graphite'];

/**
 * The windows of one app: they share what Settings keeps, and a choice written in one reaches the
 * others as the browser's own storage event. `writer` stands for the main window, where Settings is.
 */
async function app(colorScheme = 'light', { mixes = true } = {}) {
  const context = await browser.newContext({ colorScheme, locale: 'en-US' });
  // An engine that cannot mix colours (a Mac older than macOS 13.1): every `color-mix()` in the
  // styles becomes a function it does not know, as it is to that engine.
  if (!mixes) {
    await context.route('**/*.css', async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, body: (await response.text()).replaceAll('color-mix(', 'no-such-mix(') });
    });
  }
  const writer = await context.newPage();
  await writer.goto(`${base}/favicon.svg`);
  /** A look, its side and an accent, chosen as Settings writes them. */
  const choose = (choice) =>
    writer.evaluate(({ look, theme, accent }) => {
      const read = (key) => JSON.parse(globalThis.localStorage.getItem(key) ?? '{}');
      globalThis.localStorage.setItem('warraq.preferences', JSON.stringify({ ...read('warraq.preferences'), look, theme }));
      globalThis.localStorage.setItem('zood.settings', JSON.stringify({ ...read('zood.settings'), accent: accent ?? 'look' }));
    }, choice);
  /** A window of the app with the host stood in for: `query` says which one it is. */
  const open = async (query, scenario, { width = 460, height = 720, listens = 1 } = {}) => {
    const page = await context.newPage();
    await page.setViewportSize({ width, height });
    page.on('pageerror', (e) => console.error('page error:', e.message));
    await page.addInitScript(host, scenario);
    await page.goto(`${base}/index.html?${query}`);
    await page.waitForFunction((n) => globalThis.__calls.filter((c) => c.cmd === 'plugin:event|listen').length >= n, listens);
    return page;
  };
  return { context, choose, open };
}

/** Waits until a window shows the choice: the look, its side (`dark`, `light`, or none for the system's) and the accent. */
const shows = (page, { look, theme, accent }) =>
  page.waitForFunction(
    ([wantLook, wantTheme, wantAccent]) => {
      const set = globalThis.document.documentElement.dataset;
      return (set.look ?? 'glass') === wantLook && (set.theme ?? 'system') === wantTheme && (set.accent ?? 'look') === wantAccent;
    },
    [look, theme, accent ?? 'look'],
    { timeout: 5000 },
  );

/** A wallpaper behind a transparent window, so a picture shows the window as it sits on a screen. */
const wallpaper = (page, css) =>
  page.evaluate((background) => {
    const doc = globalThis.document;
    const old = doc.getElementById('wallpaper');
    if (old) old.remove();
    const sheet = doc.createElement('div');
    sheet.id = 'wallpaper';
    sheet.style.cssText = `position:fixed;inset:0;z-index:-1;background:${background}`;
    doc.body.prepend(sheet);
  }, css);
const DAY = 'linear-gradient(160deg,#dfe7f1,#f6f3ee)';
const NIGHT = 'linear-gradient(160deg,#1b2433,#0d1117)';

const shoot = async (page, name) => {
  if (!out) return;
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(out, `${name}.png`) });
};

/**
 * In the page: how well each pair of the island's colours reads, as the screen shows them. Every
 * colour is taken from the island itself (a probe inside it), laid over what is under it on a
 * canvas, and compared as WCAG does. Words need 4.5 to 1, a mark (a tick, a cross, an icon) 3 to 1.
 */
function readability() {
  const doc = globalThis.document;
  const island = doc.querySelector('.ask-island');
  const probe = doc.createElement('span');
  probe.style.cssText = 'position:absolute;inline-size:0;block-size:0;overflow:hidden';
  island.append(probe);
  const canvas = doc.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const colour = (expr) => {
    probe.style.color = '';
    probe.style.color = expr;
    if (!probe.style.color) throw new Error(`not a colour: ${expr}`);
    return globalThis.getComputedStyle(probe).color;
  };
  const over = (layers) => {
    ctx.clearRect(0, 0, 1, 1);
    for (const expr of layers) {
      const value = colour(expr);
      ctx.fillStyle = '#010203';
      ctx.fillStyle = value;
      if (ctx.fillStyle === '#010203') throw new Error(`a colour the canvas cannot read: ${expr} = ${value}`);
      ctx.fillRect(0, 0, 1, 1);
    }
    return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
  };
  const light = ([r, g, b]) => {
    const part = (v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
    return 0.2126 * part(r) + 0.7152 * part(g) + 0.0722 * part(b);
  };
  const S = 'var(--ask-surface)';
  const INK = 'var(--ask-ink)';
  const QUIET = 'var(--ask-muted)';
  const LINK = 'var(--ask-accent-ink)';
  const TOP = [S, 'var(--ask-breath)'];
  // [what, the colour of the words or the mark, what is under it from the bottom up, the least it must read at]
  const pairs = [
    ['words', INK, [S], 4.5],
    ['words at the top, in the accent’s breath', INK, TOP, 4.5],
    ['quiet words', QUIET, [S], 4.5],
    ['quiet words at the top', QUIET, TOP, 4.5],
    ['quiet words in a field', QUIET, [S, 'var(--ask-wash)'], 4.5],
    ['a link', LINK, [S], 4.5],
    ['a link in a striped row', LINK, [S, 'var(--ask-wash)'], 4.5],
    ['the reason of a cross', 'color-mix(in srgb, var(--ask-bad) 70%, var(--ask-ink))', [S], 4.5],
    ['a table’s heading', INK, [S, 'var(--ask-tint)'], 4.5],
    ['a quiet button’s words', INK, [S, 'var(--ask-wash)', 'var(--ask-wash-strong)'], 4.5],
    ['an idea’s words', INK, [S, 'var(--ask-tint-strong)'], 4.5],
    ['the main button’s words', 'var(--ask-on-fill)', ['var(--ask-fill)'], 4.5],
    ['the orb’s icon, in its light', 'var(--ask-on-fill)', ['var(--ask-orb-light)'], 3],
    ['a tick', 'var(--ask-good)', [S, 'color-mix(in srgb, var(--ask-good) 22%, transparent)'], 3],
    ['a cross', 'var(--ask-bad)', [S, 'color-mix(in srgb, var(--ask-bad) 24%, transparent)'], 3],
    ['the mark of the step being done', LINK, [S, 'color-mix(in srgb, var(--ask-accent-ink) 12%, transparent)'], 3],
  ];
  const found = pairs.map(([what, words, under, least]) => {
    const back = over(under);
    const fore = over([...under, words]);
    const [hi, lo] = [light(back), light(fore)].sort((a, b) => b - a);
    return { what, ratio: (hi + 0.05) / (lo + 0.05), least };
  });
  probe.remove();
  return found;
}

/** The island's colours as one look shows them: what the wiring checks compare the card's own parts with. */
function palette() {
  const doc = globalThis.document;
  const island = doc.querySelector('.ask-island');
  const probe = doc.createElement('span');
  island.append(probe);
  const colour = (expr) => {
    probe.style.color = expr;
    return globalThis.getComputedStyle(probe).color;
  };
  const of = (selector, property = 'color') => {
    const node = doc.querySelector(selector);
    return node ? globalThis.getComputedStyle(node)[property] : null;
  };
  const found = {
    surface: colour('var(--ask-surface)'),
    window: colour('var(--window-background)'),
    ink: colour('var(--ask-ink)'),
    label: colour('var(--label)'),
    quiet: colour('var(--ask-muted)'),
    link: colour('var(--ask-accent-ink)'),
    accent: colour('var(--accent)'),
    good: colour('var(--ask-good)'),
    bad: colour('var(--ask-bad)'),
    card: of('.ask-island', 'backgroundColor'),
    cardInk: of('.ask-island'),
    note: of('.ask-steps li.is-done .ask-step-note'),
    aLink: of('.ask-shown .ask-link'),
    tick: of('.ask-steps li.is-done .ask-step-mark'),
    cross: of('.ask-steps li.is-failed .ask-step-mark'),
    theme: doc.documentElement.dataset.theme ?? 'system',
    look: doc.documentElement.dataset.look ?? 'glass',
  };
  probe.remove();
  return found;
}

/** A request of three things on the island: one that cannot be done, a search with its table, and the sheet made of it. */
async function threeThings(page) {
  const hits = page.__hits;
  await page.evaluate(() => globalThis.__emit('ask://tap', { kind: 'type', screen: false }));
  await page.locator('.ask-type textarea').fill('compress this file and search the web for the best three wireless mice and make an excel sheet of them');
  await page.locator('.ask-type textarea').press('Enter');
  await reply(
    page,
    '-plan',
    plan([
      { words: 'compress this file', kind: 'tool', tool: 'compress' },
      { words: 'search the web for the best three wireless mice', kind: 'web' },
      { words: 'make an excel sheet of them', kind: 'file', type: 'excel' },
    ]),
  );
  await expect(page.locator('.ask-steps > li')).toHaveCount(3);
  await reply(page, '-web', ['| Mouse | Price | Link |', '| --- | --- | --- |', `| Logitech MX Master 3S | 399 SAR | ${hits[0].url} |`, `| Razer Pro Click Mini | 279 SAR | ${hits[1].url} |`].join('\n'));
  await thinks(page, '-pick');
  await reply(page, '-pick', 'Logitech MX Master 3S, because it is the most comfortable for long days.');
  await calls(page, 'ask_save_deck');
  await expect(page.locator('.ask-tally')).toHaveText('2 of 3 done');
  await expect(page.locator('.ask-made')).toContainText('.xlsx');
}
const searchScenario = () => {
  const hits = [
    { title: 'Best wireless mice 2026', url: 'https://reviews.example.org/best-wireless-mice', snippet: 'Logitech MX Master 3S and Razer Pro Click Mini tested.' },
    { title: 'Razer Pro Click Mini review', url: 'https://shop.example.com/razer-pro-click-mini', snippet: 'Razer Pro Click Mini, 279 SAR.' },
  ];
  const pages = {
    [hits[0].url]: { url: hits[0].url, title: hits[0].title, text: 'Logitech MX Master 3S costs 399 SAR and is the most comfortable. Razer Pro Click Mini costs 279 SAR.' },
    [hits[1].url]: { url: hits[1].url, title: hits[1].title, text: 'Razer Pro Click Mini is small and quiet. 279 SAR.' },
  };
  return { hits, pages, files: [] };
};
const openIslandWith = async (windows, scenario) => {
  const page = await windows.open('ask=1', scenario, { listens: 6 });
  page.__hits = scenario.hits;
  return page;
};

/** Every pair on the island, in every look, on both sides, with every accent; returns the weakest of each kind. */
async function readEveryLook(windows, page, sides, label) {
  const weakest = new Map();
  let read = 0;
  const failures = [];
  for (const look of LOOKS) {
    for (const theme of sides) {
      for (const accent of ACCENTS) {
        // Monochrome has no colour to give up: a chosen accent changes nothing there.
        if (look === 'mono' && accent !== 'look') continue;
        await windows.choose({ look, theme, accent });
        await shows(page, { look, theme: label === 'notch' ? 'dark' : theme, accent });
        const pairs = await page.evaluate(readability);
        read += 1;
        for (const { what, ratio, least } of pairs) {
          const before = weakest.get(what);
          if (!before || ratio < before.ratio) weakest.set(what, { ratio, where: `${look}, ${theme}, accent ${accent}` });
          if (ratio < least) failures.push(`${what}: ${ratio.toFixed(2)} to 1 (needs ${least}) in ${look}, ${theme}, accent ${accent}`);
        }
      }
    }
  }
  if (failures.length) {
    throw new Error(`${label}: ${failures.length} pairs do not read:\n  ${failures.slice(0, 40).join('\n  ')}\nthe weakest of each: ${said(weakest, 99)}`);
  }
  return { read, weakest };
}
const said = (weakest, most = 4) =>
  [...weakest]
    .sort((a, b) => a[1].ratio - b[1].ratio)
    .slice(0, most)
    .map(([what, { ratio, where }]) => `${what} ${ratio.toFixed(2)} (${where})`)
    .join('; ');

// 1. The island takes the look and its side, the card's own parts are drawn in them, and a choice made
// in another window reaches it at once.
{
  const windows = await app('light');
  await windows.choose({ look: 'zood', theme: 'light' });
  const page = await openIslandWith(windows, searchScenario());
  await threeThings(page);
  await shows(page, { look: 'zood', theme: 'light' });
  const day = await page.evaluate(palette);
  check(day.card === day.window && day.surface === day.window, `the island is not the look's window colour by day: ${day.card} and ${day.window}`);
  check(day.cardInk === day.label, `the island's words are not the look's text colour: ${day.cardInk} and ${day.label}`);
  check(day.note === day.quiet && day.aLink === day.link && day.tick === day.good && day.cross === day.bad, `a part of the card is not drawn in the island's colours: ${JSON.stringify(day)}`);
  check(day.card === 'rgb(245, 241, 237)' && day.label === 'rgb(4, 30, 66)', `ZOOD's own look by day is paper and navy: ${day.card}, ${day.label}`);
  await wallpaper(page, DAY);
  await shoot(page, 'island-zood-day');

  // The same card, the look's dark side chosen in Settings: no reload, the storage event is all there is.
  await windows.choose({ look: 'zood', theme: 'dark' });
  await shows(page, { look: 'zood', theme: 'dark' });
  const night = await page.evaluate(palette);
  check(night.card === 'rgb(17, 41, 75)' && night.label === 'rgb(245, 241, 237)', `ZOOD's own look by night is navy and paper: ${night.card}, ${night.label}`);
  check(night.tick !== day.tick && night.cross !== day.cross && night.link !== day.link, 'the tick, the cross and the links did not change with the side');
  await wallpaper(page, NIGHT);
  await shoot(page, 'island-zood-night');

  // A premium theme, then a chosen accent over it.
  await windows.choose({ look: 'garden', theme: 'dark' });
  await shows(page, { look: 'garden', theme: 'dark' });
  const garden = await page.evaluate(palette);
  check(garden.card === 'rgb(6, 17, 12)' && garden.accent === 'rgb(192, 38, 42)', `Night garden is forest green with crimson: ${garden.card}, ${garden.accent}`);
  await shoot(page, 'island-garden-night');
  await windows.choose({ look: 'garden', theme: 'dark', accent: 'green' });
  await shows(page, { look: 'garden', theme: 'dark', accent: 'green' });
  const green = await page.evaluate(palette);
  check(green.accent !== garden.accent && green.link !== garden.link, 'an accent chosen in Settings did not reach the island');
  for (const [look, theme, sheet] of [['lantern', 'light', DAY], ['amethyst', 'dark', NIGHT], ['mono', 'light', DAY], ['glass', 'light', DAY], ['glass', 'dark', NIGHT], ['atlas', 'light', DAY], ['walnut', 'dark', NIGHT]]) {
    await windows.choose({ look, theme });
    await shows(page, { look, theme });
    await wallpaper(page, sheet);
    await shoot(page, `island-${look}-${theme === 'light' ? 'day' : 'night'}`);
  }

  // With nothing chosen for the side, the island follows the system's, as the app does.
  await windows.choose({ look: 'zood', theme: 'system' });
  await shows(page, { look: 'zood', theme: 'system' });
  check((await page.evaluate(palette)).card === day.card, 'with the system on its light side, the island is not');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect.poll(async () => (await page.evaluate(palette)).card).toBe(night.card);
  await page.emulateMedia({ colorScheme: 'light' });
  console.log('ok: the island is drawn in the look and its side, and follows a choice made in Settings at once (ZOOD by day and by night, Night garden, a chosen accent, the system’s side)');

  // 2. Every pair reads, in every look, on both sides, with every accent.
  const { read, weakest } = await readEveryLook(windows, page, SIDES, 'the island');
  console.log(`ok: the island reads in all ${read} looks, sides and accents. The weakest pairs: ${said(weakest)}`);
  await windows.context.close();
}

// 3. Under a MacBook's notch the island is the notch's black, on the look's dark side whatever was chosen.
{
  const windows = await app('light');
  await windows.choose({ look: 'lantern', theme: 'light' });
  const page = await openIslandWith(windows, { ...searchScenario(), notch: { width: 190, height: 32 } });
  await threeThings(page);
  await shows(page, { look: 'lantern', theme: 'dark' });
  await expect(page.locator('.ask-island')).toHaveClass(/has-notch/);
  const notch = await page.evaluate(palette);
  check(notch.card === 'rgb(0, 0, 0)', `under the notch the island is not black: ${notch.card}`);
  check(notch.label === 'rgb(247, 235, 211)' && notch.accent === 'rgb(200, 121, 44)', `under the notch the ink and the accent are not the look's dark side: ${notch.label}, ${notch.accent}`);
  await wallpaper(page, DAY);
  await shoot(page, 'island-notch-lantern');
  const { read, weakest } = await readEveryLook(windows, page, ['light'], 'notch');
  // The next time the app runs, the island is black under the notch from its first frame: before the
  // host has said where the notch is (here it never does), it is drawn from what was true last time.
  await windows.choose({ look: 'lantern', theme: 'light' });
  const again = await windows.open('ask=1', { notch: { width: 190, height: 32 }, holds: ['ask_notch'] }, { listens: 6, height: 300 });
  await again.evaluate(() => globalThis.__emit('ask://tap', { kind: 'type', screen: false }));
  await expect(again.locator('.ask-island')).toBeVisible();
  check((await again.evaluate(() => globalThis.__held())).includes('ask_notch'), 'the host answered where the notch is, so this is not the first frame');
  await expect(again.locator('.ask-island')).toHaveClass(/has-notch/);
  await shows(again, { look: 'lantern', theme: 'dark' });
  check((await again.evaluate(palette)).card === 'rgb(0, 0, 0)', 'before the host answers, the island is not black under the notch');
  // On a screen with no notch the host says so, and the island is the look's own again, on the side that was chosen.
  await again.evaluate(() => globalThis.__release('ask_notch', null));
  await shows(again, { look: 'lantern', theme: 'light' });
  await expect(again.locator('.ask-island')).not.toHaveClass(/has-notch/);
  check((await again.evaluate(palette)).card === 'rgb(250, 243, 228)', 'on a screen with no notch the island is not the look’s own surface');
  console.log(`ok: under the notch the island is black in all ${read} looks and accents, and reads; it is black there from its first frame, and the look's own on a screen with no notch. The weakest pairs: ${said(weakest)}`);
  await windows.context.close();
}

// 4. Listening and typing: the orb, the wave, the box and its button in the look.
{
  const windows = await app('light');
  await windows.choose({ look: 'garden', theme: 'light' });
  const page = await windows.open('ask=1', {}, { listens: 6, height: 300 });
  await page.evaluate(() => globalThis.__emit('ask://listen', { screen: false }));
  for (const level of [0.3, 0.8, 0.5, 0.9, 0.6, 0.7]) await page.evaluate((value) => globalThis.__emit('ask://level', value), level);
  await expect(page.locator('.ask-island')).toBeVisible();
  await shows(page, { look: 'garden', theme: 'light' });
  const orb = await page.evaluate(() => {
    const style = globalThis.getComputedStyle(globalThis.document.querySelector('.ask-orb'));
    return { image: style.backgroundImage, ink: style.color };
  });
  check(orb.image.includes('radial-gradient') && !orb.image.includes('174, 139, 102'), `the orb is still bronze: ${orb.image}`);
  await wallpaper(page, DAY);
  await shoot(page, 'island-listening-garden-day');
  await page.evaluate(() => globalThis.__emit('ask://tap', { kind: 'type', screen: false }));
  await page.locator('.ask-type textarea').fill('summarise this page');
  await shoot(page, 'island-typing-garden-day');
  await windows.choose({ look: 'silver', theme: 'dark' });
  await shows(page, { look: 'silver', theme: 'dark' });
  await wallpaper(page, NIGHT);
  await shoot(page, 'island-typing-silver-night');
  console.log('ok: the orb, the wave, the box and its button are drawn in the look');
  await windows.context.close();
}

// 5. The bubble: the look's surface, rim and light, the mark in the accent (its own bronze in ZOOD's look), followed at once.
{
  const windows = await app('light');
  await windows.choose({ look: 'zood', theme: 'light' });
  const page = await windows.open('askbubble=1', { label: 'ask-bubble' }, { width: 72, height: 72, listens: 2 });
  await shows(page, { look: 'zood', theme: 'light' });
  // It glows while Ask ZOOD listens, and no longer: the host says both.
  for (const on of [true, false]) {
    await page.evaluate((listening) => globalThis.__emit('ask://listen', listening), on);
    await expect(page.locator('.ask-bubble.is-listening')).toHaveCount(on ? 1 : 0);
  }
  const drawn = () =>
    page.evaluate(() => {
      const doc = globalThis.document;
      const style = (selector) => globalThis.getComputedStyle(doc.querySelector(selector));
      const bubble = doc.querySelector('.ask-bubble');
      const probe = doc.createElement('span');
      bubble.append(probe);
      const colour = (expr) => {
        probe.style.color = expr;
        return globalThis.getComputedStyle(probe).color;
      };
      const found = {
        surface: style('.ask-bubble').backgroundImage,
        rim: style('.ask-bubble').borderTopColor,
        mark: ['hi', 'mid', 'lo'].map((stop) => style(`.zood-mark-${stop}`).stopColor),
        accent: colour('var(--accent)'),
        window: colour('var(--window-background)'),
      };
      probe.remove();
      return found;
    });
  const zood = await drawn();
  check(zood.mark.join() === 'rgb(201, 162, 124),rgb(151, 119, 86),rgb(122, 92, 63)', `in ZOOD's own look the mark is not its own bronze: ${zood.mark}`);
  check(zood.surface.includes('245, 241, 237'), `the bubble is not the look's paper by day: ${zood.surface}`);
  await wallpaper(page, DAY);
  await shoot(page, 'bubble-zood-day');
  await windows.choose({ look: 'zood', theme: 'dark' });
  await shows(page, { look: 'zood', theme: 'dark' });
  const zoodNight = await drawn();
  check(zoodNight.surface.includes('17, 41, 75') && zoodNight.mark.join() === zood.mark.join(), `the bubble is not the look's navy by night, with its bronze mark: ${zoodNight.surface}`);
  await wallpaper(page, NIGHT);
  await shoot(page, 'bubble-zood-night');

  // Every look, both sides, every accent: the mark is in the accent, and shows on the bubble.
  // A computed colour is `rgb(r, g, b)`, or `color(srgb r g b)` when it was mixed.
  const light = (colour) => {
    const mixed = colour.startsWith('color(srgb');
    const [r, g, b] = colour.match(/[\d.]+/g).slice(0, 3).map((v) => (mixed ? Number(v) : Number(v) / 255));
    const part = (v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * part(r) + 0.7152 * part(g) + 0.0722 * part(b);
  };
  let weakest = { ratio: 99, where: '' };
  let seen = 0;
  for (const look of LOOKS) {
    for (const theme of SIDES) {
      for (const accent of ACCENTS) {
        if (look === 'mono' && accent !== 'look') continue;
        await windows.choose({ look, theme, accent });
        await shows(page, { look, theme, accent });
        const now = await drawn();
        seen += 1;
        const own = look === 'zood' && accent === 'look';
        check(own || now.mark[1] !== zood.mark[1], `the mark is still bronze in ${look}, ${theme}, accent ${accent}`);
        check(/^rgb\(/.test(now.window) && /^(rgb\(|color\(srgb )/.test(now.mark[1]), `a colour did not resolve in ${look}, ${theme}: ${now.window}, ${now.mark[1]}`);
        const [hi, lo] = [light(now.mark[1]), light(now.window)].sort((a, b) => b - a);
        const ratio = (hi + 0.05) / (lo + 0.05);
        if (ratio < weakest.ratio) weakest = { ratio, where: `${look}, ${theme}, accent ${accent}` };
        check(ratio >= 3, `the mark does not show on the bubble in ${look}, ${theme}, accent ${accent}: ${ratio.toFixed(2)} to 1`);
      }
    }
  }
  for (const [look, theme, sheet] of [['garden', 'dark', NIGHT], ['lantern', 'light', DAY], ['amethyst', 'dark', NIGHT], ['mono', 'light', DAY], ['glass', 'light', DAY], ['atlas', 'light', DAY]]) {
    await windows.choose({ look, theme });
    await shows(page, { look, theme });
    await wallpaper(page, sheet);
    await shoot(page, `bubble-${look}-${theme === 'light' ? 'day' : 'night'}`);
  }
  // While Ask ZOOD listens it glows in the accent.
  await page.evaluate(() => globalThis.__emit('ask://listen', { screen: false }));
  await expect(page.locator('.ask-bubble')).toHaveClass(/is-listening/);
  await shoot(page, 'bubble-atlas-day-listening');
  console.log(`ok: the bubble is drawn in all ${seen} looks, sides and accents, its mark in the accent (its own bronze in ZOOD's look). The mark shows least at ${weakest.ratio.toFixed(2)} to 1 (${weakest.where})`);
  await windows.context.close();
}

// 6. The glow and the pointer are light on the screen: the look's accent from its dark side, whatever side was chosen.
{
  const windows = await app('light');
  await windows.choose({ look: 'zood', theme: 'light' });
  const glow = await windows.open('askglow=1', { label: 'ask-glow' }, { width: 640, height: 400, listens: 2 });
  await shows(glow, { look: 'zood', theme: 'dark' });
  const band = () => glow.evaluate(() => globalThis.getComputedStyle(globalThis.document.querySelector('.ask-glow-spin')).backgroundImage);
  check((await band()).includes('conic-gradient') && (await band()).includes('232, 184, 120'), `in ZOOD's own look the glow is not its gold: ${await band()}`);
  await glow.evaluate(() => globalThis.__emit('ask://level', 0.7));
  await wallpaper(glow, NIGHT);
  await shoot(glow, 'glow-zood');
  for (const look of LOOKS) {
    for (const accent of ['look', 'purple']) {
      if (look === 'mono' && accent !== 'look') continue;
      await windows.choose({ look, theme: 'light', accent });
      await shows(glow, { look, theme: 'dark', accent });
      const now = await band();
      check(now.includes('conic-gradient'), `the glow has no band in ${look}, accent ${accent}: ${now}`);
      check((look === 'zood' && accent === 'look') || !now.includes('232, 184, 120'), `the glow is still ZOOD's gold in ${look}, accent ${accent}`);
    }
  }
  for (const look of ['garden', 'amethyst', 'lantern', 'mono']) {
    await windows.choose({ look, theme: 'light' });
    await shows(glow, { look, theme: 'dark' });
    await shoot(glow, `glow-${look}`);
  }

  await windows.choose({ look: 'amethyst', theme: 'light' });
  const point = await windows.open('askpoint=1', { label: 'ask-point' }, { width: 640, height: 400, listens: 1 });
  await shows(point, { look: 'amethyst', theme: 'dark' });
  await point.evaluate(() => globalThis.__emit('ask://point', { x: 0.4, y: 0.4, label: 'Click Insert', guide: true }));
  await expect(point.locator('.ask-guide-label')).toHaveText('Click Insert');
  const arrow = await point.evaluate(() => {
    const doc = globalThis.document;
    const label = globalThis.getComputedStyle(doc.querySelector('.ask-guide-label'));
    return { fill: globalThis.getComputedStyle(doc.querySelector('.ask-guide-arrow path')).fill, ink: label.color, back: label.backgroundColor };
  });
  check(arrow.fill === 'rgb(0, 229, 255)', `the pointer is not the look's accent: ${arrow.fill}`);
  check(arrow.ink === 'rgb(242, 237, 249)' && arrow.back === 'rgb(9, 7, 13)', `the pointer's label is not the look's dark side: ${arrow.ink} on ${arrow.back}`);
  await wallpaper(point, DAY);
  // The label comes in after the pointer has landed.
  await point.waitForTimeout(900);
  await shoot(point, 'pointer-amethyst');
  console.log('ok: the glow and the pointer are light in the look’s accent, from its dark side, in every look');
  await windows.context.close();
}

// 7. An engine that cannot mix colours: the island is still a card in the look's own colours, with
// words that read and a filled button, the bubble still shows its mark, and the glow and the pointer
// still give light.
{
  const windows = await app('light', { mixes: false });
  await windows.choose({ look: 'garden', theme: 'dark' });
  const page = await openIslandWith(windows, searchScenario());
  await threeThings(page);
  await shows(page, { look: 'garden', theme: 'dark' });
  const supported = await page.evaluate(() => globalThis.CSS.supports('color', 'no-such-mix(in srgb, red, blue)'));
  check(supported === false, 'the check did not take colour mixing away');
  const plain = () =>
    page.evaluate(() => {
      const doc = globalThis.document;
      const style = (selector, pseudo) => {
        const node = doc.querySelector(selector);
        return node ? globalThis.getComputedStyle(node, pseudo) : null;
      };
      const island = doc.querySelector('.ask-island');
      const probe = doc.createElement('span');
      island.append(probe);
      const colour = (expr) => {
        probe.style.color = expr;
        return globalThis.getComputedStyle(probe).color;
      };
      const found = {
        window: colour('var(--window-background)'),
        label: colour('var(--label)'),
        quiet: colour('var(--secondary-label)'),
        accent: colour('var(--accent)'),
        onAccent: colour('var(--accent-contrast)'),
        card: style('.ask-island').backgroundColor,
        ink: style('.ask-island').color,
        ear: style('.ask-island', '::before').backgroundImage,
        note: style('.ask-steps li.is-done .ask-step-note').color,
        link: style('.ask-shown .ask-link').color,
        tick: style('.ask-steps li.is-done .ask-step-mark').color,
        files: style('.ask-made').backgroundColor,
        quietButton: style('.ask-made .ask-cancel').backgroundColor,
      };
      probe.remove();
      return found;
    });
  const clear = 'rgba(0, 0, 0, 0)';
  for (const [look, theme] of [['garden', 'dark'], ['zood', 'light'], ['zood', 'dark'], ['glass', 'light'], ['mono', 'dark'], ['atlas', 'light']]) {
    await windows.choose({ look, theme });
    await shows(page, { look, theme });
    const now = await plain();
    const where = `with no colour mixing, in ${look}, ${theme}`;
    check(now.card === now.window && now.card !== clear, `${where}: the island has no surface: ${now.card}`);
    check(now.ink === now.label, `${where}: the words are not the look's text colour: ${now.ink}`);
    check(now.ear.includes('radial-gradient'), `${where}: the ears are not drawn: ${now.ear}`);
    check(now.note === now.quiet && now.link === now.accent, `${where}: the quiet words and the links are not the look's own: ${now.note}, ${now.link}`);
    check(now.tick !== clear && now.files !== clear && now.quietButton !== clear, `${where}: a part of the card has no colour: ${JSON.stringify(now)}`);
  }
  await wallpaper(page, DAY);
  await shoot(page, 'plain-island-atlas-day');

  // The box and its button.
  const box = await windows.open('ask=1', {}, { listens: 6, height: 300 });
  await box.evaluate(() => globalThis.__emit('ask://tap', { kind: 'type', screen: false }));
  await box.locator('.ask-type textarea').fill('summarise this page');
  for (const [look, theme] of [['zood', 'dark'], ['glass', 'light'], ['garden', 'dark']]) {
    await windows.choose({ look, theme });
    await shows(box, { look, theme });
    const send = await box.evaluate(() => {
      const doc = globalThis.document;
      const button = globalThis.getComputedStyle(doc.querySelector('.ask-send'));
      const field = globalThis.getComputedStyle(doc.querySelector('.ask-type textarea'));
      const orb = globalThis.getComputedStyle(doc.querySelector('.ask-orb'));
      return { fill: button.backgroundColor, words: button.color, field: field.backgroundColor, fieldInk: field.color, orb: orb.backgroundImage, orbInk: orb.color };
    });
    const now = await box.evaluate(() => {
      const probe = globalThis.document.createElement('span');
      globalThis.document.querySelector('.ask-island').append(probe);
      const colour = (expr) => {
        probe.style.color = expr;
        return globalThis.getComputedStyle(probe).color;
      };
      const found = { accent: colour('var(--accent)'), onAccent: colour('var(--accent-contrast)'), label: colour('var(--label)') };
      probe.remove();
      return found;
    });
    const where = `with no colour mixing, in ${look}, ${theme}`;
    check(send.fill === now.accent && send.words === now.onAccent, `${where}: the button is not the look's accent with its own words: ${send.words} on ${send.fill}`);
    check(send.fieldInk === now.label && send.field !== clear, `${where}: the box is not drawn: ${send.fieldInk} on ${send.field}`);
    check(send.orb.includes('radial-gradient') && send.orbInk === now.onAccent, `${where}: the orb is not drawn: ${send.orb}`);
  }
  await wallpaper(box, NIGHT);
  await shoot(box, 'plain-typing-garden-night');

  // The bubble, the glow and the pointer.
  await windows.choose({ look: 'garden', theme: 'dark' });
  const bubble = await windows.open('askbubble=1', { label: 'ask-bubble' }, { width: 72, height: 72, listens: 2 });
  await shows(bubble, { look: 'garden', theme: 'dark' });
  const round = () =>
    bubble.evaluate(() => {
      const doc = globalThis.document;
      const style = (selector) => globalThis.getComputedStyle(doc.querySelector(selector));
      return { surface: style('.ask-bubble').backgroundColor, picture: style('.ask-bubble').backgroundImage, rim: style('.ask-bubble').borderTopColor, mark: ['hi', 'mid', 'lo'].map((stop) => style(`.zood-mark-${stop}`).stopColor) };
    });
  const gardenBubble = await round();
  check(gardenBubble.surface === 'rgb(6, 17, 12)' && gardenBubble.mark.every((stop) => stop === 'rgb(192, 38, 42)'), `with no colour mixing, the bubble is not the look's window with its mark in the accent: ${JSON.stringify(gardenBubble)}`);
  check(gardenBubble.rim !== clear, 'with no colour mixing, the bubble has no rim');
  await wallpaper(bubble, NIGHT);
  await shoot(bubble, 'plain-bubble-garden-night');
  await windows.choose({ look: 'zood', theme: 'light' });
  await shows(bubble, { look: 'zood', theme: 'light' });
  const zoodBubble = await round();
  check(zoodBubble.picture.includes('245, 241, 237') && zoodBubble.mark.join() === 'rgb(201, 162, 124),rgb(151, 119, 86),rgb(122, 92, 63)', `with no colour mixing, ZOOD's bubble is not paper with its bronze mark: ${JSON.stringify(zoodBubble)}`);

  await windows.choose({ look: 'amethyst', theme: 'light' });
  const glow = await windows.open('askglow=1', { label: 'ask-glow' }, { width: 640, height: 400, listens: 2 });
  await shows(glow, { look: 'amethyst', theme: 'dark' });
  const lit = await glow.evaluate(() => {
    const doc = globalThis.document;
    return { band: globalThis.getComputedStyle(doc.querySelector('.ask-glow-spin')).backgroundImage, haze: globalThis.getComputedStyle(doc.querySelector('.ask-glow-haze')).boxShadow };
  });
  check(lit.band.includes('conic-gradient') && lit.band.includes('232, 184, 120') && lit.haze.includes('inset'), `with no colour mixing, the glow gives no light: ${JSON.stringify(lit)}`);
  const point = await windows.open('askpoint=1', { label: 'ask-point' }, { width: 640, height: 400, listens: 1 });
  await shows(point, { look: 'amethyst', theme: 'dark' });
  await point.evaluate(() => globalThis.__emit('ask://point', { x: 0.4, y: 0.4, label: 'Click Insert', guide: true }));
  await expect(point.locator('.ask-guide-label')).toHaveText('Click Insert');
  const arrow = await point.evaluate(() => {
    const doc = globalThis.document;
    const label = globalThis.getComputedStyle(doc.querySelector('.ask-guide-label'));
    const ripple = globalThis.getComputedStyle(doc.querySelector('.ask-guide-ripple'));
    return { fill: globalThis.getComputedStyle(doc.querySelector('.ask-guide-arrow path')).fill, ink: label.color, back: label.backgroundColor, rim: label.borderTopColor, ripple: ripple.borderTopColor };
  });
  check(arrow.fill === 'rgb(0, 229, 255)' && arrow.ripple === 'rgb(0, 229, 255)' && arrow.rim === 'rgb(0, 229, 255)', `with no colour mixing, the pointer is not the look's accent: ${JSON.stringify(arrow)}`);
  check(arrow.ink === 'rgb(242, 237, 249)' && arrow.back === 'rgb(9, 7, 13)', `with no colour mixing, the pointer's label is not drawn: ${JSON.stringify(arrow)}`);
  console.log('ok: on an engine that cannot mix colours the island, the bubble, the glow and the pointer are still drawn in the look’s own colours, and read');
  await windows.context.close();
}

await browser.close();
close();
console.log('ask-theme: all passed');
