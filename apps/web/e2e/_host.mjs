import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { chromium } from '@playwright/test';
const dist = new URL('../node_modules/.cache/settings-walk/', import.meta.url).pathname;
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
export async function start() {
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    const file = path === '/' ? 'index.html' : path;
    try { const body = await readFile(join(dist, file)); res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }); res.end(body); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise((ok) => server.listen(4403, '127.0.0.1', ok));
  const browser = await chromium.launch({ channel: 'chrome' });
  return { server, browser };
}
export async function open(browser, { lang, theme = 'light', width, height, settings }) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  await page.addInitScript(stub);
  await page.addInitScript(([l, th, st]) => { if (sessionStorage.getItem('once')) return; sessionStorage.setItem('once', '1'); localStorage.setItem('warraq.preferences', JSON.stringify({ lang: l, theme: th })); localStorage.setItem('warraq.fontLibrary', JSON.stringify({ allowed: false })); if (st) localStorage.setItem('zood.settings', JSON.stringify(st)); }, [lang, theme, settings ?? null]);
  await page.goto('http://127.0.0.1:4403/');
  await page.locator('.shell').waitFor();
  await page.waitForTimeout(800);
  await page.keyboard.press('Control+,');
  await page.locator('.prefs').waitFor({ timeout: 10000 });
  return { ctx, page };
}
export async function section(page, id) {
  await page.locator(`.prefs-nav-item:has(.prefs-nav-icon-${id})`).click();
  await page.waitForTimeout(400);
}
export function stub() {
  Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'Win32' });
  const callbacks = new Map(); let next = 1;
  let putaway = { on: true, desktop: true, downloads: true, waitMinutes: 2, madeFollow: true, since: 0, rules: [] };
  let ring = { ring: true, background: true, scale: 1, shortcut: 'CommandOrControl+Alt+Z', dragKey: 'any', dropZone: true };
  globalThis.__unknown = [];
  globalThis.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' } },
    transformCallback(cb) { const id = next++; callbacks.set(id, cb); return id; },
    unregisterCallback(id) { callbacks.delete(id); },
    async invoke(cmd, args) {
      switch (cmd) {
        case 'plugin:event|listen': return next++;
        case 'plugin:event|unlisten': return null;
        case 'shell_menu_state': return { kind: 'registry', on: true };
        case 'shell_menu_set': return { kind: 'registry', on: args.on };
        case 'ring_settings': return ring;
        case 'ring_configure': ring = { ...ring, ...args }; return ring;
        case 'putaway_get': return putaway;
        case 'putaway_set': putaway = args.settings; return putaway;
        case 'putaway_places': return { home: 'C:\\Users\\Sami', documents: 'C:\\Users\\Sami\\Documents', pictures: 'C:\\Users\\Sami\\Pictures', videos: 'C:\\Users\\Sami\\Videos', music: 'C:\\Users\\Sami\\Music', desktop: 'C:\\Users\\Sami\\Desktop', downloads: 'C:\\Users\\Sami\\Downloads' };
        case 'system_user_name': return 'Sami';
        case 'core_version': return '0.4.42';
        case 'plugin:app|version': return '0.4.42';
        default: globalThis.__unknown.push(cmd); throw new Error('not played: ' + cmd);
      }
    },
  };
}
