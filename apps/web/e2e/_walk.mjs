// throwaway: walks every settings page, screenshots, mechanical checks
import { mkdir, writeFile } from 'node:fs/promises';
import { start, open } from './_host.mjs';
const out = process.env.OUT ?? '/tmp/sw/before';
await mkdir(out, { recursive: true });
const { server, browser } = await start();
const sizes = (process.env.SIZES ?? '1400x1000,1100x700,900x600,720x520').split(',').map((s) => s.split('x').map(Number));
const langs = (process.env.LANGS ?? 'ar,en').split(',');
const themes = (process.env.THEMES ?? 'light,dark').split(',');
const report = [];
for (const lang of langs) for (const theme of themes) for (const [width, height] of sizes) {
  if (theme === 'dark' && !(width === 720 || width === 1400)) continue;
  const { ctx, page } = await open(browser, { lang, theme, width, height });
  page.on('pageerror', (e) => report.push({ lang, theme, width, error: String(e) }));
  const items = page.locator('.prefs-nav-item');
  const n = await items.count();
  for (let i = 0; i < n; i++) {
    await items.nth(i).scrollIntoViewIfNeeded();
    await items.nth(i).click();
    await page.waitForTimeout(350);
    const id = await items.nth(i).locator('.prefs-nav-icon').evaluate((e) => [...e.classList].find((c) => c.startsWith('prefs-nav-icon-')).slice(15));
    // scroll through the page, screenshot each screenful
    const pageEl = page.locator('.prefs-page');
    const { sh, ch } = await pageEl.evaluate((e) => ({ sh: e.scrollHeight, ch: e.clientHeight }));
    let k = 0;
    for (let top = 0; top < sh && k < 14; top += Math.max(100, ch - 60), k++) {
      await pageEl.evaluate((e, y) => e.scrollTo({ top: y }), top);
      await page.waitForTimeout(120);
      await page.screenshot({ path: `${out}/${lang}-${theme}-${width}-${String(i).padStart(2, '0')}${id}-${k}.png` });
    }
    const found = await page.evaluate(() => {
      const dialog = document.querySelector('.prefs-dialog') ?? document.querySelector('.prefs');
      const win = dialog.getBoundingClientRect();
      const pg = document.querySelector('.prefs-page');
      const pgBox = pg.getBoundingClientRect();
      const bad = [];
      const name = (e) => { let s = e.tagName.toLowerCase() + (e.className && typeof e.className === 'string' ? '.' + e.className.trim().split(/\s+/).join('.') : ''); return s + ' "' + (e.textContent ?? '').trim().slice(0, 30) + '"'; };
      if (document.documentElement.scrollWidth > innerWidth + 1) bad.push('DOC horizontal overflow ' + document.documentElement.scrollWidth);
      if (win.left < -1 || win.right > innerWidth + 1 || win.top < -1 || win.bottom > innerHeight + 1) bad.push(`DIALOG outside viewport ${Math.round(win.left)},${Math.round(win.top)},${Math.round(win.right)},${Math.round(win.bottom)}`);
      for (const e of dialog.querySelectorAll('*')) {
        const cs = getComputedStyle(e); if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        const b = e.getBoundingClientRect(); if (!b.width || !b.height) continue;
        if (e.closest('.board-said, .sr-only, .visually-hidden')) continue;
        if (e.scrollWidth > e.clientWidth + 1 && cs.overflowX !== 'visible' && e.clientWidth > 0) bad.push(`HSCROLL(${cs.overflowX}) ${e.scrollWidth}>${e.clientWidth} ${name(e)}`);
        if (e !== pg && e.scrollHeight > e.clientHeight + 1 && ['auto', 'scroll'].includes(cs.overflowY) && pg.contains(e)) bad.push(`NESTED-VSCROLL ${name(e)}`);
        if (pg.contains(e) && (b.left < pgBox.left - 1 || b.right > pgBox.right + 1)) bad.push(`OUTSIDE-PAGE ${Math.round(b.left - pgBox.left)}/${Math.round(b.right - pgBox.right)} ${name(e)}`);
        const own = [...e.childNodes].filter((c) => c.nodeType === 3 && c.textContent.trim().length > 1);
        if (own.length) {
          const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4;
          const r = document.createRange(); r.selectNodeContents(own[0]); const tb = r.getBoundingClientRect();
          if (tb.height > 3 * lh && tb.width < 40) bad.push(`LETTER-COLUMN ${Math.round(tb.width)}x${Math.round(tb.height)} ${name(e)}`);
          if (tb.height > 4.5 * lh && tb.width < 90) bad.push(`NARROW-TEXT ${Math.round(tb.width)}x${Math.round(tb.height)} ${name(e)}`);
          if (tb.width > b.width + 2 && cs.overflow === 'visible' && cs.display !== 'inline') bad.push(`TEXT-SPILL ${Math.round(tb.width)}>${Math.round(b.width)} ${name(e)}`);
        }
      }
      // board: overlapping siblings
      for (const z of dialog.querySelectorAll('.board-zone:not(.board-zone-ring)')) {
        const kids = [...z.querySelectorAll('[data-board-item]')].map((k) => [k, k.getBoundingClientRect()]);
        const zb = z.getBoundingClientRect();
        for (let a = 0; a < kids.length; a++) {
          const [ea, ba] = kids[a];
          if (ba.left < zb.left - 1 || ba.right > zb.right + 1) bad.push(`ITEM-OUTSIDE-ZONE ${name(ea)}`);
          if (ea.scrollWidth > ea.clientWidth + 1) bad.push(`ITEM-CLIPPED ${ea.scrollWidth}>${ea.clientWidth} ${name(ea)}`);
          for (let c = a + 1; c < kids.length; c++) { const bb = kids[c][1]; const ox = Math.min(ba.right, bb.right) - Math.max(ba.left, bb.left); const oy = Math.min(ba.bottom, bb.bottom) - Math.max(ba.top, bb.top); if (ox > 1 && oy > 1) bad.push(`OVERLAP ${name(ea)} x ${name(kids[c][0])}`); }
        }
      }
      for (const z of dialog.querySelectorAll('.board-zone-ring')) {
        const kids = [...z.querySelectorAll('[data-board-item]')].map((k) => [k, k.getBoundingClientRect()]);
        for (let a = 0; a < kids.length; a++) for (let c = a + 1; c < kids.length; c++) { const ba = kids[a][1], bb = kids[c][1]; const ox = Math.min(ba.right, bb.right) - Math.max(ba.left, bb.left); const oy = Math.min(ba.bottom, bb.bottom) - Math.max(ba.top, bb.top); if (ox > 3 && oy > 3) bad.push(`RING-OVERLAP ${name(kids[a][0])} x ${name(kids[c][0])}`); }
      }
      return [...new Set(bad)];
    });
    if (found.length) report.push({ lang, theme, size: `${width}x${height}`, page: id, found });
  }
  const unknown = await page.evaluate(() => [...new Set(globalThis.__unknown)]);
  report.push({ lang, theme, width, unknown });
  await ctx.close();
}
await writeFile(`${out}/report.json`, JSON.stringify(report, null, 1));
await browser.close(); server.close();
