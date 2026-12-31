import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { emptyWallet, newProfile } from '../../../packages/ui/src/ai/profile/wallet';
import type { DetailKey } from '../../../packages/ui/src/ai/profile/wallet';
import { installDeviceStub, stubRecord } from './deviceStub';
import { INVOICE, embedTiles, test } from './helpers';
import { callOn } from './pdfBytes';
import { installTalkHost, talkRecord, tellPage } from './talkHost';
import type { TalkHost } from './talkHost';

/**
 * Talking with ZOOD in the chat, in the desktop app (the owner, 2026-12-31):
 * a form filled in by its questions, one at a time — text, tick boxes, radio
 * buttons and lists — in English and in Arabic; the microphone in place of
 * typing; and a conversation about the document, both ways aloud. The
 * microphone, the voice and the hearing model are played (`talkHost.ts`).
 * Every person and number here is made up.
 */

interface Item {
  kind: 'text' | 'tick' | 'list' | 'radio' | 'sign';
  name: string;
  printed?: string;
  hint?: string;
  /** Printed right of a tick box or of each radio button. */
  beside?: string[];
  options?: [string, string][];
  max?: number;
  readOnly?: boolean;
}
const utf16 = (text: string) => `<FEFF${[...text].map((c) => c.charCodeAt(0).toString(16).padStart(4, '0')).join('')}>`;

/** A one-page form, a field a line. */
function form(file: string, items: readonly Item[]): string {
  const y = (at: number) => 720 - at * 40;
  const words = (text: string, x: number, at: number) => `BT /F1 12 Tf ${x} ${y(at)} Td (${text}) Tj ET\n`;
  let content = '';
  const body: string[] = [];
  const first = 6;
  const add = (text: string) => first + body.push(text) - 1;
  const look = (on: boolean) => add(on ? '<< /Type /XObject /Subtype /Form /BBox [0 0 14 14] /Length 27 >>\nstream\n0 g 3 3 8 8 re f 0 0 14 14 re S\nendstream'.replace('/Length 27', '/Length 31') : '<< /Type /XObject /Subtype /Form /BBox [0 0 14 14] /Length 14 >>\nstream\n0 0 14 14 re S\nendstream');
  const on = look(true);
  const off = look(false);
  const fields: number[] = [];
  const widgets: number[] = [];
  items.forEach((item, at) => {
    const rect = (x: number, width: number) => `/Rect [${x} ${y(at) - 3} ${x + width} ${y(at) + 15 - (width === 14 ? 4 : 0)}]`;
    const own = `/T (${item.name})${item.hint ? ` /TU ${utf16(item.hint)}` : ''}${item.readOnly ? ' /Ff 1' : ''}`;
    const widget = '/Type /Annot /Subtype /Widget /F 4 /P 3 0 R';
    if (item.printed) content += words(item.printed, 50, at);
    if (item.kind === 'text') fields.push(add(`<< ${widget} /FT /Tx ${own} ${rect(220, 300)} /DA (/Helv 11 Tf 0 g)${item.max ? ` /MaxLen ${item.max}` : ''} /MK << /BC [0 0 0] >> >>`));
    if (item.kind === 'sign') fields.push(add(`<< ${widget} /FT /Sig ${own} ${rect(220, 300)} >>`));
    if (item.kind === 'list') {
      const options = item.options!.map(([value, shown]) => `[${utf16(value)} ${utf16(shown)}]`).join(' ');
      fields.push(add(`<< ${widget} /FT /Ch ${own} /Ff 131072 /Opt [${options}] ${rect(220, 200)} /DA (/Helv 11 Tf 0 g) /MK << /BC [0 0 0] >> >>`));
    }
    if (item.kind === 'tick') {
      const x = item.printed ? 220 : 50;
      if (item.beside) content += words(item.beside[0]!, x + 20, at);
      fields.push(add(`<< ${widget} /FT /Btn ${own} /V /Off /AS /Off ${rect(x, 14)} /AP << /N << /Yes ${on} 0 R /Off ${off} 0 R >> >> /MK << /CA (4) >> >>`));
    }
    if (item.kind === 'radio') {
      const parent = first + body.length + item.beside!.length;
      const kids = item.beside!.map((one, n) => {
        content += words(one, 240 + n * 100, at);
        return add(`<< ${widget} /Parent ${parent} 0 R /AS /Off ${rect(220 + n * 100, 14)} /AP << /N << /c${n + 1} ${on} 0 R /Off ${off} 0 R >> >> /MK << /CA (l) >> >>`);
      });
      fields.push(add(`<< /FT /Btn /Ff 49152 ${own} /V /Off /Kids [${kids.map((kid) => `${kid} 0 R`).join(' ')}] >>`));
      widgets.push(...kids);
    } else widgets.push(fields.at(-1)!);
  });
  const refs = (list: number[]) => list.map((one) => `${one} 0 R`).join(' ');
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [${refs(fields)}] /DA (/Helv 0 Tf 0 g) /DR << /Font << /Helv 5 0 R >> >> >> >>`,
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> /Annots [${refs(widgets)}] >>`,
    `<< /Length ${content.length} >>\nstream\n${content}endstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    ...body,
  ];
  let pdf = '%PDF-1.7\n';
  const offsets = objects.map((text, at) => {
    const here = pdf.length;
    pdf += `${at + 1} 0 obj\n${text}\nendobj\n`;
    return here;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const path = join(tmpdir(), file);
  writeFileSync(path, pdf, 'latin1');
  return path;
}

const ENGLISH = () =>
  form('talk-english.pdf', [
    { kind: 'text', name: 'name', printed: 'Full name:' },
    { kind: 'text', name: 'mobile', printed: 'Mobile number:', max: 10 },
    { kind: 'text', name: 'mail', printed: 'E-mail:' },
    { kind: 'text', name: 'dob', printed: 'Date of birth:' },
    { kind: 'text', name: 'office', printed: 'Office use only:', readOnly: true },
    { kind: 'tick', name: 'married', beside: ['Married'] },
    { kind: 'radio', name: 'shift', printed: 'Shift', beside: ['Morning', 'Evening'] },
    { kind: 'list', name: 'city', printed: 'City:', options: [['', 'Select a city'], ['RUH', 'Riyadh'], ['JED', 'Jeddah'], ['DMM', 'Dammam']] },
    { kind: 'text', name: 'manager', printed: 'Manager name:' },
    { kind: 'text', name: 'pin', printed: 'Password:' },
    { kind: 'tick', name: 'agree', beside: ['I agree to the terms and conditions'] },
    { kind: 'sign', name: 'sig', printed: 'Signature:' },
  ]);

const ARABIC = () =>
  form('talk-arabic.pdf', [
    { kind: 'text', name: 'a1', hint: 'الاسم الكامل' },
    { kind: 'text', name: 'a2', hint: 'رقم الجوال' },
    { kind: 'text', name: 'a3', hint: 'تاريخ الميلاد' },
    { kind: 'tick', name: 'a4', hint: 'لديه رخصة قيادة' },
    { kind: 'list', name: 'a5', hint: 'المدينة', options: [['r', 'الرياض'], ['j', 'جدة'], ['d', 'الدمام']] },
    { kind: 'tick', name: 'a6', hint: 'أقر بصحة البيانات' },
    { kind: 'sign', name: 'a7', hint: 'التوقيع' },
  ]);

const wallet = (details: Partial<Record<DetailKey, string>>) => {
  const kept = emptyWallet('Me');
  const profile = newProfile('Me');
  Object.assign(profile.details, details);
  return { ...kept, profiles: [profile] };
};

const pane = (page: Page) => page.locator('.pane-end');
const talk = (page: Page) => page.locator('.talk-panel');
const press = (page: Page, name: string) => pane(page).getByRole('button', { name, exact: true }).click();

async function boot(page: Page, file: string, host: TalkHost, more: { lang?: 'ar' | 'en'; answer?: string; theme?: 'light' | 'dark' } = {}): Promise<void> {
  await installDeviceStub(page, () => more.answer ?? 'An answer.');
  await installTalkHost(page, host);
  await page.addInitScript(
    ({ lang, theme }) => {
      (globalThis as unknown as { __deviceStub: { ready: boolean } }).__deviceStub.ready = true;
      localStorage.setItem('warraq.preferences', JSON.stringify({ lang, theme }));
      localStorage.setItem('warraq.fontLibrary', JSON.stringify({ allowed: false }));
      localStorage.setItem('warraq.tour', JSON.stringify({ seen: true, version: 9999 }));
    },
    { lang: more.lang ?? 'en', theme: more.theme ?? 'light' },
  );
  await page.goto('/');
  await openFile(page, file);
  await page.locator('.pane-end .tool-card', { hasText: more.lang === 'ar' ? 'الذكاء' : 'AI' }).first().click();
}
async function openFile(page: Page, file: string): Promise<void> {
  await page.locator('input[type="file"].sr-only').first().setInputFiles(file);
  await expect.poll(() => embedTiles(page)).toBeGreaterThan(0);
}

/** What the form on the screen holds. */
const values = (page: Page): Promise<Record<string, string>> =>
  page.evaluate(async () => {
    type Scope = { getFormValues(): Record<string, string> };
    const registry = await (document.querySelector('embedpdf-container') as unknown as { registry: Promise<{ getPlugin(id: string): { provides?(): { getActiveDocumentId(): string; forDocument(id: string): Scope } } | null }> }).registry;
    const id = registry.getPlugin('document-manager')!.provides!().getActiveDocumentId();
    return { ...registry.getPlugin('form')!.provides!().forDocument(id).getFormValues() };
  });
/** Saves with the keyboard, and reads the fields of the file that was written. */
async function saved(page: Page): Promise<Record<string, string>> {
  await page.locator('.shell').press('Control+s');
  await expect.poll(async () => (await talkRecord(page)).saved.length).toBe(1);
  const path = join(tmpdir(), `talk-saved-${process.env.WARRAQ_E2E_PORT ?? ''}.pdf`);
  writeFileSync(path, Buffer.from((await talkRecord(page)).saved[0]!, 'base64'));
  const { result } = await callOn<{ fields: { name: string; value: string }[] }>('forms.inspect', path);
  return Object.fromEntries(result.fields.map((field) => [field.name, field.value]));
}

test('fills a whole form by its questions, writes only what was confirmed, and leaves the rest to the person', async ({ page, stayLocal: _ }) => {
  const answers: [RegExp, string][] = [
    [/For “? ?Full name.*Sara Ali/, 'Yes, please.'],
    [/Mobile number/, 'Zero five oh, one two three, four five six seven.'],
    [/one two three.*Is that right/, 'No.'],
    [/Mobile number/, '0501234568'],
    [/Is that right/, 'Correct'],
    [/E-mail/, 'sara dot ali at example dot com'],
    [/Is that right/, 'Yes'],
    [/Date of birth/, 'the seventh of March 1990'],
    [/7 March 1990/, 'Yes'],
    [/Should I tick “? ?Married/, 'Yes'],
    [/Shift.*Morning.*Evening/, 'Evening'],
    [/City.*Riyadh.*Jeddah.*Dammam/, 'Jeddah.'],
    [/Manager name/, 'Skip'],
  ];
  let at = 0;
  const heard: string[] = [];
  await boot(page, ENGLISH(), {
    wallet: wallet({ nameEn: 'Sara Ali' }),
    person: (said) => {
      heard.push(said);
      const [expected, reply] = answers[at] ?? [/$^/, ''];
      at += 1;
      return expected.test(said) ? reply : null;
    },
  });
  await press(page, 'Fill this form by talking');
  await expect(talk(page)).toContainText('Finished. I filled in 7 answers.', { timeout: 90_000 });
  // The one skipped, the password, the agreement and the signature.
  await expect(talk(page)).toContainText('4 fields are left for you, such as signatures');
  expect(at, heard.join('\n')).toBe(answers.length);
  const wanted = { name: 'Sara Ali', mobile: '0501234568', mail: 'sara.ali@example.com', dob: '07/03/1990', married: 'Yes', city: 'JED', manager: '', pin: '', agree: 'Off' };
  expect(await values(page)).toMatchObject(wanted);
  const record = await talkRecord(page);
  expect(record.said).not.toContain('SPOKE OVER THE MICROPHONE');
  expect(record.open).toBe(false);
  // None of it went to a model.
  expect((await stubRecord(page)).requests).toHaveLength(0);
  const file = await saved(page);
  expect(file).toMatchObject({ name: 'Sara Ali', mobile: '0501234568', mail: 'sara.ali@example.com', dob: '07/03/1990', married: 'Yes', shift: 'c2', manager: '', pin: '', agree: 'Off' });
  expect(['JED', 'Jeddah']).toContain(file.city);
});

test('fills an Arabic form in Arabic', async ({ page, stayLocal: _ }) => {
  const answers: [RegExp, string][] = [
    [/الاسم الكامل.*سارة العلي/, 'إيه نعم'],
    [/رقم الجوال/, 'صفر خمسة صفر واحد اثنين ثلاثة أربعة خمسة ستة سبعة'],
    [/صح|صحيح/, 'صح'],
    [/تاريخ الميلاد/, 'سبعة مارس ألف وتسعمية وتسعين'],
    [/مارس/, 'نعم'],
    [/رخصة قيادة/, 'لا'],
    [/المدينة.*الرياض.*جدة/, 'جدة'],
  ];
  let at = 0;
  const heard: string[] = [];
  await boot(
    page,
    ARABIC(),
    {
      wallet: wallet({ nameAr: 'سارة العلي' }),
      person: (said) => {
        heard.push(said);
        const [expected, reply] = answers[at] ?? [/$^/, ''];
        at += 1;
        return expected.test(said) ? reply : null;
      },
    },
    { lang: 'ar' },
  );
  await pane(page).locator('.ai-talk').first().click();
  await expect(pane(page).locator('.talk-status')).toHaveCount(0, { timeout: 60_000 });
  expect(at, heard.join('\n')).toBe(answers.length);
  const file = await saved(page);
  expect(file).toMatchObject({ a1: 'سارة العلي', a2: '0501234567', a3: '07/03/1990', a4: 'Off', a6: 'Off' });
  expect(['j', 'جدة']).toContain(file.a5);
});

test('can be answered by buttons and typing, taken back, and stopped; silence writes nothing', async ({ page, stayLocal: _ }) => {
  await boot(page, ENGLISH(), { wallet: wallet({ nameEn: 'Sara Ali' }), person: () => null });
  await pane(page).getByLabel('Message').fill('fill in this form for me');
  await pane(page).getByRole('button', { name: 'Send', exact: true }).click();
  await expect(talk(page)).toContainText('Question 1 of 8');
  // On the smallest window the app opens in, the questions leave the message box in view.
  await page.setViewportSize({ width: 720, height: 480 });
  await expect(pane(page).getByLabel('Message')).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 1400, height: 1000 });
  // Eight seconds of nothing: it says so, waits, and has written nothing.
  await expect(talk(page)).toContainText('I didn’t hear anything.', { timeout: 15_000 });
  expect((await values(page)).name).toBe('');
  await talk(page).getByRole('button', { name: 'Yes', exact: true }).click();
  await expect(talk(page)).toContainText('Question 2 of 8');
  await expect.poll(async () => (await values(page)).name).toBe('Sara Ali');
  await talk(page).getByLabel('Your answer').fill('050 765 4321');
  await talk(page).getByLabel('Your answer').press('Enter');
  await expect(talk(page)).toContainText('0507654321. Is that right?');
  expect((await values(page)).mobile).toBe('');
  await talk(page).getByRole('button', { name: 'Yes', exact: true }).click();
  await expect.poll(async () => (await values(page)).mobile).toBe('0507654321');
  await talk(page).getByRole('button', { name: 'Undo the last answer' }).click();
  await expect.poll(async () => (await values(page)).mobile).toBe('');
  await expect(talk(page)).toContainText('Taken back.');
  await talk(page).getByRole('button', { name: 'End the conversation' }).click();
  await expect(talk(page)).toContainText('Finished. I filled in one answer.');
  expect((await talkRecord(page)).open).toBe(false);
  // The app's own Undo takes the other one back too.
  await talk(page).getByRole('button', { name: 'Close' }).click();
  await expect(talk(page)).toHaveCount(0);
  // A step at a time, last first: the taking back, the mobile number, the name.
  for (const [mobile, name] of [['0507654321', 'Sara Ali'], ['', 'Sara Ali'], ['', '']]) {
    await page.locator('.shell').press('Control+z');
    await expect.poll(async () => { const now = await values(page); return [now.mobile, now.name]; }).toEqual([mobile, name]);
  }
});

test('stops when another file comes to the front, and never writes into it', async ({ page, stayLocal: _ }) => {
  await boot(page, ENGLISH(), { wallet: wallet({ nameEn: 'Sara Ali' }), person: () => null, sayingMs: 1500 });
  await press(page, 'Fill this form by talking');
  await expect(talk(page)).toContainText('Question 1 of 8');
  await openFile(page, ARABIC());
  await expect.poll(async () => Object.keys(await values(page))).toContain('a1');
  await page.waitForTimeout(2500);
  expect(Object.values(await values(page)).filter((value) => value && value !== 'Off')).toEqual([]);
  expect((await talkRecord(page)).open).toBe(false);
  await expect(talk(page).getByRole('button', { name: 'Yes', exact: true })).toHaveCount(0);
});

test('a field filled in by hand meanwhile is left as it is', async ({ page, stayLocal: _ }) => {
  await boot(page, ENGLISH(), { wallet: wallet({ nameEn: 'Sara Ali' }), person: () => null, sayingMs: 60 });
  await press(page, 'Fill this form by talking');
  await expect(talk(page)).toContainText('Question 1 of 8');
  const box = page.locator('embedpdf-container input[name="name"]');
  await box.click();
  await box.fill('Sara A.');
  await box.press('Tab');
  await expect.poll(async () => (await values(page)).name).toBe('Sara A.');
  await talk(page).getByRole('button', { name: 'Yes', exact: true }).click();
  await expect(talk(page)).toContainText('Question 2 of 8');
  expect((await values(page)).name).toBe('Sara A.');
});

test('Ask ZOOD taking the microphone pauses the form, and Speak carries on', async ({ page, stayLocal: _ }) => {
  let replies = 0;
  await boot(page, ENGLISH(), { wallet: wallet({ nameEn: 'Sara Ali' }), person: () => ((replies += 1) === 2 ? 'yes' : null) });
  await press(page, 'Fill this form by talking');
  await expect(talk(page)).toContainText('Listening…');
  // The same details are not offered twice at once.
  await expect(page.locator('.learn-card-fill')).toBeHidden();
  await tellPage(page, 'talk://aside', null);
  await expect(talk(page)).toContainText('Ask ZOOD is using the microphone.');
  await talk(page).getByRole('button', { name: 'Speak', exact: true }).click();
  await expect.poll(async () => (await values(page)).name).toBe('Sara Ali');
});

test('without the hearing model it offers the setup, and the form can still be answered', async ({ page, stayLocal: _ }) => {
  await boot(page, ENGLISH(), { wallet: wallet({ nameEn: 'Sara Ali' }), person: () => null, ear: false, voices: [] });
  await press(page, 'Fill this form by talking');
  await expect(talk(page)).toContainText('Speaking needs a one-time setup first.');
  await expect(talk(page).getByRole('button', { name: 'Set up speaking' })).toBeVisible();
  await talk(page).getByRole('button', { name: 'Yes', exact: true }).click();
  await expect.poll(async () => (await values(page)).name).toBe('Sara Ali');
  expect((await talkRecord(page)).listens).toBe(0);
});

test('a document with no form says so', async ({ page, stayLocal: _ }) => {
  await boot(page, INVOICE, { person: () => null });
  await press(page, 'Fill this form by talking');
  await expect(talk(page)).toContainText('This document has no form fields to fill in.');
});

test('the microphone writes into the message for the person to read, and sends nothing', async ({ page, stayLocal: _ }) => {
  await boot(page, INVOICE, { person: () => 'What is the total of this invoice?' });
  await press(page, 'Speak instead of typing');
  await expect(pane(page).getByLabel('Message')).toHaveValue('What is the total of this invoice?');
  await expect(pane(page).locator('.talk-status')).toHaveCount(0);
  expect((await stubRecord(page)).requests).toHaveLength(0);
});

test('talks about the document, both ways, until the person says stop', async ({ page, stayLocal: _ }) => {
  const replies = ['What is this document?', 'And who sent it?', 'Stop.'];
  let at = 0;
  const heard: string[] = [];
  await boot(
    page,
    INVOICE,
    {
      person: (said) => {
        heard.push(said);
        return replies[at++] ?? null;
      },
    },
    { answer: 'It is an invoice from a shop [p. 1].' },
  );
  await press(page, 'Talk with ZOOD');
  await expect.poll(() => at, { timeout: 60_000 }).toBe(3);
  await expect(pane(page).locator('.talk-status')).toHaveCount(0);
  const log = pane(page).getByRole('log', { name: 'Conversation' });
  await expect(log).toContainText('What is this document?');
  await expect(log).toContainText('And who sent it?');
  // The answer was said, without its page mark; "stop" was not sent to the model.
  expect(heard[1]).toContain('It is an invoice from a shop');
  expect(heard[1]).not.toContain('[p.');
  expect(JSON.stringify((await stubRecord(page)).requests)).not.toContain('Stop.');
  const record = await talkRecord(page);
  expect(record.said).not.toContain('SPOKE OVER THE MICROPHONE');
  expect(record.open).toBe(false);
});
