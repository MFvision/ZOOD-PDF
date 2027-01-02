import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { chooseTool, embedTiles, fieldValues, pageBox, test } from './helpers';
import { installDeviceStub, stubRecord } from './deviceStub';

/**
 * ZOOD learns who the person is: what they type into a form is offered once
 * to be remembered — never a password or a card — and the next form, a
 * different one, in the other language, is offered filled from it. Nothing is
 * kept without Save, and nothing leaves the device (`stayLocal`).
 * Every person and number here is made up.
 */

interface Field {
  name: string;
  /** Printed beside the box (Latin letters only: the page's font is Helvetica). */
  printed?: string;
  /** The field's own hint in the file, in any language. */
  hint?: string;
}

const utf16 = (text: string) => `<FEFF${[...text].map((c) => c.charCodeAt(0).toString(16).padStart(4, '0')).join('')}>`;

/** A one-page form of empty text fields, one under the other. */
function form(file: string, fields: readonly Field[]): string {
  const y = (index: number) => 700 - index * 40;
  const content = fields.map((field, index) => (field.printed ? `BT /F1 12 Tf 50 ${y(index)} Td (${field.printed}:) Tj ET\n` : '')).join('');
  const first = 6;
  const refs = fields.map((_, index) => `${first + index} 0 R`).join(' ');
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [${refs}] /DA (/Helv 0 Tf 0 g) /DR << /Font << /Helv 5 0 R >> >> >> >>`,
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> /Annots [${refs}] >>`,
    `<< /Length ${content.length} >>\nstream\n${content}endstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    ...fields.map(
      (field, index) =>
        `<< /Type /Annot /Subtype /Widget /FT /Tx /T (${field.name})${field.hint ? ` /TU ${utf16(field.hint)}` : ''} /Rect [220 ${y(index) - 5} 520 ${y(index) + 15}] /F 4 /P 3 0 R /DA (/Helv 11 Tf 0 g) /MK << /BC [0 0 0] >> >>`,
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

/** A one-page letter of plain lines of text: no fields. */
function letter(file: string, lines: readonly string[]): string {
  const content = lines.map((line, index) => `BT /F1 12 Tf 50 ${720 - index * 24} Td (${line}) Tj ET\n`).join('');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}endstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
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

/** A club's joining form, in English, with things that must never be remembered. */
const JOINING = () =>
  form('learn-joining-form.pdf', [
    { name: 'fullName', printed: 'Full name' },
    { name: 'mobile', printed: 'Mobile number' },
    { name: 'mail', printed: 'Email address' },
    { name: 'acct', printed: 'IBAN' },
    { name: 'member', printed: 'Membership number' },
    { name: 'pw', printed: 'Password' },
    { name: 'pay', printed: 'Loyalty code' },
    { name: 'sig', printed: 'Signature' },
  ]);

/** A different form, labelled in Arabic, asking for some of the same things in another order. */
const ARABIC_REQUEST = () =>
  form('learn-arabic-request.pdf', [
    { name: 'f1', hint: 'البريد الإلكتروني' },
    { name: 'f2', hint: 'الاسم الكامل' },
    { name: 'f3', hint: 'رقم الآيبان' },
    { name: 'f4', hint: 'رقم الجوال' },
    { name: 'f5', printed: 'Membership number' },
    { name: 'f6', hint: 'ملاحظات' },
  ]);

/** An Arabic form typed into in Arabic. */
const ARABIC_STAFF = () =>
  form('learn-arabic-staff.pdf', [
    { name: 'a1', hint: 'الاسم الكامل' },
    { name: 'a2', hint: 'رقم الهوية' },
    { name: 'a3', hint: 'المسمى الوظيفي' },
    { name: 'a4', hint: 'كلمة المرور' },
    { name: 'a5', hint: 'ملاحظات' },
  ]);

/** An English form asking for the same person. */
const ENGLISH_STAFF = () =>
  form('learn-english-staff.pdf', [
    { name: 'idno', printed: 'National ID' },
    { name: 'title', printed: 'Job title' },
    { name: 'person', printed: 'Name' },
  ]);

/** Opens a form as a person does; with Fill & sign open the page has file inputs of its own, so the app's is named. */
async function openPdf(page: Page, file: string): Promise<void> {
  await page.locator('input[type="file"].sr-only').first().setInputFiles(file);
  await expect.poll(() => embedTiles(page)).toBeGreaterThan(0);
}

const box = (page: Page, name: string) => page.locator(`embedpdf-container input[name="${name}"]`);

async function type(page: Page, name: string, value: string): Promise<void> {
  const input = box(page, name);
  await input.click();
  await input.fill(value);
  await input.press('Tab');
}

/** Leaves the form: the cursor out of every field. */
async function leaveForm(page: Page): Promise<void> {
  await page.evaluate(() => {
    const active = document.querySelector('embedpdf-container')?.shadowRoot?.activeElement;
    if (active instanceof HTMLElement) active.blur();
  });
}

const row = (card: Locator, value: string) => card.getByRole('listitem').filter({ hasText: value });

async function myDetails(page: Page): Promise<Locator> {
  await page.getByRole('menubar').getByRole('menuitem', { name: 'ZOOD PDF' }).click();
  await page.getByRole('menuitem', { name: /^Settings…/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Settings' });
  await sheet.getByRole('navigation').getByRole('button', { name: 'My details', exact: true }).click();
  return sheet;
}

/** Draws a signature in Fill & sign and takes it in the hand, ready to be put on the page. */
async function takeSignature(page: Page): Promise<void> {
  const pane = page.locator('.pane-end');
  const embed = page.locator('embedpdf-container');
  await pane.getByRole('button', { name: 'Create a signature', exact: true }).click();
  const pad = await embed.locator('canvas[style*="touch-action"]').first().boundingBox();
  if (!pad) throw new Error('no signature pad');
  await page.mouse.move(pad.x + 30, pad.y + 70);
  await page.mouse.down();
  for (const [x, y] of [[120, 50], [210, 84], [300, 54], [370, 70]] as const) await page.mouse.move(pad.x + x, pad.y + y, { steps: 6 });
  await page.mouse.up();
  await embed.getByRole('button', { name: 'Save', exact: true }).click();
  await pane.getByRole('button', { name: 'Place signature', exact: true }).click();
  await embed.getByAltText('Signature').first().click();
}

test.describe('ZOOD learns who you are', () => {
  test('what is typed into a form is offered once, saved in one tap, and fills a different form in Arabic', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openPdf(page, JOINING());
    await chooseTool(page, 'Fill & sign');
    // Nothing is known yet: nothing is offered.
    await expect(page.getByRole('region', { name: 'Fill from My details' })).toHaveCount(0);

    await type(page, 'fullName', 'Salem Test Alnajdi');
    await type(page, 'mobile', '0551234567');
    await type(page, 'mail', 'salem.test@example.sa');
    await type(page, 'acct', 'SA4420000001234567891234');
    await type(page, 'member', 'ZD-7788');
    await type(page, 'pw', 'hunter2-secret');
    await type(page, 'pay', '4111 1111 1111 1111');
    await type(page, 'sig', 'Salem T.');
    await leaveForm(page);

    const card = page.getByRole('region', { name: 'Remember these for next time?' });
    await expect(card).toBeVisible();
    const lines = card.getByRole('listitem');
    await expect(lines).toHaveCount(5);
    // Never a password, a card's number (whatever its label says) or a signature.
    await expect(card).not.toContainText('hunter2');
    await expect(card).not.toContainText('4111');
    await expect(card).not.toContainText('Salem T.');
    // Known details are ticked; a label that is no known detail is offered unticked, under its own name.
    await expect(row(card, 'Salem Test Alnajdi').getByRole('checkbox')).toBeChecked();
    await expect(row(card, '0551234567').getByRole('checkbox')).toBeChecked();
    await expect(row(card, 'salem.test@example.sa').getByRole('checkbox')).toBeChecked();
    await expect(row(card, 'SA4420000001234567891234').getByRole('checkbox')).toBeChecked();
    await expect(row(card, 'ZD-7788')).toContainText('Membership number');
    await expect(row(card, 'ZD-7788').getByRole('checkbox')).not.toBeChecked();
    await row(card, 'ZD-7788').getByRole('checkbox').check();
    await card.getByRole('button', { name: 'Save (5)' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Saved in My details.' })).toBeVisible();
    await expect(card).toHaveCount(0);

    // A different form, labelled in Arabic: offered at once, with what goes where.
    await openPdf(page, ARABIC_REQUEST());
    const offer = page.getByRole('region', { name: 'Fill from My details' });
    await expect(offer).toContainText('Fill 5 fields from My details');
    await expect(row(offer, 'salem.test@example.sa')).toContainText('البريد الإلكتروني');
    await expect(row(offer, 'Salem Test Alnajdi')).toContainText('الاسم الكامل');
    // An IBAN is shown by its last four characters only.
    await expect(row(offer, '••••••1234')).toContainText('رقم الآيبان');
    await expect(offer).not.toContainText('SA4420000001234567891234');
    expect((await fieldValues(page)).join('')).toBe('');
    await offer.getByRole('button', { name: 'Fill 5 fields' }).click();
    await expect.poll(() => fieldValues(page)).toEqual(['salem.test@example.sa', 'Salem Test Alnajdi', 'SA4420000001234567891234', '0551234567', 'ZD-7788', '']);
    await expect(page.getByRole('status').filter({ hasText: 'Filled 5 fields from My details.' })).toBeVisible();
    // What was filled is marked on the page.
    await expect(page.locator('.learn-filled')).toHaveCount(5);
    // Filling from My details teaches nothing new: no card follows.
    await page.waitForTimeout(2500);
    await expect(card).toHaveCount(0);

    // And it is in My details, each in its place.
    const sheet = await myDetails(page);
    await expect(sheet).toContainText('ZOOD learns as you fill');
    await expect(sheet.getByLabel('Name (English)', { exact: true })).toHaveValue('Salem Test Alnajdi');
    await expect(sheet.getByLabel('Mobile phone', { exact: true })).toHaveValue('0551234567');
    await expect(sheet.getByLabel('E-mail', { exact: true })).toHaveValue('salem.test@example.sa');
    await expect(sheet.getByLabel('IBAN', { exact: true })).toHaveValue('SA4420000001234567891234');
    await expect(sheet.getByLabel('Value of Membership number', { exact: true })).toHaveValue('ZD-7788');
    await expect(sheet.getByLabel('Name (Arabic)', { exact: true })).toHaveValue('');
  });

  test('"Not now" keeps nothing, and what was typed before is offered under an empty field', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openPdf(page, JOINING());
    await chooseTool(page, 'Fill & sign');
    await type(page, 'mail', 'salem.test@example.sa');
    await leaveForm(page);
    const card = page.getByRole('region', { name: 'Remember these for next time?' });
    await expect(card.getByRole('listitem')).toHaveCount(1);
    await card.getByRole('button', { name: 'Not now' }).click();
    await expect(card).toHaveCount(0);
    let sheet = await myDetails(page);
    await expect(sheet.getByLabel('E-mail', { exact: true })).toHaveValue('');
    await sheet.getByRole('button', { name: 'Close' }).click();

    // Typed again and kept this time.
    await type(page, 'mail', 'salem.second@example.sa');
    await leaveForm(page);
    await expect(row(card, 'salem.second@example.sa')).toBeVisible();
    await card.getByRole('button', { name: 'Save (1)' }).click();
    await expect(card).toHaveCount(0);

    // The offer on another form is turned down; the field still offers the value when it takes the cursor.
    await openPdf(page, ARABIC_REQUEST());
    const offer = page.getByRole('region', { name: 'Fill from My details' });
    await expect(offer).toContainText('Fill 1 fields from My details');
    await offer.getByRole('button', { name: 'Not now' }).click();
    await expect(offer).toHaveCount(0);
    expect((await fieldValues(page)).join('')).toBe('');
    await chooseTool(page, 'Fill & sign');
    await box(page, 'f1').click();
    const before = page.getByRole('listbox', { name: 'Typed before' });
    await before.getByRole('button', { name: 'salem.second@example.sa' }).click();
    await expect(box(page, 'f1')).toHaveValue('salem.second@example.sa');
    await box(page, 'f1').press('Tab');
    await leaveForm(page);
    await expect.poll(() => fieldValues(page)).toContain('salem.second@example.sa');
    await page.waitForTimeout(2500);
    await expect(card).toHaveCount(0);
    sheet = await myDetails(page);
    await expect(sheet.getByLabel('E-mail', { exact: true })).toHaveValue('salem.second@example.sa');

    // Everything learned is listed there and can be forgotten, line by line.
    const learned = sheet.getByRole('list', { name: 'Typed before' });
    await expect(learned).toContainText('salem.second@example.sa');
    await learned.getByRole('button', { name: 'Forget this value of “E-mail”' }).click();
    await expect(learned).toHaveCount(0);
    // And learning can be switched off: nothing is asked after that.
    await sheet.getByRole('switch', { name: 'Ask to remember what I type in forms and say in the chat' }).uncheck();
    await sheet.getByRole('button', { name: 'Close' }).click();
    await type(page, 'f4', '0551234567');
    await leaveForm(page);
    await page.waitForTimeout(2500);
    await expect(card).toHaveCount(0);
    expect(await fieldValues(page)).toContain('0551234567');
  });

  test('in Arabic: an Arabic form typed in Arabic teaches, "never" is kept, and an English form is filled', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await page.getByRole('menubar').getByRole('combobox', { name: 'Language' }).selectOption({ label: 'العربية' });
    await openPdf(page, ARABIC_STAFF());
    await page.locator('.pane-end .tool-card', { hasText: 'تعبئة وتوقيع' }).first().click();
    await type(page, 'a1', 'سالم تجربة النجدي');
    await type(page, 'a2', '1010101010');
    await type(page, 'a3', 'محاسب');
    await type(page, 'a4', 'سرّي-جدًا-٧٧');
    await type(page, 'a5', 'لا يوجد');
    await leaveForm(page);

    const card = page.getByRole('region', { name: 'أحفظ هذه البيانات للمرة القادمة؟' });
    await expect(card.getByRole('listitem')).toHaveCount(3);
    await expect(card).not.toContainText('سرّي');
    await expect(card).not.toContainText('لا يوجد');
    await expect(row(card, 'سالم تجربة النجدي')).toContainText('الاسم (بالعربية)');
    await expect(row(card, '1010101010')).toContainText('رقم الهوية الوطنية / الإقامة');
    // The ID is never to be asked for again.
    await row(card, '1010101010').getByRole('button', { name: 'لا تسألني عن «رقم الهوية» مرة أخرى' }).click();
    await expect(card.getByRole('listitem')).toHaveCount(2);
    await card.getByRole('button', { name: 'حفظ (2)' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'حُفِظت في «بياناتي».' })).toBeVisible();

    await openPdf(page, ENGLISH_STAFF());
    const offer = page.getByRole('region', { name: 'تعبئة من «بياناتي»' });
    await expect(offer).toContainText('تعبئة الحقول (2) من «بياناتي»');
    await offer.getByRole('button', { name: 'تعبئة الحقول (2)' }).click();
    // The ID was never kept; the name and the job title land in their own fields.
    await expect.poll(() => fieldValues(page)).toEqual(['', 'محاسب', 'سالم تجربة النجدي']);
    // Typed again on this form (Fill & sign is still open), the ID is still not asked for.
    await type(page, 'idno', '1010101010');
    await leaveForm(page);
    await page.waitForTimeout(2500);
    await expect(card).toHaveCount(0);
  });

  test('the chat keeps what you say of yourself, answers it back without a model, and the model reads who you are', async ({ page, stayLocal: _ }) => {
    await installDeviceStub(page, () => 'An answer [p. 1].');
    await page.goto('/');
    await openPdf(page, ENGLISH_STAFF());
    await chooseTool(page, 'AI');
    const ai = page.locator('.pane-end');
    await ai.getByRole('button', { name: /^Download the on-device model \(491 MB, once\)/ }).click();
    const input = ai.getByLabel('Message');
    await expect(ai).toContainText('Messages stay on this device');
    const say = async (text: string) => {
      await input.fill(text);
      await input.press('Enter');
    };
    const requests = async () => (await stubRecord(page)).requests;

    // Asked to be remembered: kept in My details at once, and no model hears it.
    await say('Remember that my mobile is 0551234567');
    await expect(page.getByRole('status').filter({ hasText: 'Saved in My details.' })).toBeVisible();
    await say('احفظ أن ايباني SA4420000001234567891234');
    await expect(input).toHaveValue('');
    expect(await requests()).toHaveLength(0);

    // Asked back, in either language: read from My details, still with no model.
    await say('What is my mobile number?');
    await expect(ai).toContainText('Mobile phone: 0551234567');
    await say('ما هو ايباني؟');
    await expect(ai).toContainText('IBAN: SA4420000001234567891234');
    expect(await requests()).toHaveLength(0);

    // Only said, not asked to be kept: the message goes on as any other, and the card asks.
    await say('اسمي سالم تجربة النجدي');
    const card = page.getByRole('region', { name: 'Remember these for next time?' });
    await expect(card).toContainText('From what you said in the chat.');
    await expect(row(card, 'سالم تجربة النجدي').getByRole('checkbox')).toBeChecked();
    await expect.poll(async () => (await requests()).length).toBe(1);
    await card.getByRole('button', { name: 'Save (1)' }).click();
    await expect(card).toHaveCount(0);

    // The next question carries who the person is to the model on the device — never the IBAN.
    await expect(input).toBeEnabled();
    await say('What is this form for?');
    await expect.poll(async () => (await requests()).length).toBe(2);
    const sent = (await requests())[1]!.messages[1]!.content;
    expect(sent).toContain('<about_the_person>');
    expect(sent).toContain('- Name (Arabic): سالم تجربة النجدي');
    expect(sent).toContain('- Mobile: 0551234567');
    expect(sent).not.toContain('SA44');

    const sheet = await myDetails(page);
    await expect(sheet.getByLabel('Mobile phone', { exact: true })).toHaveValue('0551234567');
    await expect(sheet.getByLabel('IBAN', { exact: true })).toHaveValue('SA4420000001234567891234');
    await expect(sheet.getByLabel('Name (Arabic)', { exact: true })).toHaveValue('سالم تجربة النجدي');
    // The IBAN is not among the notes a model reads.
    await expect(sheet.getByRole('list', { name: 'Memory' })).not.toContainText('SA44');
  });

  test('"Find my details in my documents" reads a picked letter on the device and keeps only what is ticked', async ({ page, stayLocal: _ }) => {
    const file = letter('learn-employment-letter.pdf', [
      'Example Trading Co - To whom it may concern',
      'Name: Salem Test Alnajdi',
      'National ID: 1010101010',
      'Job title: Accountant',
      'Mobile: 0551234567',
      'IBAN: SA44 2000 0001 2345 6789 1234',
      'Card number: 4111 1111 1111 1111',
      'Password: hunter2-secret',
      'For questions write to hr.desk@example.sa',
    ]);
    await page.goto('/');
    const sheet = await myDetails(page);
    await expect(sheet.getByRole('button', { name: 'Find my details in my documents' })).toBeVisible();
    await sheet.locator('.wallet-find input[type="file"]').setInputFiles(file);
    const found = sheet.getByRole('list', { name: 'Details to save' });
    await expect(found.getByRole('listitem')).toHaveCount(6);
    await expect(found).not.toContainText('4111');
    await expect(found).not.toContainText('hunter2');
    // Each line names its file; a labelled value is ticked, one seen only by its shape is not.
    await expect(row(found, 'Salem Test Alnajdi')).toContainText('from “learn-employment-letter.pdf”');
    await expect(row(found, 'SA4420000001234567891234').getByRole('checkbox')).toBeChecked();
    await expect(row(found, 'hr.desk@example.sa').getByRole('checkbox')).not.toBeChecked();
    await row(found, '1010101010').getByRole('checkbox').uncheck();
    await sheet.getByRole('button', { name: 'Save (4)' }).click();
    await expect(sheet).toContainText('Saved in My details.');
    await expect(sheet.getByLabel('Name (English)', { exact: true })).toHaveValue('Salem Test Alnajdi');
    await expect(sheet.getByLabel('Job title', { exact: true })).toHaveValue('Accountant');
    await expect(sheet.getByLabel('Mobile phone', { exact: true })).toHaveValue('0551234567');
    await expect(sheet.getByLabel('IBAN', { exact: true })).toHaveValue('SA4420000001234567891234');
    await expect(sheet.getByLabel('National ID / Iqama number', { exact: true })).toHaveValue('');
    await expect(sheet.getByLabel('E-mail', { exact: true })).toHaveValue('');
  });

  // The break-test of 2026-12-31: the card lay over the foot of the page, where a form is signed.
  test('the card is out of the way while a signature is put where it stood, and comes back after', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openPdf(page, JOINING());
    await chooseTool(page, 'Fill & sign');
    await type(page, 'fullName', 'Salem Test Alnajdi');
    await leaveForm(page);
    const card = page.getByRole('region', { name: 'Remember these for next time?' });
    await expect(card).toBeVisible();
    const over = await card.boundingBox();
    const sheet = await pageBox(page);
    if (!over) throw new Error('no card');
    // A spot on the page that the card covers.
    const x = (Math.max(over.x, sheet.x) + Math.min(over.x + over.width, sheet.x + sheet.width)) / 2;
    const y = over.y + over.height / 2;
    expect(x).toBeGreaterThan(over.x);
    expect(x).toBeLessThan(sheet.x + sheet.width);

    await takeSignature(page);
    await page.mouse.move(x, y, { steps: 4 });
    await page.mouse.click(x, y);
    const handle = page.locator('embedpdf-container [data-epdf-rotation-handle]');
    await expect(handle).toBeVisible();
    // It is still chosen, to be moved or turned: nothing lies over it.
    await expect(card).toBeHidden();
    const corner = page.locator('embedpdf-container [data-epdf-handle="se"]');
    const from = await corner.boundingBox();
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 40, y - 20, { steps: 6 });
    await page.mouse.up();
    await expect.poll(async () => Math.round(((await corner.boundingBox())?.x ?? 0) - (from?.x ?? 0))).toBeLessThan(-30);

    // Done with it: the card asks again, with what it had.
    await page.mouse.click(sheet.x + 20, sheet.y + 20);
    await expect(handle).toBeHidden();
    await expect(card).toBeVisible();
    await expect(row(card, 'Salem Test Alnajdi').getByRole('checkbox')).toBeChecked();
    await card.getByRole('button', { name: 'Save (1)' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Saved in My details.' })).toBeVisible();
  });
});
