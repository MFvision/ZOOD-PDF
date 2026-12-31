// Break-test of the PC's half of the phone remote (useRemoteController, RemoteLayer): the real interface and engine, desktop host stood in for (bt-desk.ts).
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { FILES, THREE, desk, lastState, phone, present, sent } from './bt-desk';
import type { W } from './bt-desk';
import { corpus } from './helpers';
void readFileSync; void FILES; void corpus;
test('R0 present, next, laser, black from the phone', async ({ page }) => {
  await desk(page); await phone(page, { t: 'present', on: true }); await expect(present(page)).toBeVisible();
  await phone(page, { t: 'next' }); await expect(present(page).getByText('Page 2 of 3')).toBeVisible();
  await phone(page, { t: 'laser', at: [0.5, 0.5] }); await expect(page.locator('.present-laser')).toBeVisible();
  await phone(page, { t: 'laser', at: null }); await expect(page.locator('.present-laser')).toBeHidden();
  await phone(page, { t: 'black', on: true }); await expect(page.locator('.present-black')).toBeVisible();
});
test('R1 the phone leaves with the laser on: the dot goes too', async ({ page }) => {
  await desk(page); await phone(page, { t: 'present', on: true }); await phone(page, { t: 'laser', at: [0.5, 0.5] }); await expect(page.locator('.present-laser')).toBeVisible();
  await phone(page, { t: 'left' }); await expect(page.locator('.present-laser')).toBeHidden();
});
test('R2 a second phone asking to pair during Present is shown to the person', async ({ page }) => {
  await desk(page); await phone(page, { t: 'present', on: true }); await expect(present(page)).toBeVisible();
  await page.evaluate(() => (window as unknown as W).__emit('warraq://remote-pair-ask', { id: 'q1', name: 'iPhone 2' })); await page.waitForTimeout(500);
  await expect(page.getByRole('button', { name: /Allow/ })).toBeVisible();
});
test('R2b and it is still there once Present ends', async ({ page }) => {
  await desk(page); await phone(page, { t: 'present', on: true }); await expect(present(page)).toBeVisible();
  await page.evaluate(() => (window as unknown as W).__emit('warraq://remote-pair-ask', { id: 'q1', name: 'iPhone 2' })); await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: /Allow/ })).toBeVisible();
});
test('R3 a question on screen when Present starts is not lost', async ({ page }) => {
  await desk(page); await page.evaluate(() => (window as unknown as W).__emit('warraq://remote-pair-ask', { id: 'q1', name: 'iPhone 2' })); await expect(page.getByRole('button', { name: /Allow/ })).toBeVisible();
  await phone(page, { t: 'present', on: true }); await expect(present(page)).toBeVisible(); await phone(page, { t: 'present', on: false }); await expect(present(page)).toBeHidden();
  await expect(page.getByRole('button', { name: /Allow/ })).toBeVisible();
});
test('R4 a second document window does not present too when the phone starts it', async ({ page, context }) => {
  await desk(page); const second = await context.newPage(); await desk(second, corpus('generated/chrome-cairo-mixed-invoice.pdf'), 'doc-1');
  await Promise.all([phone(page, { t: 'present', on: true }), phone(second, { t: 'present', on: true })]); // the host tells every window (mod.rs `tell` = app.emit)
  await expect(present(page)).toBeVisible(); await second.waitForTimeout(500); await expect(present(second)).toBeHidden({ timeout: 1000 });
});
test('R5 two quick "next" taps turn two pages', async ({ page }) => {
  await desk(page); await phone(page, { t: 'present', on: true }); await expect(present(page)).toBeVisible();
  await page.evaluate(() => { const w = window as unknown as W; w.__phone({ t: 'next' }); w.__phone({ t: 'next' }); }); await expect(present(page).getByText('Page 3 of 3')).toBeVisible();
});
test('R6 ink from another page is not kept on this one', async ({ page }) => {
  await desk(page); await phone(page, { t: 'ink', id: 'a', tool: 'pen', points: [[0.1, 0.1], [0.3, 0.1]] });
  const box = page.getByRole('textbox', { name: 'Current page' }); await box.fill('2'); await box.press('Enter'); await page.waitForTimeout(1500); console.log('box', await box.inputValue(), 'state', JSON.stringify((await lastState(page)).page)); await expect.poll(async () => (await lastState(page)).page).toBe(2);
  await phone(page, { t: 'ink', id: 'b', tool: 'pen', points: [[0.5, 0.5], [0.8, 0.5]] }); await phone(page, { t: 'present', on: true }); await expect(present(page)).toBeVisible(); await page.waitForTimeout(800);
  expect(await page.locator('.present-ink path').count()).toBe(1);
});
test('R7 ink drawn when not presenting shows somewhere on the PC', async ({ page }) => {
  await desk(page); await phone(page, { t: 'ink', id: 'a', tool: 'pen', points: [[0.1, 0.1], [0.3, 0.1]] }); await page.waitForTimeout(500);
  expect(await page.locator('.present-ink path').count()).toBeGreaterThan(0);
});
for (const [name, file] of [['plain', 'en1.pdf'], ['turned 90', 'rot90.pdf'], ['turned 270', 'rot270.pdf'], ['cropped', 'crop.pdf']] as const)
  test(`R8 a signature from the phone lands where it was put: ${name} page`, async ({ page }) => {
    await desk(page, FILES + file); await page.waitForTimeout(500);
    const png = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 200; c.height = 50; const g = c.getContext('2d')!; g.fillStyle = '#ff00ff'; g.fillRect(0, 0, 100, 50); g.fillStyle = '#00ff00'; g.fillRect(100, 0, 100, 50); return c.toDataURL('image/png').split(',')[1]!; });
    await phone(page, { t: 'sign', page: 1, at: [0.5, 0.7], size: [0.3, 0.08], png }); await expect.poll(async () => (await sent(page)).some((m) => m.t === 'done'), { timeout: 15_000 }).toBe(true);
    expect((await sent(page)).find((m) => m.t === 'done')).toMatchObject({ ok: true }); await page.waitForTimeout(1200);
    await phone(page, { t: 'picture', page: 1, width: 601 }); await expect.poll(async () => (await sent(page)).filter((m) => m.t === 'picture').length, { timeout: 15_000 }).toBeGreaterThan(0);
    const url = String((await sent(page)).filter((m) => m.t === 'picture').at(-1)!.url);
    const at = await page.evaluate(async (u) => { const i = new Image(); i.src = u; await i.decode(); const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const g = c.getContext('2d')!; g.drawImage(i, 0, 0); const d = g.getImageData(0, 0, c.width, c.height).data; const f = (t: (r: number, gg: number, b: number) => boolean) => { let x0 = 9e9, x1 = -1, y0 = 9e9, y1 = -1; for (let y = 0; y < c.height; y += 1) for (let x = 0; x < c.width; x += 1) { const k = (y * c.width + x) * 4; if (t(d[k]!, d[k + 1]!, d[k + 2]!)) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); } } return [x0 / c.width, x1 / c.width, y0 / c.height, y1 / c.height].map((n) => Math.round(n * 100) / 100); }; return { pink: f((r, gg, b) => r > 200 && gg < 90 && b > 200), green: f((r, gg, b) => r < 90 && gg > 200 && b < 90) }; }, url);
    expect(Math.abs(at.pink[0]! - 0.5), JSON.stringify(at)).toBeLessThan(0.03); expect(Math.abs(at.pink[2]! - 0.7), JSON.stringify(at)).toBeLessThan(0.03); expect(at.green[1], JSON.stringify(at)).toBeGreaterThan(at.pink[1]! - 0.02);
  });
test('R9 the phone hears that the page changed after its signature was placed', async ({ page }) => {
  await desk(page); const before = await lastState(page);
  const png = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 20; c.height = 10; c.getContext('2d')!.fillRect(0, 0, 20, 10); return c.toDataURL('image/png').split(',')[1]!; });
  await phone(page, { t: 'sign', page: 1, at: [0.5, 0.7], size: [0.3, 0.08], png }); await expect.poll(async () => (await sent(page)).some((m) => m.t === 'done')).toBe(true); await page.waitForTimeout(1500);
  expect(JSON.stringify(await lastState(page))).not.toBe(JSON.stringify(before));
});
test('R10 a signature sent twice by an impatient double tap is placed, and answered, without an error', async ({ page }) => {
  await desk(page); const png = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 20; c.height = 10; c.getContext('2d')!.fillRect(0, 0, 20, 10); return c.toDataURL('image/png').split(',')[1]!; });
  await page.evaluate((p) => { const w = window as unknown as W; w.__phone({ t: 'sign', page: 1, at: [0.1, 0.1], size: [0.2, 0.05], png: p }); w.__phone({ t: 'sign', page: 2, at: [0.6, 0.6], size: [0.2, 0.05], png: p }); }, png);
  await expect.poll(async () => (await sent(page)).filter((m) => m.t === 'done').length).toBe(2); console.log(JSON.stringify((await sent(page)).filter((m) => m.t === 'done'))); await page.waitForTimeout(1500);
  await phone(page, { t: 'wantFile' }); await expect.poll(async () => (await sent(page)).some((m) => m.t === 'file')).toBe(true);
  const data = String((await sent(page)).find((m) => m.t === 'file')!.data); const text = Buffer.from(data, 'base64').toString('latin1'); expect((text.match(/\/Subtype\s*\/Image/g) ?? []).length).toBeGreaterThanOrEqual(2);
});
test('R11 a page number out of range from the phone is harmless', async ({ page }) => {
  await desk(page); await phone(page, { t: 'go', page: -5 }); await phone(page, { t: 'go', page: 999999 }); await expect.poll(async () => (await lastState(page)).page).toBe(3);
});
test('R12 the phone leaves while the screen is black: the person at the PC can bring the page back', async ({ page }) => {
  await desk(page); await phone(page, { t: 'present', on: true }); await phone(page, { t: 'black', on: true }); await phone(page, { t: 'left' }); await expect(page.locator('.present-black')).toBeVisible();
  await page.mouse.move(300, 300); await present(page).getByRole('button', { name: 'End' }).or(present(page).locator('.present-btn').last()).first().click({ timeout: 3000 }); await expect(present(page)).toBeHidden();
});
test('R14 a signature sent while the one before is still being placed: both stay (1 s apart, a 12 MB file)', async ({ page }) => {
  await desk(page, process.env.BT_BIG ?? THREE); const png = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 20; c.height = 10; c.getContext('2d')!.fillRect(0, 0, 20, 10); return c.toDataURL('image/png').split(',')[1]!; });
  await phone(page, { t: 'sign', page: 1, at: [0.1, 0.1], size: [0.2, 0.05], png }); await page.waitForTimeout(150); await phone(page, { t: 'sign', page: 2, at: [0.6, 0.6], size: [0.2, 0.05], png });
  await expect.poll(async () => (await sent(page)).filter((m) => m.t === 'done').length, { timeout: 20_000 }).toBe(2); const done = JSON.stringify((await sent(page)).filter((m) => m.t === 'done')); await page.waitForTimeout(1500);
  await phone(page, { t: 'wantFile' }); await expect.poll(async () => (await sent(page)).some((m) => m.t === 'file')).toBe(true);
  const text = Buffer.from(String((await sent(page)).find((m) => m.t === 'file')!.data), 'base64').toString('latin1'); expect((text.match(/\/Subtype\s*\/Image/g) ?? []).length, done).toBeGreaterThanOrEqual(2);
});
test('R13 a clicker sending "B" or a page turn wakes a black screen', async ({ page }) => {
  await desk(page); await phone(page, { t: 'present', on: true }); await phone(page, { t: 'black', on: true }); await phone(page, { t: 'next' }); await expect(present(page).getByText('Page 2 of 3')).toBeAttached(); await expect(page.locator('.present-black')).toBeHidden({ timeout: 2000 });
});
test('R15 with two document windows, a signature from the phone goes into one file only', async ({ page, context }) => {
  await desk(page); const second = await context.newPage(); await desk(second, corpus('generated/chrome-cairo-mixed-invoice.pdf'), 'doc-1');
  const png = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 20; c.height = 10; c.getContext('2d')!.fillRect(0, 0, 20, 10); return c.toDataURL('image/png').split(',')[1]!; });
  const m = { t: 'sign', page: 1, at: [0.5, 0.7], size: [0.3, 0.08], png }; await Promise.all([phone(page, m), phone(second, m)]); // both windows hear it: seen in the real app
  await page.waitForTimeout(6000); const placed = await Promise.all([page, second].map(async (p) => (await sent(p)).filter((x) => x.t === 'done' && x.ok).length)); expect(placed, 'signatures placed in window 1 and window 2').not.toEqual([1, 1]);
});
