// throwaway: full-page pictures of the Quick tools page with Put away present
import { start, open, section } from './_host.mjs';
const { server, browser } = await start();
const out = process.env.OUT ?? '/tmp/sw/quick'; (await import('node:fs')).mkdirSync(out, { recursive: true });
for (const lang of ['ar', 'en']) for (const [width, height] of [[720, 520], [1400, 1000]]) {
  const { ctx, page } = await open(browser, { lang, width, height });
  await section(page, 'quick');
  await page.waitForTimeout(500);
  const pg = page.locator('.prefs-page');
  const { sh, ch } = await pg.evaluate((e) => ({ sh: e.scrollHeight, ch: e.clientHeight }));
  let k = 0;
  for (let top = 0; top < sh; top += ch - 60, k++) { await pg.evaluate((e, y) => e.scrollTo({ top: y }), top); await page.waitForTimeout(100); await page.screenshot({ path: `${out}/${lang}-${width}-${String(k).padStart(2, '0')}.png` }); }
  console.log(lang, width, await page.evaluate(() => [...new Set(globalThis.__unknown)].join(',')));
  await ctx.close();
}
await browser.close(); server.close();
