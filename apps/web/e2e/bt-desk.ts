// Break-test of the PC's half of the phone remote (useRemoteController, RemoteLayer): the real interface and engine,
// the desktop host stood in for as in open-from-outside.spec.ts. Playwright config: apps/web/bt.config.ts.
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { corpus } from './helpers';
export const THREE = corpus('generated/chrome-notonaskh-justified-3pages.pdf');
export const FILES = '/mnt/project-files/break-test-editing/files/';
const PATH = 'C:\\Users\\me\\Documents\\Talk.pdf';
export type W = { __phone: (m: unknown, peer?: number) => void; __emit: (e: string, p: unknown) => void; __sent: { message: Record<string, unknown>; peer: number | null }[]; __calls: string[] };
const status = (phones: unknown[]) => ({ running: true, url: null, qr: null, codeUntil: null, address: 'http://10.0.0.2:47800/', phones, remembered: [], pcControl: false, pcControlAvailable: true, clipboard: true, clipboardAvailable: true, keepReady: false, waiting: 0, pcPairing: false, codeUsed: true });
export async function desk(page: Page, file = THREE, label = 'main', phones: unknown[] = [{ peer: 1, device: 'd', name: 'iPhone' }], settle = true) {
  await page.addInitScript(({ b64, path, label, status }) => {
    const w = window as unknown as Record<string, unknown>;
    const cbs = new Map<number, (p: unknown) => void>(); const on = new Map<string, number[]>(); let next = 1; let given = [{ path, tool: null }];
    const sent: unknown[] = []; const calls: string[] = []; w.__sent = sent; w.__calls = calls;
    const stub = { metadata: { currentWindow: { label } }, transformCallback: (c: (p: unknown) => void) => { const id = next++; cbs.set(id, c); return id; }, unregisterCallback: (id: number) => cbs.delete(id),
      invoke: (cmd: string, args: { event: string; handler: number }) => { calls.push(cmd);
        switch (cmd) {
          case 'open_requests': { const g = given; given = []; return Promise.resolve(g); }
          case 'session_load': case 'session_save': case 'plugin:event|unlisten': return Promise.resolve(null);
          case 'remote_status': return Promise.resolve(status);
          case 'remote_send': sent.push(args); return Promise.resolve(true);
          case 'remote_fullscreen': return Promise.resolve(true);
          case 'read_file_bytes': { const t = atob(b64); const u = new Uint8Array(t.length); for (let i = 0; i < t.length; i += 1) u[i] = t.charCodeAt(i); return Promise.resolve(u.buffer); }
          case 'plugin:event|listen': on.set(args.event, [...(on.get(args.event) ?? []), args.handler]); return Promise.resolve(next++);
          default: { const h = (w.__host as Record<string, (a: unknown) => unknown> | undefined)?.[cmd]; return h ? Promise.resolve(h(args)) : Promise.reject(new Error(`not played: ${cmd}`)); }
        } } };
    let shown = false; const Real = window.Worker; window.Worker = new Proxy(Real, { construct(t, p) { const m = Reflect.construct(t, p) as Worker; shown = true; return m; } });
    Object.defineProperty(window, '__TAURI_INTERNALS__', { get: () => (shown ? stub : undefined), configurable: true });
    w.__emit = (event: string, payload: unknown) => (on.get(event) ?? []).forEach((h) => cbs.get(h)?.({ event, payload }));
    w.__phone = (message: unknown, peer = 1) => (w.__emit as (e: string, p: unknown) => void)('warraq://remote-message', { peer, message });
  }, { b64: readFileSync(file).toString('base64'), path: PATH, label, status: status(phones) });
  await page.goto('/');
  await expect(page.getByRole('textbox', { name: 'Current page' })).toBeVisible({ timeout: 30_000 });
  if (!settle) return;
  await page.waitForTimeout(400);
  await page.locator('dialog.tour-dialog[open]').getByRole('button').first().waitFor({ timeout: 600 }).catch(() => undefined);
  if (await page.locator('dialog.tour-dialog[open]').count()) await page.keyboard.press('Escape');
  await phone(page, { t: 'joined' });
}
export const phone = (page: Page, m: unknown) => page.evaluate((x) => (window as unknown as W).__phone(x), m);
export const sent = (page: Page) => page.evaluate(() => (window as unknown as W).__sent.map((s) => s.message));
export const present = (page: Page) => page.getByRole('dialog', { name: 'Present mode' });
export const lastState = async (page: Page) => (await sent(page)).filter((m) => m.t === 'state').at(-1)!;

