import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { enterEditText, openPdf, test } from './helpers';
import { installDeviceStub, stubRecord } from './deviceStub';
import { ENGLISH, pane, start, tool, words } from './markProof';
import { choice, closeSettings, openSettings, toggle } from './settingsProof';

/**
 * Three settings whose control was proven and whose effect was not
 * (`docs/testing/settings-proof.md`, "kept only"): Keep chat history, Answer
 * in, and Undo steps. The assistant's model is the scripted one of
 * `deviceStub.ts`: what is proven is what the app keeps and asks it.
 */

const thread = (page: Page) => pane(page).getByRole('log', { name: 'Conversation' });
const message = (page: Page) => pane(page).getByLabel('Message');

/** The assistant beside the open file, its model there and ready to be asked. */
async function assistant(page: Page): Promise<void> {
  await tool(page, 'en', 'tool.ai');
  const download = pane(page).getByRole('button', { name: /^Download the on-device model/ });
  await expect(message(page).or(download).first()).toBeVisible();
  if (await download.isVisible()) await download.click();
  await expect(message(page)).toBeEnabled();
}

async function ask(page: Page, question: string, answer: string): Promise<void> {
  await message(page).fill(question);
  // Until the model is there the words wait in the box, and Enter leaves them there.
  await expect(pane(page).getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
  await message(page).press('Enter');
  await expect(thread(page).locator('.ai-turn-assistant').last()).toContainText(answer);
  await expect(thread(page).locator('.ai-turn-assistant').last()).toHaveAttribute('aria-busy', 'false');
}

test('Keep chat history: on, the conversation is there when the file is opened after a restart; off, nothing of it is', async ({ page, stayLocal: _ }) => {
  await installDeviceStub(page, () => 'The supplier line is empty [p. 1].');
  await start(page, 'en', ENGLISH);
  await assistant(page);
  await ask(page, 'Who is the supplier?', 'The supplier line is empty');
  // Off, as it comes: gone after a restart.
  await page.reload();
  await openPdf(page, ENGLISH);
  await assistant(page);
  await expect(thread(page)).not.toContainText('Who is the supplier?');

  await openSettings(page, 'ai');
  await toggle(words('en', 'prefs.keepChats'), true).choose(page);
  await closeSettings(page);
  await ask(page, 'What is ordered here?', 'The supplier line is empty');
  await page.waitForTimeout(500);
  await page.reload();
  await openPdf(page, ENGLISH);
  await assistant(page);
  await expect(thread(page)).toContainText('What is ordered here?');
  await expect(thread(page)).toContainText('The supplier line is empty');
});

for (const [value, question, wanted] of [
  ['ar', 'What is this file?', /Arabic|بالعربية/],
  ['en', 'ما هذا الملف؟', /Write in English/],
] as const) {
  test(`Answer in ${value === 'ar' ? 'Arabic' : 'English'}: the assistant is asked for it, whatever language the question is in`, async ({ page, stayLocal: _ }) => {
    await installDeviceStub(page, () => 'Done [p. 1].');
    await start(page, 'en', ENGLISH);
    await openSettings(page, 'ai');
    await choice(words('en', 'prefs.answerLanguage'), words('en', `lang.${value}`)).choose(page);
    await closeSettings(page);
    await assistant(page);
    await ask(page, question, 'Done');
    const { requests } = await stubRecord(page);
    const last = requests.at(-1)!.messages.map((one) => one.content).join('\n');
    expect(last).toMatch(wanted);
    expect(last).not.toMatch(value === 'ar' ? /Write in English/ : /Write in Arabic/);
  });
}

test('Undo steps: with 50 chosen, 50 of 53 changes can be taken back, and no more', async ({ page, stayLocal: _ }) => {
  test.setTimeout(180_000);
  await start(page, 'en', ENGLISH);
  await openSettings(page, 'history');
  await choice(words('en', 'prefs.undoSteps'), '50').choose(page);
  await closeSettings(page);
  const first = await enterEditText(page);
  const text = first.locator('.text-layer');
  for (let n = 1; n <= 53; n += 1) {
    await first.locator('.edit-box').first().click();
    const area = first.locator('.paragraph-editor-area');
    await area.fill(`Order number ${n}`);
    await area.press('ControlOrMeta+Enter');
    await expect(text).toContainText(`Order number ${n}`);
    await expect(area).toHaveCount(0);
  }
  const undo = page.getByRole('toolbar').getByRole('button', { name: 'Undo', exact: true });
  for (let n = 52; n >= 3; n -= 1) {
    await undo.click();
    await expect(text).toContainText(new RegExp(`Order number ${n}(?!\\d)`));
  }
  await expect(undo, 'fifty steps back, there is nothing more to take back').toBeDisabled();
});
