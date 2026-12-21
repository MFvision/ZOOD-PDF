import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { INVOICE, WORD_EXPORT, chooseTool, corpus, openPdf, test } from './helpers';
import { installDeviceStub, stubRecord } from './deviceStub';

/**
 * "Summarize this document", through the interface, with the engine faked in
 * the page (`deviceStub.ts`): a summary belongs to the tab it was asked in
 * and is still there after a look at another tab; a summary being written
 * goes on behind another tab and can be stopped from its own; nothing of one
 * document's summary shows under another.
 */

/** A law set in an old Arabic font with no Unicode table: its text layer reads as marks, not words. */
const GARBLED = corpus('realworld/G_wipo_saudi_copyright_law_laserwriter8_distiller5_legacy_encoding.pdf');
/** A scanned manuscript, 36 pages, of which 15 carry a text layer: the rest are pictures (one holds only its page number). */
const PARTLY_SCANNED = corpus('realworld/E_ia_bv056_arabic_manuscript_1924_ocr_text_layer.pdf');

const panel = (page: Page) => page.locator('.pane-end');
const thread = (page: Page) => panel(page).getByRole('log', { name: 'Conversation' });
const input = (page: Page) => panel(page).getByLabel('Message');
const answers = (page: Page) => thread(page).locator('.ai-turn-assistant');
const chip = (page: Page, name: string) => panel(page).getByRole('list', { name: 'Suggestions' }).getByRole('button', { name });
const tabs = (page: Page) => page.getByRole('tablist', { name: 'Open documents' }).getByRole('tab');

async function ready(page: Page, file: string): Promise<void> {
  await page.goto('/');
  await openPdf(page, file);
  await chooseTool(page, 'AI');
  await panel(page)
    .getByRole('button', { name: /^Download the on-device model/ })
    .click();
  await expect(input(page)).toBeEnabled();
}

test.describe('a summary belongs to its document', () => {
  test('a summary is still in its tab after a look at another tab, and never shows under the other document', async ({ page, stayLocal: _ }) => {
    await installDeviceStub(page, () => 'SUMMARY OF THE FIRST FILE [p. 1]', { pace: 1 });
    await ready(page, WORD_EXPORT);
    await chip(page, 'Summarize this document').click();
    await expect(answers(page).nth(0)).toContainText('SUMMARY OF THE FIRST FILE');
    await expect(answers(page).nth(0)).toHaveAttribute('data-status', 'done');

    // A second document, in its own tab: its chat is its own, and empty.
    await page.locator('input[type="file"]').first().setInputFiles(INVOICE);
    await expect(tabs(page)).toHaveCount(2);
    await expect(tabs(page).nth(1)).toHaveAttribute('aria-selected', 'true');
    await expect(input(page)).toBeEnabled();
    await expect(thread(page)).not.toContainText('SUMMARY OF THE FIRST FILE');

    // Back to the first: its summary is where it was left.
    await tabs(page).nth(0).click();
    await expect(tabs(page).nth(0)).toHaveAttribute('aria-selected', 'true');
    await expect(answers(page).nth(0)).toContainText('SUMMARY OF THE FIRST FILE');
    // And the second document's chat is still empty.
    await tabs(page).nth(1).click();
    await expect(tabs(page).nth(1)).toHaveAttribute('aria-selected', 'true');
    await expect(input(page)).toBeEnabled();
    await expect(thread(page)).not.toContainText('SUMMARY OF THE FIRST FILE');
  });

  test('a summary being written goes on behind another tab, shows in its own on coming back, and Stop there stops it', async ({ page, stayLocal: _ }) => {
    await installDeviceStub(page, () => Array.from({ length: 400 }, (_, index) => `word${index}`).join(' '), { pace: 25 });
    await ready(page, INVOICE);
    await chip(page, 'Summarize this document').click();
    await expect(answers(page).nth(0)).toContainText('word3');

    await page.locator('input[type="file"]').first().setInputFiles(WORD_EXPORT);
    await expect(tabs(page)).toHaveCount(2);
    await expect(tabs(page).nth(1)).toHaveAttribute('aria-selected', 'true');
    await expect(thread(page)).not.toContainText('word3');

    await tabs(page).nth(0).click();
    await expect(tabs(page).nth(0)).toHaveAttribute('aria-selected', 'true');
    // The answer that was being written is here, still being written, and can be stopped.
    await expect(answers(page).nth(0)).toContainText('word3');
    await panel(page).getByRole('button', { name: 'Stop', exact: true }).click();
    await expect(answers(page).nth(0)).toContainText('Stopped here: the answer is incomplete.');
    await expect(input(page)).toBeEnabled();
    expect((await stubRecord(page)).aborted).toBe(1);
  });
});

test.describe('a summary is never made of what is not text, and says what it did not read', () => {
  test('a file whose text layer is not words: the assistant says so, offers Scan & OCR, and asks the model nothing', async ({ page, stayLocal: _ }) => {
    await installDeviceStub(page, () => 'an invented summary');
    await ready(page, GARBLED);
    const ai = panel(page);
    await expect(ai).toContainText('Some of the text stored in this file is not readable words');
    await chip(page, 'Summarize this document').click();
    const answer = answers(page).nth(0);
    await expect(answer).toContainText('The text stored in this file is not readable words');
    await expect(answer).toContainText('a summary of it would be invented');
    await expect(thread(page)).not.toContainText('an invented summary');
    expect((await stubRecord(page)).requests).toHaveLength(0);
    await answer.getByRole('button', { name: 'Open Scan & OCR' }).click();
    await expect(panel(page).getByRole('heading', { name: 'Scan & OCR' })).toBeVisible();
  });

  test('a partly scanned document: the summary is of the pages with text, names the pages it did not read, and offers Scan & OCR', async ({ page, stayLocal: _ }) => {
    await installDeviceStub(
      page,
      (messages) => {
        const text = messages[1]?.content ?? '';
        if (text.includes('Request:')) return 'SUMMARY OF WHAT COULD BE READ [p. 6]';
        if (text.includes('Write its outline')) return 'OUTLINE [p. 6]';
        return '- notes [p. 6]';
      },
      { pace: 1 },
    );
    await ready(page, PARTLY_SCANNED);
    await chip(page, 'Summarize this document').click();
    const answer = answers(page).nth(0);
    await expect(answer).toContainText('SUMMARY OF WHAT COULD BE READ');
    await expect(answer).toHaveAttribute('data-status', 'done');
    const note = answer.getByRole('note');
    await expect(note).toContainText('Not read: 21 of 36 pages (1–5, 8, 10, 12, 14');
    await expect(note).toContainText('This answer does not cover them.');
    // No page without words reached the model: not the pictures, and not the page that holds only "3".
    const record = await stubRecord(page);
    const sent = new Set(record.requests.flatMap((request) => [...(request.messages[1]?.content ?? '').matchAll(/<page number="(\d+)">/g)].map((match) => Number(match[1]))));
    expect([...sent].sort((a, b) => a - b)).toEqual([6, 7, 9, 11, 13, 15, 17, 18, 19, 21, 23, 24, 25, 27, 29]);
    await note.getByRole('button', { name: 'Open Scan & OCR' }).click();
    await expect(panel(page).getByRole('heading', { name: 'Scan & OCR' })).toBeVisible();
  });
});

test.describe('a failure of the model on this device is said in words, and the chat goes on', () => {
  test('the engine stopping mid-request: a line that says what happened and what to do, no code, and the next request is answered', async ({ page, stayLocal: _ }) => {
    let asked = 0;
    await installDeviceStub(
      page,
      () => {
        asked += 1;
        if (asked === 1) throw new Error('E_AI: the engine has stopped');
        return 'THE SECOND ANSWER [p. 1]';
      },
      { pace: 1 },
    );
    await ready(page, INVOICE);
    await chip(page, 'Summarize this document').click();
    const first = answers(page).nth(0);
    await expect(first).toHaveAttribute('data-status', 'failed');
    await expect(first.getByRole('alert')).toContainText('The AI engine stopped unexpectedly. Nothing in your document changed. Ask again');
    await expect(first.getByRole('alert')).not.toContainText('E_AI');
    // Nothing hangs: the input is back, and asking again is answered.
    await expect(input(page)).toBeEnabled();
    await chip(page, 'Summarize this document').click();
    await expect(answers(page).nth(1)).toContainText('THE SECOND ANSWER');
  });
});
