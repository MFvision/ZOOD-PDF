import { start, open, section } from './_host.mjs';
import { mkdirSync } from 'node:fs';
const out = process.env.OUT ?? '/tmp/sw/act2'; mkdirSync(out, { recursive: true });
const { server, browser } = await start();
const state = (page) => page.evaluate(() => {
  const b = document.querySelector('.board-island'); if (!b) return null;
  const zones = {}; for (const z of b.querySelectorAll('[data-board-zone]')) zones[z.dataset.boardZone] = [...z.querySelectorAll('[data-board-item]')].map((e) => e.dataset.boardItem);
  const all = Object.values(zones).flat();
  return { zones: Object.fromEntries(Object.entries(zones).map(([k, v]) => [k, v.length])), z: zones, count: all.length, dup: all.filter((x, i) => all.indexOf(x) !== i), ghosts: document.querySelectorAll('.board-ghost').length, stuck: document.querySelectorAll('.is-dragged,.is-over,.is-dragging').length };
});
const box = async (loc) => { const b = await loc.boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
const log = (...a) => console.log(...a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))));
for (const [lang, width, height] of [['ar', 720, 520], ['en', 1400, 1000]]) {
  const tag = `${lang}-${width}`;
  const { ctx, page } = await open(browser, { lang, width, height });
  page.on('pageerror', (e) => log('PAGEERROR', String(e)));
  await section(page, 'quick'); await page.waitForTimeout(500);
  const board = page.locator('.board-island');
  const item = (id) => board.locator(`[data-board-item="${id}"]`);
  const zone = (id) => board.locator(`[data-board-zone="${id}"]`);
  const pg = page.locator('.prefs-page');
  // real-person drag: press on a visible tile, move toward the page's bottom edge and wait for the page to scroll the tray under the pointer
  let s = await state(page);
  await item(s.z.big[0]).scrollIntoViewIfNeeded(); await pg.evaluate((e) => e.scrollBy(0, -60)); await page.waitForTimeout(200);
  const a = await box(item(s.z.big[0])); const pb = await pg.boundingBox();
  await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(a.x + 10, a.y + 20, { steps: 3 });
  await page.mouse.move(a.x, a.y + 60, { steps: 4 }); await page.waitForTimeout(200);
  await page.screenshot({ path: `${out}/${tag}-01-ghost.png` });
  log(tag, 'ghost vs pointer', await page.evaluate(() => { const g = document.querySelector('.board-ghost'); const b = g.getBoundingClientRect(); const top = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return { cx: b.left + b.width / 2, cy: b.top + b.height / 2, w: b.width, h: b.height, open: g.matches(':popover-open'), parent: g.parentElement.tagName }; }), { x: a.x, y: a.y + 60 });
  const scroll0 = await pg.evaluate((e) => e.scrollTop);
  await page.mouse.move(a.x, pb.y + pb.height - 12, { steps: 6 });
  for (let i = 0; i < 60; i++) { await page.waitForTimeout(50); const t = await zone('tray').boundingBox(); if (t && t.y + t.height / 2 < pb.y + pb.height - 14 && t.y > pb.y) break; }
  log(tag, 'auto-scrolled by', (await pg.evaluate((e) => e.scrollTop)) - scroll0);
  const t = await box(zone('tray')); await page.mouse.move(t.x, t.y, { steps: 5 }); await page.waitForTimeout(150);
  await page.screenshot({ path: `${out}/${tag}-02-over-tray.png` });
  await page.mouse.up(); await page.waitForTimeout(450);
  s = await state(page); log(tag, 'big->tray with autoscroll', s.zones, s.dup, s.ghosts, s.stuck);
  await page.screenshot({ path: `${out}/${tag}-03-dropped.png` });
  // escape mid drag
  await item(s.z.small[0]).scrollIntoViewIfNeeded(); const c = await box(item(s.z.small[0]));
  await page.mouse.move(c.x, c.y); await page.mouse.down(); await page.mouse.move(c.x + 30, c.y + 50, { steps: 5 }); await page.keyboard.press('Escape'); await page.waitForTimeout(300);
  const s2 = await state(page); log(tag, 'escape: settings open', await page.locator('dialog.prefs-dialog').evaluate((d) => d.open), s2?.zones, s2?.ghosts, s2?.stuck, 'unchanged', JSON.stringify(s2?.z) === JSON.stringify(s.z));
  await page.mouse.move(c.x + 60, c.y + 80); await page.mouse.up(); await page.waitForTimeout(300);
  const s3 = await state(page); log(tag, 'after release', s3.zones, s3.ghosts, s3.stuck, JSON.stringify(s3.z) === JSON.stringify(s.z));
  await page.keyboard.press('Escape'); await page.waitForTimeout(400); log(tag, 'second escape closes', await page.locator('dialog.prefs-dialog').evaluate((d) => d.open));
  await page.keyboard.press('Control+,'); await page.waitForTimeout(300);
  // put away
  await section(page, 'quick'); await page.waitForTimeout(400);
  await page.locator('.putaway-grid').scrollIntoViewIfNeeded(); await page.waitForTimeout(200); await page.screenshot({ path: `${out}/${tag}-04-putaway.png` });
  await page.locator('.putaway-card').nth(2).click(); await page.locator('.putaway-editor').scrollIntoViewIfNeeded(); await page.waitForTimeout(200); await page.screenshot({ path: `${out}/${tag}-05-putaway-editor.png` });
  log(tag, 'grid', await page.locator('.putaway-grid').boundingBox(), 'editor', await page.locator('.putaway-editor').boundingBox());
  await section(page, 'about'); const d = page.locator('.prefs-notices'); await d.locator('summary').scrollIntoViewIfNeeded(); await d.locator('summary').click(); await page.waitForTimeout(300); await page.screenshot({ path: `${out}/${tag}-06-about.png` });
  await ctx.close();
}
await browser.close(); server.close();
