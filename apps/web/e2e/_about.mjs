import { start, open, section } from './_host.mjs';
const { server, browser } = await start();
const out = process.env.OUT ?? '/tmp/sw';
for (const [lang, width, height] of [['ar', 720, 520], ['en', 1400, 1000]]) {
  const { ctx, page } = await open(browser, { lang, width, height });
  await section(page, 'about');
  const d = page.locator('.prefs-notices'); await d.locator('summary').scrollIntoViewIfNeeded(); await d.locator('summary').click(); await page.waitForTimeout(300);
  await page.screenshot({ path: `${out}/about-open-${lang}-${width}.png` });
  console.log(lang, width, JSON.stringify(await page.evaluate(() => { const r = (s) => { const b = document.querySelector(s).getBoundingClientRect(); return [Math.round(b.width), Math.round(b.height)]; }; const u = document.querySelector('.prefs-notices ul'); return { details: r('.prefs-notices'), ul: r('.prefs-notices ul'), sw: u.scrollWidth, cw: u.clientWidth, row: r('.prefs-row:has(.prefs-notices)') }; })));
  await section(page, 'viewing');
  await page.locator('.tp-slot-hint').first().scrollIntoViewIfNeeded(); await page.waitForTimeout(200);
  await page.screenshot({ path: `${out}/viewing-tabs-${lang}-${width}.png` });
  await ctx.close();
}
await browser.close(); server.close();
