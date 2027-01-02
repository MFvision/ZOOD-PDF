import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { base64, desktop, onDesk, saveButton, shows } from './desk';
import { corpus, test } from './helpers';

/**
 * The editor's side of Ask ZOOD: it runs the command it is sent, and answers
 * whether it was done, which is what puts the tick on the island's line. Save
 * was answered "done" the moment it was asked for: with the save panel
 * cancelled, or the disk full, the line was ticked all the same.
 */

const PATH = 'C:\\Users\\me\\Documents\\Form.pdf';
const FORM = readFileSync(new URL('../../../tests/fixtures/forms/break-hr.pdf', import.meta.url));

async function open(page: Page, more: Partial<Parameters<typeof desktop>[1]> = {}, bytes = FORM): Promise<void> {
  await desktop(page, { files: { [PATH]: base64(bytes) }, waiting: [PATH], ...more });
  await expect(page.getByRole('textbox', { name: 'Current page' })).toBeVisible();
}

let requests = 0;
/** Sends the editor a command as the island does, and gives its answer. */
async function command(page: Page, id: string, label: string): Promise<{ ran: boolean; reason?: string }> {
  const request = (requests += 1);
  await onDesk(page, (desk, given) => desk.emit('ask://command', given), { request, mode: 'do', step: { id, label } });
  return answer(page, request);
}
async function answer<T>(page: Page, request: number): Promise<T> {
  const read = () => onDesk(page, (desk, asked) => desk.calls.find((one) => one.cmd === 'ask_relay_reply' && one.args.request === asked)?.args.answer ?? null, request);
  await expect.poll(read, { timeout: 15_000 }).not.toBeNull();
  return (await read()) as T;
}
async function book(page: Page): Promise<{ id: string; label: string; enabled: boolean }[]> {
  const request = (requests += 1);
  await onDesk(page, (desk, given) => desk.emit('ask://book', given), { request });
  return (await answer<{ entries: { id: string; label: string; enabled: boolean }[] }>(page, request)).entries;
}
const flattened = async (page: Page) => (await book(page)).find((one) => one.id === 'flatten');

test('Save is answered done only once the file is written', async ({ page, stayLocal: _ }) => {
  await open(page, { savePath: 'C:\\Users\\me\\Documents\\Kept.pdf' });
  await expect(saveButton(page)).toBeVisible();
  expect(await command(page, 'save', 'Save')).toMatchObject({ ran: true });
  expect(await onDesk(page, (desk) => desk.calls.some((one) => one.cmd === 'save_file'))).toBe(true);
});

test('Save with its panel cancelled is not answered done', async ({ page, stayLocal: _ }) => {
  await open(page);
  expect(await command(page, 'save', 'Save')).toMatchObject({ ran: false, reason: 'failed' });
});

test('Save that is still waiting for the person is said to be waiting', async ({ page, stayLocal: _ }) => {
  await open(page);
  await onDesk(page, (desk) => {
    desk.holdPanel = true;
  });
  expect(await command(page, 'save', 'Save')).toMatchObject({ ran: false, reason: 'going' });
});

test('Flatten form is a command: known while a form is open, done when asked, taken back by Undo', async ({ page, stayLocal: _ }) => {
  await open(page, { savePath: 'C:\\Users\\me\\Documents\\Flat.pdf' });
  await expect.poll(async () => (await flattened(page))?.enabled).toBe(true);
  expect(await command(page, 'flatten', 'Flatten form')).toMatchObject({ ran: true });
  await expect(page.locator('.toast')).toContainText('The form was flattened');
  // A second one has no form left to flatten.
  await expect.poll(async () => (await flattened(page))?.enabled).toBe(false);
  expect(await command(page, 'flatten', 'Flatten form')).toMatchObject({ ran: false, reason: 'disabled' });
  await command(page, 'save', 'Save');
  const kept = await onDesk(page, (desk) => atob(desk.files['C:\\Users\\me\\Documents\\Flat.pdf'] ?? ''));
  expect(kept.length).toBeGreaterThan(1000);
  expect(kept).not.toContain('/AcroForm');
  expect(await command(page, 'undo', 'Undo')).toMatchObject({ ran: true });
  await expect.poll(async () => (await flattened(page))?.enabled).toBe(true);
});

test('Flatten form is in the Edit menu, and off for a file with no form', async ({ page, stayLocal: _ }) => {
  await open(page, {}, readFileSync(corpus('generated/chrome-notonaskh-justified-3pages.pdf')));
  await shows(page, 3);
  expect((await flattened(page))?.enabled).toBe(false);
  await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'Flatten form' })).toBeDisabled();
});

test('how big the open document is: as Save would write it now', async ({ page, stayLocal: _ }) => {
  const size = async () => {
    const request = (requests += 1);
    await onDesk(page, (desk, given) => desk.emit('ask://document', given), { request });
    return answer<{ name: string; bytes: number }>(page, request);
  };
  await open(page, { savePath: 'C:\\Users\\me\\Documents\\Flat.pdf' });
  // Open, and its form read: on a busy computer it was asked too soon.
  await expect.poll(async () => (await flattened(page))?.enabled).toBe(true);
  expect(await size()).toEqual({ name: 'Form.pdf', bytes: FORM.byteLength });
  await command(page, 'flatten', 'Flatten form');
  await expect(page.locator('.toast')).toContainText('The form was flattened');
  const now = await size();
  await command(page, 'save', 'Save');
  const kept = await onDesk(page, (desk) => atob(desk.files['C:\\Users\\me\\Documents\\Flat.pdf'] ?? '').length);
  expect(kept).not.toBe(FORM.byteLength);
  expect(now.bytes).toBe(kept);
});
