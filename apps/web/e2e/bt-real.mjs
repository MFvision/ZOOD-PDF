// The real phone page (served by the real desktop app on Linux) driven in Chromium. Steps by files: node bt-real.mjs <url> <dir>
import { chromium } from '@playwright/test';
import { existsSync, rmSync, readFileSync } from 'node:fs';
const [url, dir] = process.argv.slice(2);
const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium', args: ['--no-proxy-server'] }); const phones = {};
const act = {
  open: async (n, u) => { const c = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, locale: 'en-US' }); const p = await c.newPage(); phones[n] = p; p.on('pageerror', (e) => console.log('page error', e.message)); await p.goto(u || url); },
  say: async (n) => console.log(n, 'shows:', (await phones[n].locator('body').innerText()).replace(/\n+/g, ' | ').slice(0, 400)),
  tap: async (n, name) => phones[n].getByRole('button', { name, exact: true }).first().tap({ timeout: 4000 }),
  tab: async (n, name) => phones[n].getByRole('tab', { name, exact: true }).first().tap({ timeout: 4000 }),
  type: async (n, w) => { await phones[n].locator('.phone-type').pressSequentially(w); },
  shot: async (n, f) => phones[n].screenshot({ path: `${dir}/shots/${f}.png` }),
  shut: async (n) => phones[n].context().close(), end: async () => { await b.close(); process.exit(0); },
};
const t0 = Date.now();
while (Date.now() - t0 < 1_200_000) { const f = `${dir}/cmd`; if (existsSync(f)) { const lines = readFileSync(f, 'utf8').trim().split('\n'); rmSync(f); for (const l of lines) { const [a, n, ...r] = l.split('~'); try { await act[a](n, ...r); console.log('ok', l.slice(0, 60)); } catch (e) { console.log('ERR', l.slice(0, 60), String(e.message).split('\n')[0]); } } console.log('--'); } await new Promise((r) => setTimeout(r, 100)); }
