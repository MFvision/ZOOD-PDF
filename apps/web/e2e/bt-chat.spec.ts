// Break-test of the AI chat on the desktop: the real panel and engine, the desktop's model calls stood in for.
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { desk, THREE } from './bt-desk';
const ai = (page: Page) => page.locator('.pane-end');
type S = { state: string; fail?: string; asks: Record<string, never>[]; calls: string[]; resolve: ((v: unknown) => void)[]; reject: ((v: unknown) => void)[] };
async function host(page: Page, state: 'missing' | 'ready' | 'downloading', fail = '') {
  await page.addInitScript(({ state, fail }) => {
    const s: S = { state, asks: [], calls: [], resolve: [], reject: [] }; const w = window as unknown as Record<string, unknown>; w.__ai = s;
    w.__host = {
      ai_memory_bytes: () => 8 * 1024 ** 3, ai_runtime: () => 'cpu', ai_count_tokens: (a: { text: string }) => Math.ceil(a.text.length / 2), ai_struck: () => [],
      ai_model_status: () => (s.state === 'ready' ? { state: 'ready', bytes: 1 } : s.state === 'downloading' ? { state: 'downloading', bytes: 0, received: 100e6, total: 1117e6 } : { state: 'missing', bytes: 0 }),
      ai_model_download: () => { s.calls.push('download'); if (fail) return Promise.reject(fail); s.state = 'downloading'; return new Promise((r, j) => { s.resolve.push(r); s.reject.push(j); }); },
      ai_model_cancel_download: () => { s.calls.push('stop'); s.state = 'missing'; s.reject.at(-1)?.('E_CANCELLED: the download was stopped'); return null; },
      ai_generate: (a: { request: { id: string } }) => { s.asks.push(a.request as never); return new Promise((r, j) => { s.resolve.push(r); s.reject.push(j); }); },
      ai_cancel: () => { s.calls.push('cancel'); s.reject.at(-1)?.('E_CANCELLED: stopped'); return null; },
    };
  }, { state, fail });
}
const tool = async (page: Page, name: string) => { await page.getByRole('button', { name: 'Tools', exact: true }).first().click().catch(() => undefined); await page.getByRole('button', { name, exact: true }).or(page.getByRole('menuitem', { name, exact: true })).or(page.getByRole('option', { name, exact: true })).first().click(); };
const calls = (page: Page) => page.evaluate(() => (window as unknown as { __ai: S }).__ai.calls);
const progress = (page: Page, received: number) => page.evaluate((r) => (window as unknown as { __emit: (e: string, p: unknown) => void }).__emit('warraq://ai-download', { id: 'qwen2.5-1.5b', received: r, total: 1117e6 }), received);
async function open(page: Page) { const { chooseTool } = await import('./helpers'); await desk(page, THREE); await chooseTool(page, 'AI'); }
async function back(page: Page) { const { chooseTool } = await import('./helpers'); await chooseTool(page, 'Compress'); await page.waitForTimeout(400); await chooseTool(page, 'AI'); await page.waitForTimeout(500); }
void tool;
test('A0 control: the download starts, moves and stops', async ({ page }) => {
  await host(page, 'missing'); await open(page); await ai(page).getByRole('button', { name: /^Download the on-device model/ }).click(); await progress(page, 300e6); await expect(ai(page)).toContainText('300 MB');
  await ai(page).getByRole('button', { name: 'Stop the download' }).click(); await expect.poll(() => calls(page)).toContain('stop');
});
test('A1 half-way through the download the person looks at another tool and comes back: it still moves', async ({ page }) => {
  await host(page, 'missing'); await open(page); await ai(page).getByRole('button', { name: /^Download the on-device model/ }).click(); await progress(page, 300e6); await expect(ai(page)).toContainText('300 MB'); await back(page); await progress(page, 700e6);
  await expect(ai(page)).toContainText('700 MB');
});
test('A2 and Stop still stops it', async ({ page }) => {
  await host(page, 'missing'); await open(page); await ai(page).getByRole('button', { name: /^Download the on-device model/ }).click(); await progress(page, 300e6); await back(page);
  await ai(page).getByRole('button', { name: 'Stop the download' }).click(); await expect.poll(() => calls(page), { timeout: 3000 }).toContain('stop');
});
for (const [name, fail] of [['no internet', 'E_NET: io: failed to lookup address information: Name or service not known'], ['a damaged download', 'E_VERIFY: the download did not match the catalogue (size 200, sha256 aabbccddeeff…)'], ['a full disk', 'E_IO: No space left on device (os error 28)']] as const)
  test(`A3 ${name}: said in plain words`, async ({ page }) => {
    await host(page, 'missing', fail); await open(page); await ai(page).getByRole('button', { name: /^Download the on-device model/ }).click(); const alert = ai(page).getByRole('alert').first(); await expect(alert).toBeVisible();
    expect(await alert.innerText()).not.toMatch(/E_[A-Z]+|sha256|os error|lookup/);
  });
test('A4 the file is closed while its answer is being written: the model is stopped, the next file starts clean', async ({ page }) => {
  await host(page, 'ready'); await open(page); await ai(page).getByLabel('Message').fill('Summarise this document'); await ai(page).getByLabel('Message').press('Enter');
  await expect.poll(() => page.evaluate(() => (window as unknown as { __ai: S }).__ai.asks.length)).toBeGreaterThan(0);
  await page.keyboard.press('Control+w'); await expect.poll(() => calls(page), { timeout: 5000 }).toContain('cancel');
});
test('A5 the answer fails half-way: what was written is kept', async ({ page }) => {
  await host(page, 'ready'); await open(page); await ai(page).getByLabel('Message').fill('What is this about?'); await ai(page).getByLabel('Message').press('Enter');
  await expect.poll(() => page.evaluate(() => (window as unknown as { __ai: S }).__ai.asks.length)).toBeGreaterThan(0);
  await page.evaluate(() => { const s = (window as unknown as { __ai: S }).__ai; (window as unknown as { __emit: (e: string, p: unknown) => void }).__emit('warraq://ai-token', { id: (s.asks[0] as unknown as { id: string }).id, text: 'It is about justified Arabic text' }); }); await expect(ai(page)).toContainText('It is about justified');
  await page.evaluate(() => (window as unknown as { __ai: S }).__ai.reject.at(-1)!('E_AI: the engine has stopped')); await page.waitForTimeout(500); await expect(ai(page)).toContainText('It is about justified'); await expect(ai(page)).toContainText('stopped unexpectedly');
});
test('A6 the model writes nothing at all: said', async ({ page }) => {
  await host(page, 'ready'); await open(page); await ai(page).getByLabel('Message').fill('What is this about?'); await ai(page).getByLabel('Message').press('Enter');
  await expect.poll(() => page.evaluate(() => (window as unknown as { __ai: S }).__ai.asks.length)).toBeGreaterThan(0); await page.evaluate(() => (window as unknown as { __ai: S }).__ai.resolve.at(-1)!({ text: '  ', cutOff: false, tokens: 0, ms: 1 })); await expect(ai(page).locator('.ai-turn-assistant')).toContainText(/no text/i);
});
