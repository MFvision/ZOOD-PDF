import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { chooseTool, corpus, fieldValues, openPdf, test } from './helpers';
import { installDeviceStub, stubRecord } from './deviceStub';

/**
 * My details: the Wallet's profiles in Settings, Fill & sign filling a form
 * from them and saving a form's details into them — every value shown before
 * anything is typed or kept, by the labels alone, nothing sent anywhere —
 * and the Memory a chat message adds to, which the model then reads.
 */

const ARABIC = corpus('generated/acroform-pdflib-arabic-fields.pdf');

/** A one-page English form: each line's words and, where `name` is given, an empty text field beside them. */
function formOf(file: string, lines: readonly { words: string; name?: string }[]): string {
  const top = (at: number) => 700 - at * 40;
  const content = lines.map(({ words }, at) => `BT /F1 12 Tf 50 ${top(at)} Td (${words}) Tj ET\n`).join('');
  const named = lines.flatMap(({ name }, at) => (name ? [{ name, at }] : []));
  const fields = named.map((_, k) => `${k + 6} 0 R`).join(' ');
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [${fields}] /DA (/Helv 0 Tf 0 g) /DR << /Font << /Helv 5 0 R >> >> >> >>`,
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> /Annots [${fields}] >>`,
    `<< /Length ${content.length} >>\nstream\n${content}endstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    ...named.map(
      ({ name, at }) =>
        `<< /Type /Annot /Subtype /Widget /FT /Tx /T (${name}) /Rect [160 ${top(at) - 5} 420 ${top(at) + 15}] /F 4 /P 3 0 R /DA (/Helv 11 Tf 0 g) /MK << /BC [0 0 0] >> >>`,
    ),
  ];
  let pdf = '%PDF-1.7\n';
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const path = join(tmpdir(), file);
  writeFileSync(path, pdf, 'latin1');
  return path;
}

const englishForm = () =>
  formOf('wallet-english-form.pdf', [
    { words: 'Email address:', name: 'email' },
    { words: 'Passport No:', name: 'pp' },
  ]);

async function myDetails(page: Page): Promise<Locator> {
  await page.getByRole('menubar').getByRole('menuitem', { name: 'ZOOD PDF' }).click();
  await page.getByRole('menuitem', { name: /^Settings…/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Settings' });
  await sheet.getByRole('navigation').getByRole('button', { name: 'My details', exact: true }).click();
  return sheet;
}

const tool = (page: Page) => page.locator('.pane-end').getByRole('group', { name: 'My details' });

test.describe('details typed and not saved', () => {
  const name = (sheet: Locator) => sheet.getByLabel('Name (English)', { exact: true });

  test('another page of Settings, and back: they are there', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    const sheet = await myDetails(page);
    await name(sheet).fill('Salem Test');
    await sheet.getByRole('navigation').getByRole('button', { name: 'Appearance', exact: true }).click();
    await sheet.getByRole('navigation').getByRole('button', { name: 'My details', exact: true }).click();
    await expect(name(sheet)).toHaveValue('Salem Test');
  });

  test('Settings closed in the same breath: they are there after the app is opened again', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await name(await myDetails(page)).pressSequentially('Salem Test');
    await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Close' }).click();
    await expect(page.getByRole('dialog', { name: 'Settings' })).toHaveCount(0);
    await page.reload();
    await expect(name(await myDetails(page))).toHaveValue('Salem Test');
  });

  test('the page loaded again with Settings still open', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await name(await myDetails(page)).pressSequentially('Salem Test');
    await page.waitForTimeout(300);
    await page.reload();
    await expect(name(await myDetails(page))).toHaveValue('Salem Test');
  });

  test('the page loaded again in the same instant: the browser asks first, and they are kept by then', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    const sheet = await myDetails(page);
    const asked: string[] = [];
    page.on('dialog', (dialog) => {
      asked.push(dialog.type());
      void dialog.dismiss();
    });
    await name(sheet).pressSequentially('Salem');
    // The last letter and the reload in one breath, as the page itself sees them.
    await name(sheet).evaluate((field: HTMLInputElement) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, 'Salem Test');
      field.dispatchEvent(new Event('input', { bubbles: true }));
      location.reload();
    });
    await expect.poll(() => asked).toEqual(['beforeunload']);
    await expect(name(sheet)).toHaveValue('Salem Test');
    // Kept a moment later: it does not ask again.
    await page.waitForTimeout(300);
    await page.reload();
    expect(asked).toHaveLength(1);
    await expect(name(await myDetails(page))).toHaveValue('Salem Test');
  });

  test('a profile and an address taken out come back where they were with Undo, with what was typed since', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    const sheet = await myDetails(page);
    await name(sheet).fill('Salem Test');
    await sheet.getByRole('button', { name: 'Add profile' }).click();
    await name(sheet).fill('Company Person');
    const profiles = sheet.getByRole('tablist', { name: 'Profiles' }).getByRole('tab');
    await sheet.getByRole('button', { name: /^Remove “Profile 2”/ }).click();
    const question = page.getByRole('dialog', { name: 'Remove “Profile 2”' });
    await question.getByRole('button', { name: 'Cancel' }).click();
    await expect(profiles).toHaveCount(2);
    await sheet.getByRole('button', { name: /^Remove “Profile 2”/ }).click();
    await question.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(profiles).toHaveCount(1);
    await name(sheet).fill('Salem Changed');
    await sheet.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(profiles).toHaveCount(2);
    await expect(name(sheet)).toHaveValue('Company Person');

    await sheet.getByRole('button', { name: 'Add address' }).click();
    await sheet.getByLabel('City', { exact: true }).fill('Riyadh');
    await sheet.getByRole('button', { name: 'Remove this address' }).click();
    await expect(sheet.getByLabel('City', { exact: true })).toHaveCount(0);
    // It is offered where it was taken out, not on another profile's card.
    await profiles.first().click();
    await expect(sheet.getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0);
    await expect(name(sheet)).toHaveValue('Salem Changed');
    await profiles.nth(1).click();
    await sheet.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(sheet.getByLabel('City', { exact: true })).toHaveValue('Riyadh');
    await page.keyboard.press('Escape');
    // Still being written, the browser would ask (the test above): a moment, as a person takes.
    await page.waitForTimeout(500);
    await page.reload();
    const again = await myDetails(page);
    await expect(profiles).toHaveCount(2);
    await profiles.nth(1).click();
    await expect(again.getByLabel('City', { exact: true })).toHaveValue('Riyadh');
  });

  test('everything taken out can be put back, also after another page of Settings; Forget leaves nothing to put back', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    const sheet = await myDetails(page);
    const undo = sheet.getByRole('button', { name: 'Undo', exact: true });
    const cities = sheet.getByLabel('City', { exact: true });
    await name(sheet).fill('Salem Test');
    for (const city of ['Riyadh', 'Jeddah']) {
      await sheet.getByRole('button', { name: 'Add address' }).click();
      await cities.last().fill(city);
    }
    await sheet.getByRole('button', { name: 'Add bank account' }).click();
    await sheet.getByLabel('Bank', { exact: true }).fill('First Bank');
    await sheet.getByRole('button', { name: 'Remove this address' }).first().click();
    await sheet.getByRole('button', { name: 'Remove this address' }).click();
    await sheet.getByRole('button', { name: 'Remove this bank account' }).click();
    await expect(cities).toHaveCount(0);
    await expect(undo).toHaveCount(2);

    const pages = sheet.getByRole('navigation').getByRole('button');
    await pages.first().click();
    await pages.filter({ hasText: 'My details' }).click();
    await undo.first().click();
    await expect(cities).toHaveValue('Jeddah');
    await undo.first().click();
    await expect(cities).toHaveCount(2);
    await expect(cities.first()).toHaveValue('Riyadh');
    await undo.click();
    await expect(sheet.getByLabel('Bank', { exact: true })).toHaveValue('First Bank');
    await expect(undo).toHaveCount(0);

    // A profile with nothing in it goes without a question.
    await sheet.getByRole('button', { name: 'Add profile' }).click();
    await sheet.getByRole('button', { name: /^Remove “Profile 2”/ }).click();
    await expect(undo).toHaveCount(1);
    await sheet.getByRole('button', { name: 'Forget all my details and Memory' }).click();
    await page.getByRole('dialog', { name: 'Forget all my details and Memory' }).getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(name(sheet)).toHaveValue('');
    await expect(undo).toHaveCount(0);
  });

  test('two windows: what each types is kept, and each sees the other\'s', async ({ page, context, stayLocal: _ }) => {
    await page.goto('/');
    const here = await myDetails(page);
    await name(here).fill('Salem Test');
    const other = await context.newPage();
    await other.goto('/');
    const there = await myDetails(other);
    await expect(name(there)).toHaveValue('Salem Test');
    await there.getByLabel('Mobile phone', { exact: true }).fill('0505550134');
    await expect(here.getByLabel('Mobile phone', { exact: true })).toHaveValue('0505550134');
    await here.getByLabel('Name (Arabic)', { exact: true }).fill('سالم');
    await expect(there.getByLabel('Name (Arabic)', { exact: true })).toHaveValue('سالم');
    await page.keyboard.press('Escape');
    await page.reload();
    const again = await myDetails(page);
    await expect(name(again)).toHaveValue('Salem Test');
    await expect(again.getByLabel('Mobile phone', { exact: true })).toHaveValue('0505550134');
    await expect(again.getByLabel('Name (Arabic)', { exact: true })).toHaveValue('سالم');
  });
});

test.describe('my details fill forms', () => {
  test('an Arabic form is filled from the saved details after review, and its other details are saved back', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    const sheet = await myDetails(page);
    await sheet.getByLabel('Nationality').fill('سعودي');
    await sheet.getByLabel('E-mail').fill('m.ali@example.sa');
    // An ID is hidden until its eye is pressed.
    await sheet.getByLabel('National ID / Iqama number', { exact: true }).fill('1111111111');
    await expect(sheet.getByLabel('National ID / Iqama number', { exact: true })).toHaveAttribute('type', 'password');
    await sheet.getByRole('button', { name: 'Show National ID / Iqama number' }).click();
    await expect(sheet.getByLabel('National ID / Iqama number', { exact: true })).toHaveAttribute('type', 'text');
    await sheet.getByRole('button', { name: 'Save my details' }).click();
    await expect(sheet).toContainText('Saved on this device.');
    await sheet.getByRole('button', { name: 'Close' }).click();

    await openPdf(page, ARABIC);
    await chooseTool(page, 'Fill & sign');
    await tool(page).getByRole('button', { name: 'Fill from my details' }).click();
    const rows = tool(page).getByRole('list', { name: 'Proposed values' }).locator('li');
    // The empty fields only: the name and ID the form already holds are left be.
    await expect(rows).toHaveCount(2);
    await expect(tool(page).getByLabel('Value for الجنسية:')).toHaveValue('سعودي');
    await expect(tool(page).getByLabel('Value for البريد الإلكتروني:')).toHaveValue('m.ali@example.sa');
    expect(await fieldValues(page)).not.toContain('سعودي');
    await tool(page).getByRole('button', { name: 'Fill 2 fields' }).click();
    await expect(tool(page)).toContainText('Filled 2 fields.');
    await expect.poll(() => fieldValues(page)).toContain('سعودي');
    expect(await fieldValues(page)).toContain('m.ali@example.sa');

    // The other way: what the form holds that the profile does not.
    await tool(page).getByRole('button', { name: 'Save these to my details' }).click();
    const learnt = tool(page).getByRole('list', { name: 'Details to save' }).locator('li');
    await expect(learnt).toHaveCount(2);
    await expect(tool(page).getByLabel('Detail for الاسم الكامل:')).toHaveValue('nameAr');
    await expect(tool(page).getByLabel('Value for رقم الهوية:')).toHaveValue('1098765432');
    // Left out: the ID stays as saved.
    await learnt.nth(1).getByRole('checkbox').uncheck();
    await tool(page).getByRole('button', { name: 'Save 1 details' }).click();
    await expect(tool(page)).toContainText('Saved 1 details in “Me”.');

    const again = await myDetails(page);
    await expect(again.getByLabel('Name (Arabic)')).toHaveValue('محمد عبد الله');
    await expect(again.getByLabel('National ID / Iqama number', { exact: true })).toHaveValue('1111111111');
  });

  test('an English form is filled from a second profile, and a line can be moved to another detail', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    const sheet = await myDetails(page);
    await sheet.getByLabel('E-mail').fill('home@example.sa');
    await sheet.getByRole('button', { name: 'Add profile' }).click();
    await sheet.getByLabel('Profile name').fill('Work');
    await sheet.getByLabel('E-mail').fill('m@zood.sa');
    await sheet.getByLabel('Other phone').fill('0112223333');
    await sheet.getByLabel('Passport number').fill('A1234567');
    await sheet.getByRole('button', { name: 'Save my details' }).click();
    await expect(sheet).toContainText('Saved on this device.');
    await expect(sheet.getByRole('tab')).toHaveText(['Me', 'Work']);
    await sheet.getByRole('button', { name: 'Close' }).click();

    await openPdf(page, englishForm());
    await chooseTool(page, 'Fill & sign');
    await tool(page).getByLabel('Use the details of').selectOption({ label: 'Work' });
    await tool(page).getByRole('button', { name: 'Fill from my details' }).click();
    const rows = tool(page).getByRole('list', { name: 'Proposed values' }).locator('li');
    await expect(rows).toHaveCount(2);
    await expect(tool(page).getByLabel('Value for Email address:')).toHaveValue('m@zood.sa');
    await expect(tool(page).getByLabel('Detail for Passport No:')).toHaveValue('passportNo');
    await expect(tool(page).getByLabel('Value for Passport No:')).toHaveValue('A1234567');
    // Moved to another detail by hand, the line takes that detail's value.
    await tool(page).getByLabel('Detail for Passport No:').selectOption('phone2');
    await expect(tool(page).getByLabel('Value for Passport No:')).toHaveValue('0112223333');
    await tool(page).getByRole('button', { name: 'Fill 2 fields' }).click();
    await expect.poll(() => fieldValues(page)).toEqual(['m@zood.sa', '0112223333']);
  });

  test("another person's number is never the person's own: an uncle's box stays empty, one under a guarantor's heading is asked (A33)", async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    const sheet = await myDetails(page);
    await sheet.getByLabel('E-mail').fill('home@example.sa');
    await sheet.getByLabel('Mobile phone').fill('0501234567');
    await sheet.getByRole('button', { name: 'Save my details' }).click();
    await expect(sheet).toContainText('Saved on this device.');
    await sheet.getByRole('button', { name: 'Close' }).click();
    await openPdf(page, formOf('wallet-others-form.pdf', [{ words: 'Email address:', name: 'a' }, { words: 'Uncle mobile:', name: 'b' }, { words: 'Guarantor details' }, { words: 'Mobile:', name: 'c' }]));

    // The card that offers a form's values as it opens ticks only what is the person's.
    const card = page.getByRole('region', { name: 'Fill from My details' });
    await expect(card.getByRole('listitem')).toHaveCount(2);
    await expect(card.getByRole('checkbox', { checked: true })).toHaveCount(1);
    await card.getByRole('button', { name: 'Not now' }).click();

    await chooseTool(page, 'Fill & sign');
    await tool(page).getByRole('button', { name: 'Fill from my details' }).click();
    const rows = tool(page).getByRole('list', { name: 'Proposed values' }).locator('li');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0).getByRole('checkbox')).toBeChecked();
    await expect(rows.nth(1)).toContainText('ZOOD is not sure about this one');
    await expect(rows.nth(1).getByRole('checkbox')).not.toBeChecked();
    await tool(page).getByRole('button', { name: 'Fill 1 fields' }).click();
    await expect.poll(() => fieldValues(page)).toEqual(['home@example.sa', '', '']);
  });

  test("only under a heading ZOOD knows is the person's own ticked: a notary's part is asked, an owner's is filled in (A35)", async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    const sheet = await myDetails(page);
    await sheet.getByLabel('E-mail').fill('home@example.sa');
    await sheet.getByLabel('Mobile phone').fill('0501234567');
    await sheet.getByRole('button', { name: 'Save my details' }).click();
    await expect(sheet).toContainText('Saved on this device.');
    await sheet.getByRole('button', { name: 'Close' }).click();
    await openPdf(page, formOf('wallet-owner-notary.pdf', [{ words: 'Owner' }, { words: 'Email address:', name: 'a' }, { words: 'Notary' }, { words: 'Mobile:', name: 'b' }]));
    const card = page.getByRole('region', { name: 'Fill from My details' });
    await expect(card.getByRole('listitem')).toHaveCount(2);
    await expect(card.getByRole('listitem').nth(0).getByRole('checkbox')).toBeChecked();
    await expect(card.getByRole('listitem').nth(1).getByRole('checkbox')).not.toBeChecked();
    await card.getByRole('button', { name: /^Fill/ }).click();
    await expect.poll(() => fieldValues(page)).toEqual(['home@example.sa', '']);
  });

  test('a form that asks a patient and the insured for the same: neither is ticked, and what only one is asked for is (A37)', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    const sheet = await myDetails(page);
    await sheet.getByLabel('E-mail').fill('home@example.sa');
    await sheet.getByLabel('Mobile phone').fill('0501234567');
    await sheet.getByRole('button', { name: 'Save my details' }).click();
    await expect(sheet).toContainText('Saved on this device.');
    await sheet.getByRole('button', { name: 'Close' }).click();
    await openPdf(page, formOf('wallet-patient-insured.pdf', [{ words: 'Patient' }, { words: 'Mobile:', name: 'a' }, { words: 'Insured' }, { words: 'Mobile:', name: 'b' }, { words: 'Email address:', name: 'c' }]));
    const card = page.getByRole('region', { name: 'Fill from My details' });
    await expect(card.getByRole('listitem')).toHaveCount(3);
    for (const at of [0, 1]) await expect(card.getByRole('listitem').nth(at).getByRole('checkbox')).not.toBeChecked();
    await expect(card.getByRole('listitem').nth(2).getByRole('checkbox')).toBeChecked();
    // The person says which one they are.
    await card.getByRole('listitem').nth(0).getByRole('checkbox').check();
    await card.getByRole('button', { name: /^Fill/ }).click();
    await expect.poll(() => fieldValues(page)).toEqual(['0501234567', '', 'home@example.sa']);
  });
});

test.describe('the Memory', () => {
  test('"remember that" keeps a note, sends nothing, and the next question carries it to the model', async ({ page, stayLocal: _ }) => {
    await installDeviceStub(page, () => 'An answer [p. 1].');
    await page.goto('/');
    await openPdf(page, ARABIC);
    await chooseTool(page, 'AI');
    const ai = page.locator('.pane-end');
    await ai.getByRole('button', { name: /^Download the on-device model \(491 MB, once\)/ }).click();
    const input = ai.getByLabel('Message');
    await expect(ai).toContainText('Messages stay on this device: the model runs inside the app, and nothing is sent anywhere.');
    await input.fill('Remember that I work in procurement at ZOOD');
    await input.press('Enter');
    await expect(page.getByRole('status').filter({ hasText: 'Saved to your Memory.' })).toBeVisible();
    expect((await stubRecord(page)).requests).toHaveLength(0);

    await input.fill('What is this form for?');
    await input.press('Enter');
    await expect.poll(async () => (await stubRecord(page)).requests.length).toBe(1);
    const sent = (await stubRecord(page)).requests[0]!.messages[1]!.content;
    expect(sent).toContain('<about_the_person>\n- I work in procurement at ZOOD\n</about_the_person>');

    const sheet = await myDetails(page);
    const notes = sheet.getByRole('list', { name: 'Memory' });
    await expect(notes).toContainText('I work in procurement at ZOOD');
    await expect(notes).toContainText('from the chat');
    // Turned off, the model reads nothing of it.
    await sheet.getByRole('switch', { name: 'Use my Memory in AI answers' }).uncheck();
    await sheet.getByRole('button', { name: 'Close' }).click();
    await input.fill('And who signs it?');
    await input.press('Enter');
    await expect.poll(async () => (await stubRecord(page)).requests.length).toBe(2);
    expect((await stubRecord(page)).requests[1]!.messages[1]!.content).not.toContain('about_the_person');
  });
});
