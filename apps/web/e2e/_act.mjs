// throwaway: the interactions, with a picture and a state check after each
import { start, open, section } from './_host.mjs';
import { mkdirSync } from 'node:fs';
const out = process.env.OUT ?? '/tmp/sw/act'; mkdirSync(out, { recursive: true });
const { server, browser } = await start();
const state = (page) => page.evaluate(() => {
  const b = document.querySelector('.board-island'); if (!b) return null;
  const zones = {}; for (const z of b.querySelectorAll('[data-board-zone]')) zones[z.dataset.boardZone] = [...z.querySelectorAll('[data-board-item]')].map((e) => e.dataset.boardItem);
  const all = Object.values(zones).flat();
  const bb = b.getBoundingClientRect();
  return { zones, count: all.length, dup: all.filter((x, i) => all.indexOf(x) !== i), ghosts: document.querySelectorAll('.board-ghost').length, dragged: document.querySelectorAll('.is-dragged').length, over: document.querySelectorAll('.is-over,.is-open').length, dragging: document.querySelectorAll('.is-dragging').length, box: [Math.round(bb.width), Math.round(bb.height)], stored: (() => { const s = JSON.parse(localStorage.getItem('zood.settings') ?? '{}'); return { big: s.dropBig, small: s.dropSmall, pills: s.dropPills, auto: s.dropAuto }; })() };
});
const centre = async (loc) => { await loc.scrollIntoViewIfNeeded(); const b = await loc.boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
async function drag(page, from, to, { steps = 12, release = true } = {}) {
  const a = await centre(from);
  await page.mouse.move(a.x, a.y); await page.mouse.down();
  const b = await centre(to); // may have scrolled; recompute a
  const a2 = await centre(from);
  await page.mouse.move(a2.x, a2.y);
  const bb = await centre(to);
  await page.mouse.move(bb.x, bb.y, { steps });
  await page.waitForTimeout(150);
  if (release) { await page.mouse.up(); await page.waitForTimeout(400); }
}
const log = (...a) => console.log(...a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))));
for (const [lang, width, height] of [['ar', 720, 520], ['en', 1400, 1000]]) {
  const tag = `${lang}-${width}`;
  const { ctx, page } = await open(browser, { lang, width, height });
  page.on('pageerror', (e) => log('PAGEERROR', String(e)));
  await section(page, 'quick'); await page.waitForTimeout(500);
  const board = page.locator('.board-island');
  const shot = async (name, loc = board) => { await loc.scrollIntoViewIfNeeded().catch(() => {}); await page.waitForTimeout(350); await page.screenshot({ path: `${out}/${tag}-${name}.png` }); };
  const item = (id) => board.locator(`[data-board-item="${id}"]`);
  const zone = (id) => board.locator(`[data-board-zone="${id}"]`);
  let s = await state(page); log(tag, 'start', s); const total = s.count;
  await shot('00-start');
  // 1 a small chip into the (full) big row
  const small0 = s.zones.small[0], big0 = s.zones.big[0];
  await drag(page, item(small0), item(big0), { release: false }); await page.screenshot({ path: `${out}/${tag}-01-mid-drag.png` }); log(tag, 'mid', await state(page));
  await page.mouse.up(); await page.waitForTimeout(400);
  s = await state(page); log(tag, 'small->big', s); await shot('02-small-to-big');
  // 2 a big tile into the small row
  await drag(page, item(s.zones.big[1]), zone('small')); s = await state(page); log(tag, 'big->small', s); await shot('03-big-to-small');
  // 3 empty the big row entirely into the tray
  for (const id of [...s.zones.big]) { await drag(page, item(id), zone('tray')); }
  s = await state(page); log(tag, 'big emptied', s); await shot('04-big-empty');
  // 4 empty pills and small too
  for (const id of [...s.zones.pills]) await drag(page, item(id), zone('tray'));
  s = await state(page);
  for (const id of [...s.zones.small]) await drag(page, item(id), zone('tray'));
  s = await state(page); log(tag, 'all in tray', s); await shot('05-all-tray'); await shot('05b-tray', zone('tray'));
  // 5 back from tray into big
  for (const id of s.zones.tray.slice(0, 5)) await drag(page, item(id), zone('big'));
  s = await state(page); log(tag, 'tray->big x5', s); await shot('06-tray-to-big');
  // 6 keyboard
  await item(s.zones.big[0]).focus(); await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Delete'); await page.waitForTimeout(300);
  s = await state(page); log(tag, 'keys', s);
  // 7 tap, tap
  await item(s.zones.tray[0]).click(); await page.waitForTimeout(100); await shot('07-held'); await zone('small').click({ position: { x: 5, y: 5 } }); await page.waitForTimeout(300);
  s = await state(page); log(tag, 'tap', s);
  // 8 drag out of the board and release outside the window; drag then Escape; drag and leave
  await drag(page, item(s.zones.big[0]), page.locator('.prefs-nav'), {}); s = await state(page); log(tag, 'dropped on nav', s);
  const a = await centre(item(s.zones.big[0])); await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(a.x + 40, a.y + 30, { steps: 4 }); await page.keyboard.press('Escape'); await page.waitForTimeout(300);
  log(tag, 'escape mid drag: settings open?', await page.locator('.prefs').isVisible(), await state(page)); await page.screenshot({ path: `${out}/${tag}-08-escape-mid-drag.png` });
  await page.mouse.up(); await page.waitForTimeout(300);
  if (!(await page.locator('.prefs').isVisible())) { await page.keyboard.press('Control+,'); await section(page, 'quick'); }
  // 8b wheel-scroll during drag
  s = await state(page);
  if (s.zones.big[0]) { const c = await centre(item(s.zones.big[0])); await page.mouse.move(c.x, c.y); await page.mouse.down(); await page.mouse.move(c.x + 30, c.y + 30, { steps: 3 }); await page.mouse.wheel(0, 300); await page.waitForTimeout(200); await page.mouse.move(c.x + 35, c.y + 35); await page.screenshot({ path: `${out}/${tag}-09-wheel-mid-drag.png` }); await page.mouse.up(); await page.waitForTimeout(300); log(tag, 'wheel mid drag', await state(page)); }
  // 9 reset
  await page.locator('.prefs-group', { has: board }).locator('.prefs-button').last().click(); await page.waitForTimeout(400);
  s = await state(page); log(tag, 'reset', s, 'total was', total); await shot('10-reset');
  // 10 put away: open a card
  const card = page.locator('.putaway-card').nth(2);
  if (await card.count()) { await card.scrollIntoViewIfNeeded(); await card.click(); await page.waitForTimeout(300); await page.locator('.putaway-editor').scrollIntoViewIfNeeded(); await page.screenshot({ path: `${out}/${tag}-11-putaway-editor.png` });
    log(tag, 'editor box', await page.locator('.putaway-editor').boundingBox(), 'grid', await page.locator('.putaway-grid').boundingBox(), 'page', await page.locator('.prefs-page').boundingBox()); }
  // 11 ring shortcut
  const ringRow = page.locator('.prefs-row', { has: page.locator('.prefs-shortcut') }).first();
  await ringRow.scrollIntoViewIfNeeded(); await ringRow.locator('.prefs-button').click(); await page.waitForTimeout(150); await page.screenshot({ path: `${out}/${tag}-12-ring-listening.png` });
  await page.keyboard.press('Control+Shift+Alt+F9'); await page.waitForTimeout(300); await ringRow.scrollIntoViewIfNeeded(); await page.screenshot({ path: `${out}/${tag}-13-ring-recorded.png` });
  log(tag, 'ring row', await ringRow.innerText(), await ringRow.boundingBox());
  // 12 shortcuts page
  await section(page, 'shortcuts');
  const rows = page.locator('.prefs-page .prefs-row');
  log(tag, 'shortcut rows', await rows.count());
  const first = rows.nth(0), second = rows.nth(1);
  const k2 = await second.locator('kbd').innerText();
  await first.locator('.prefs-button').click(); await page.waitForTimeout(100);
  await page.keyboard.press(k2.replace(/\s/g, '').replace('Ctrl', 'Control')); await page.waitForTimeout(300); await page.screenshot({ path: `${out}/${tag}-14-conflict.png` });
  log(tag, 'conflict', k2, await first.innerText(), await first.boundingBox());
  await page.keyboard.press('Control+Alt+Shift+F8'); await page.waitForTimeout(300); await page.screenshot({ path: `${out}/${tag}-15-recorded.png` });
  log(tag, 'recorded', await first.innerText(), await first.boundingBox());
  // every row: record long combos to see the worst width
  for (let i = 1; i < 4; i++) { await rows.nth(i).locator('.prefs-button').click(); await page.keyboard.press('Control+Alt+Shift+F' + (i + 1)); await page.waitForTimeout(150); }
  await page.screenshot({ path: `${out}/${tag}-16-many.png` });
  log(tag, 'overflow', await page.evaluate(() => { const p = document.querySelector('.prefs-page'); const pb = p.getBoundingClientRect(); return [...p.querySelectorAll('*')].filter((e) => { const b = e.getBoundingClientRect(); return b.width && (b.left < pb.left - 1 || b.right > pb.right + 1); }).map((e) => e.className + ':' + e.textContent.slice(0, 20)).slice(0, 10); }));
  await first.locator('.prefs-link').click(); await page.waitForTimeout(200); log(tag, 'after reset one', await first.innerText());
  await ctx.close();
}
await browser.close(); server.close();
