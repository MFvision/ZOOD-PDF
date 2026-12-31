import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { corpus, test } from './helpers';
import { desktopWithPhone, fromHost, fromPhone, sentToPhone } from './phoneDesk';

/**
 * The PC's half of the phone remote: what a phone's message does to the open
 * file and the screen. The interface and the engine are the real ones; the
 * desktop host is played (`phoneDesk.ts`).
 */

const TALK = readFileSync(corpus('generated/chrome-notonaskh-justified-3pages.pdf')).toString('base64');
const present = (page: Page) => page.getByRole('dialog', { name: 'Present mode' });
const allow = (page: Page) => page.getByRole('dialog', { name: 'Allow this phone?' });
const answers = (page: Page) => page.evaluate(() => (window as unknown as { __answers: unknown[] }).__answers);
const askToPair = (page: Page) => fromHost(page, 'warraq://remote-pair-ask', { id: 'q1', name: 'iPhone 2' });

interface State {
  t: string;
  page: number;
  doc: { id: string; version: number } | null;
}
const lastState = async (page: Page) => (await sentToPhone(page)).filter((m) => m.t === 'state').at(-1) as unknown as State;
const done = async (page: Page) => (await sentToPhone(page)).filter((m) => m.t === 'done');

test.beforeEach(async ({ page }) => {
  await desktopWithPhone(page, 'C:\\Users\\me\\Talk.pdf', TALK);
  await expect(page.getByRole('textbox', { name: 'Current page' })).toBeVisible({ timeout: 30_000 });
});

const signature = (page: Page) =>
  page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 20;
    canvas.height = 10;
    canvas.getContext('2d')!.fillRect(0, 0, 20, 10);
    return canvas.toDataURL('image/png').split(',')[1]!;
  });

test('a phone asking to pair is asked about while presenting, and let in only by the answer', async ({ page, stayLocal: _ }) => {
  await fromPhone(page, { t: 'present', on: true });
  await expect(present(page)).toBeVisible();
  await askToPair(page);
  await expect(allow(page)).toBeVisible();
  // The presenter goes on: a clicker turns the page, and no key of theirs answers the question.
  await page.keyboard.press('PageDown');
  await expect(present(page).getByText('Page 2 of 3')).toBeVisible();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Space');
  await expect(allow(page)).toBeVisible();
  expect(await answers(page)).toEqual([]);
  await allow(page).getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(allow(page)).toBeHidden();
  expect(await answers(page)).toEqual([{ id: 'q1', allow: true }]);
  await expect(present(page).getByText('Page 2 of 3')).toBeVisible();
});

test('the question stays as Present starts and as it ends', async ({ page, stayLocal: _ }) => {
  await askToPair(page);
  await expect(allow(page)).toBeVisible();
  await fromPhone(page, { t: 'present', on: true });
  await expect(present(page)).toBeVisible();
  await expect(allow(page)).toBeVisible();
  await fromPhone(page, { t: 'present', on: false });
  await expect(present(page)).toBeHidden();
  await expect(allow(page)).toBeVisible();
  expect(await answers(page)).toEqual([]);
});

test('a signature is placed in the file the phone was showing, and in no other', async ({ page, stayLocal: _ }) => {
  const png = await signature(page);
  const sign = { t: 'sign', page: 1, at: [0.5, 0.7], size: [0.3, 0.08], png };
  // Drawn over another file: the PC shows a different one by now.
  await fromPhone(page, { ...sign, doc: 'another-file' });
  await expect.poll(() => done(page)).toEqual([{ t: 'done', what: 'sign', ok: false, why: 'otherDocument' }]);
  await fromPhone(page, { t: 'wantFile' });
  const file = async () => (await sentToPhone(page)).filter((m) => m.t === 'file').map((m) => Buffer.from(String(m.data), 'base64').toString('latin1'));
  await expect.poll(async () => (await file()).length).toBe(1);
  expect((await file())[0]).not.toMatch(/\/Subtype\s*\/Image/);

  const before = (await lastState(page)).doc!;
  await fromPhone(page, { ...sign, doc: before.id });
  await expect.poll(async () => (await done(page)).at(-1), { timeout: 15_000 }).toEqual({ t: 'done', what: 'sign', ok: true });
  // The same file, changed: the phone asks for its pages again.
  await expect.poll(async () => (await lastState(page)).doc!.version, { timeout: 15_000 }).toBeGreaterThan(before.version);
  expect((await lastState(page)).doc!.id).toBe(before.id);
});

test('asked who it is, this window tells the phone what it shows', async ({ page, stayLocal: _ }) => {
  const states = async () => (await sentToPhone(page)).filter((m) => m.t === 'state').length;
  await expect.poll(states).toBeGreaterThan(0);
  await page.waitForTimeout(1000);
  const before = await states();
  await fromPhone(page, { t: 'yours' });
  await expect.poll(states).toBe(before + 1);
});

test('two quick taps on Next turn two pages', async ({ page, stayLocal: _ }) => {
  await fromPhone(page, { t: 'present', on: true });
  await expect(present(page)).toBeVisible();
  await page.evaluate(() => {
    const { __phone } = window as unknown as { __phone: (message: unknown) => void };
    __phone({ t: 'next' });
    __phone({ t: 'next' });
  });
  await expect(present(page).getByText('Page 3 of 3')).toBeVisible();
});

test('the laser goes with the phone that held it', async ({ page, stayLocal: _ }) => {
  await fromPhone(page, { t: 'present', on: true });
  await fromPhone(page, { t: 'laser', at: [0.5, 0.5] });
  await expect(page.locator('.present-laser')).toBeVisible();
  await fromPhone(page, { t: 'left' });
  await expect(page.locator('.present-laser')).toBeHidden();
});

test('ink stays on the page it was drawn on', async ({ page, stayLocal: _ }) => {
  await page.getByRole('button', { name: 'Skip the tour' }).click();
  await fromPhone(page, { t: 'ink', id: 'a', tool: 'pen', points: [[0.1, 0.1], [0.3, 0.1]] });
  // The page turned at the PC, not by the phone.
  const box = page.getByRole('textbox', { name: 'Current page' });
  await box.fill('2');
  await box.press('Enter');
  await expect.poll(async () => (await lastState(page)).page).toBe(2);
  await fromPhone(page, { t: 'ink', id: 'b', tool: 'pen', points: [[0.5, 0.5], [0.8, 0.5]] });
  await fromPhone(page, { t: 'present', on: true });
  await expect(present(page)).toBeVisible();
  await expect(page.locator('.present-ink path')).toHaveCount(1);
});
