import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { pageBox, test } from './helpers';
import { ENGLISH, drag, press, save, start, tool, viewer, words } from './markProof';
import type { Lang } from './markProof';
import { callOn } from './pdfBytes';

/**
 * Prepare form on a form someone else made: a field deleted, given back and
 * linked to another (2026-12-31). A deleted field stayed in the saved file
 * with its answer, Undo gave back a damaged one, two of the file's own could
 * not be linked and Undo left a link standing.
 */
const OWN = fileURLToPath(new URL('../../../tests/fixtures/forms/own-fields.pdf', import.meta.url));

/** Where each field stands on the page, in points from its foot (`make_own_fields.py`). */
const AT = {
  Total: [230, 710],
  City: [230, 670],
  Town: [230, 630],
  القسم: [230, 590],
  Size: [230, 550],
  Agree: [228, 508],
  News: [228, 478],
  Other: [228, 448],
  cash: [228, 408],
  card: [268, 408],
  red: [228, 378],
  blue: [268, 378],
  'person.first': [230, 340],
} as const;
type Name = keyof typeof AT;

interface Field {
  name: string;
  type: string;
  value: string;
  states: string[];
  tooltip?: string;
  widgets: { page: number }[];
}
const fieldsIn = async (file: string): Promise<Field[]> => (await callOn<{ fields: Field[] }>('forms.inspect', file)).result.fields;
/** A field in few words: its name, its answer and how many boxes it has. */
const short = (fields: Field[]) => fields.map((field) => `${field.name}=${field.value} (${field.widgets.length})`);

const press2 = (page: Page, name: Name) => clickAt(page, AT[name][0], AT[name][1]);
async function clickAt(page: Page, x: number, y: number): Promise<void> {
  const box = await pageBox(page);
  await page.mouse.click(box.x + (box.width * x) / 595, box.y + (box.height * (842 - y)) / 842);
}

/** What the page view holds, asked of PDFium: each box by its field's name and answer. */
const held = (page: Page): Promise<string[]> =>
  page.evaluate(async () => {
    type Doc = { pages: unknown[] };
    type Registry = {
      getPlugin(id: string): { provides?: () => { getActiveDocument(): Doc | null } } | null;
      getEngine(): { getPageAnnoWidgets(doc: Doc, page: unknown): { toPromise(): Promise<{ field?: { name?: string; value?: string } }[]> } };
    };
    const registry = await (document.querySelector('embedpdf-container') as unknown as { registry: Promise<Registry> }).registry;
    const doc = registry.getPlugin('document-manager')?.provides?.().getActiveDocument();
    if (!doc) return [];
    return (await registry.getEngine().getPageAnnoWidgets(doc, doc.pages[0]).toPromise()).map((box) => `${box.field?.name}=${box.field?.value}`);
  });

const gear = (page: Page, lang: Lang) => viewer(page).getByRole('button', { name: lang === 'ar' ? 'خصائص الحقل' : /widgetEdit|properties/i });
const nameBox = (page: Page, lang: Lang): Locator =>
  viewer(page).locator('label, div').filter({ hasText: lang === 'ar' ? /^اسم الحقل/ : /^Field Name/ }).locator('input').first();
/** The cursor out of the properties' boxes, where Undo is the typing's. */
const leave = (page: Page) => page.evaluate(() => (document.activeElement?.shadowRoot?.activeElement as HTMLElement | null)?.blur());

async function prepare(page: Page, lang: Lang, file = OWN): Promise<void> {
  await start(page, lang, file);
  await tool(page, lang, 'tool.prepareForm');
}

/** On a big file, or with the computer busy, each thing asked of PDFium takes a while. */
const slowly = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const post = Worker.prototype.postMessage as (...all: unknown[]) => void;
    Worker.prototype.postMessage = function (this: Worker, ...all: unknown[]) {
      setTimeout(() => post.apply(this, all), 150);
    };
  });

/** Opens a form to be filled in. */
async function fill(page: Page, file = OWN): Promise<void> {
  await start(page, 'en', file);
  await tool(page, 'en', 'tool.fillSign');
  await expect(page.locator('.pane-end').getByRole('button', { name: words('en', 'action.fillForm'), exact: true })).toHaveAttribute('aria-pressed', 'true');
}

/** Chooses a field and opens its properties. */
async function open(page: Page, lang: Lang, name: Name, called?: string): Promise<void> {
  await expect(async () => {
    await press2(page, name);
    await expect(gear(page, lang)).toBeVisible({ timeout: 1000 });
  }).toPass();
  if (!(await nameBox(page, lang).isVisible())) await gear(page, lang).click();
  // The properties are this field's, not the one's that was open before.
  const group = { red: 'Colour', cash: 'Pay', card: 'Pay' } as Partial<Record<Name, string>>;
  await expect(nameBox(page, lang)).toHaveValue(called ?? group[name] ?? name);
}

async function remove(page: Page, lang: Lang, name: Name): Promise<void> {
  await expect(async () => {
    await press2(page, name);
    await expect(gear(page, lang)).toBeVisible({ timeout: 1000 });
  }).toPass();
  await page.keyboard.press('Delete');
  await expect(gear(page, lang)).toBeHidden();
}

const KINDS = [
  ['Total', 'a field worked out from others', 'Total'],
  ['القسم', 'a field named in Arabic', 'القسم'],
  ['Size', 'a drop-down that stores other values than it shows', 'Size'],
  ['Agree', 'a ticked box', 'Agree'],
  ['person.first', 'a field below another', 'person.first'],
] as const;

for (const [at, what, name] of KINDS) {
  test(`${what}, deleted, is not in the saved file any more: not its name, its answer or its calculation`, async ({ page, stayLocal: _ }) => {
    const before = short(await fieldsIn(OWN));
    await prepare(page, 'en');
    await remove(page, 'en', at);
    await expect.poll(async () => (await held(page)).length).toBe(14);
    const saved = await save(page, `undo-gone-${name}`);
    expect(short(await fieldsIn(saved))).toEqual(before.filter((line) => !line.startsWith(`${name}=`)));
    const added = readFileSync(saved).subarray(readFileSync(OWN).length).toString('latin1');
    expect(added, 'no trace of how it was done').not.toMatch(/zood/i);
    if (name === 'Total') expect((await callOn<{ order: string[] }>('forms.inspect', saved)).result.order ?? []).toEqual([]);
  });

  test(`${what}, deleted and given back by Undo, is the one it was: the saved file is the file that was opened`, async ({ page, stayLocal: _ }) => {
    await prepare(page, 'en');
    const before = await held(page);
    await remove(page, 'en', at);
    await expect.poll(async () => (await held(page)).length).toBe(14);
    for (const [keys, count] of [['z', 15], ['Shift+z', 14], ['z', 15]] as const) {
      await page.keyboard.press(`ControlOrMeta+${keys}`);
      await expect.poll(async () => (await held(page)).length).toBe(count);
    }
    expect(await held(page)).toEqual(before);
    const saved = await save(page, `undo-back-${name}`);
    expect(readFileSync(saved).equals(readFileSync(OWN)), 'not one byte differs').toBe(true);
  });
}

test('the chosen radio button deleted: the question stays, with nothing chosen; Undo gives the choice back', async ({ page, stayLocal: _ }) => {
  await prepare(page, 'en');
  await remove(page, 'en', 'card');
  await expect.poll(async () => (await held(page)).length).toBe(14);
  const saved = await save(page, 'undo-radio-gone');
  expect(short(await fieldsIn(saved))).toContain('Pay=Off (1)');
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await held(page)).length).toBe(15);
  const back = await save(page, 'undo-radio-back');
  expect(short(await fieldsIn(back))).toEqual(short(await fieldsIn(OWN)));
});

test('a name that was deleted is free again: a new field of that name does not take the old answer', async ({ page, stayLocal: _ }) => {
  await prepare(page, 'en');
  await remove(page, 'en', 'City');
  await open(page, 'en', 'Town');
  await nameBox(page, 'en').fill('City');
  await nameBox(page, 'en').press('Tab');
  await expect.poll(() => held(page)).toContain('City=Jeddah');
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  const saved = await save(page, 'undo-name-free');
  expect(short(await fieldsIn(saved)).filter((line) => /City|Town/.test(line))).toEqual(['City=Jeddah (1)']);
});

test('a field given a new name and then deleted comes back with Undo, under that name; Undo again gives it the old one', async ({ page, stayLocal: _ }) => {
  await prepare(page, 'en');
  const before = await held(page);
  await open(page, 'en', 'City');
  await nameBox(page, 'en').fill('Home');
  await nameBox(page, 'en').press('Tab');
  await expect.poll(() => held(page)).toContain('Home=Riyadh');
  await leave(page);
  await page.keyboard.press('Delete');
  await expect.poll(async () => (await held(page)).length).toBe(14);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => held(page)).toEqual(before.map((line) => (line === 'City=Riyadh' ? 'Home=Riyadh' : line)));
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => held(page)).toEqual(before);
  // Both at once, and both again.
  for (const keys of ['Shift+z', 'Shift+z', 'z', 'z']) await page.keyboard.press(`ControlOrMeta+${keys}`);
  await expect.poll(() => held(page)).toEqual(before);
  const saved = await save(page, 'undo-renamed-deleted');
  expect(await fieldsIn(saved)).toEqual(await fieldsIn(OWN));
});

test('a field drawn and taken back leaves nothing in the form', async ({ page, stayLocal: _ }) => {
  await prepare(page, 'en');
  await press(page, 'en', 'action.textField');
  await drag(page, [0.3, 0.75], [0.6, 0.78]);
  await expect.poll(async () => (await held(page)).length).toBe(16);
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await held(page)).length).toBe(15);
  const saved = await save(page, 'undo-drawn-gone');
  expect(await fieldsIn(saved)).toEqual(await fieldsIn(OWN));
});

for (const key of ['action.textField', 'action.checkbox', 'action.radio', 'action.dropdown', 'action.listbox'] as const) {
  test(`a field drawn here is printed by every reader: ${key}`, async ({ page, stayLocal: _ }) => {
    await start(page, 'en', ENGLISH);
    await tool(page, 'en', 'tool.prepareForm');
    await press(page, 'en', key);
    await drag(page, [0.3, 0.75], [0.36, 0.79]);
    await expect.poll(async () => (await held(page)).length).toBe(1);
    const saved = readFileSync(await save(page, `undo-print-${key}`)).toString('latin1');
    // The box as it was written last; bit 3 of its flags is Print (ISO 32000-1, table 165).
    const box = saved.split('endobj').filter((object) => /\/Subtype\s*\/Widget/.test(object)).at(-1) ?? '';
    expect(Number(/\/F (\d+)/.exec(box)?.[1] ?? 0) & 4, box).toBe(4);
  });
}

for (const lang of ['ar', 'en'] as const) {
  test(`two fields the file came with, linked by name: asked by the app in ${lang === 'ar' ? 'Arabic' : 'English'}, one field in the file; Undo parts them with their own answers`, async ({ page, stayLocal: _ }) => {
    page.on('dialog', (dialog) => {
      throw new Error(`the browser asked: ${dialog.message()}`);
    });
    await prepare(page, lang);
    const before = await held(page);
    await open(page, lang, 'City');
    const link = async () => {
      await nameBox(page, lang).fill('Town');
      await nameBox(page, lang).press('Tab');
      return page.getByRole('dialog', { name: words(lang, 'forms.link.title') });
    };
    const asked = await link();
    await expect(asked).toContainText('Town');
    await asked.getByRole('button', { name: words(lang, 'confirm.cancel') }).last().click();
    await expect(nameBox(page, lang), 'no: the name it had').toHaveValue('City');
    expect(await held(page)).toEqual(before);

    await (await link()).getByRole('button', { name: words(lang, 'forms.link.go') }).click();
    await expect.poll(async () => (await held(page)).filter((line) => line === 'Town=Jeddah').length).toBe(2);
    await expect(nameBox(page, lang)).toHaveValue('Town');
    const linked = await save(page, `undo-linked-${lang}`);
    expect(short(await fieldsIn(linked)).filter((line) => /City|Town/.test(line))).toEqual(['Town=Jeddah (2)']);

    await leave(page);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => held(page)).toEqual(before);
    await expect(nameBox(page, lang)).toHaveValue('City');
    const parted = await save(page, `undo-parted-${lang}`);
    expect(await fieldsIn(parted)).toEqual(await fieldsIn(OWN));

    // Quickly there and back: each counts.
    for (const keys of ['Shift+z', 'z', 'Shift+z']) await page.keyboard.press(`ControlOrMeta+${keys}`);
    await expect.poll(async () => (await held(page)).filter((line) => line === 'Town=Jeddah').length).toBe(2);
    const again = await save(page, `undo-linked-again-${lang}`);
    expect(short(await fieldsIn(again)).filter((line) => /City|Town/.test(line))).toEqual(['Town=Jeddah (2)']);
  });
}

test('linked fields are one: an answer given to one is the other’s, a new name both take, and one deleted leaves the answer', async ({ page, stayLocal: _ }) => {
  await prepare(page, 'en');
  await open(page, 'en', 'City');
  await nameBox(page, 'en').fill('Town');
  await nameBox(page, 'en').press('Tab');
  await page.getByRole('dialog').getByRole('button', { name: words('en', 'forms.link.go') }).click();
  await expect.poll(async () => (await held(page)).filter((line) => line === 'Town=Jeddah').length).toBe(2);
  await nameBox(page, 'en').fill('Home');
  await nameBox(page, 'en').press('Tab');
  await expect.poll(async () => (await held(page)).filter((line) => line === 'Home=Jeddah').length).toBe(2);
  await leave(page);

  await tool(page, 'en', 'tool.fillSign');
  await expect(page.locator('.pane-end').getByRole('button', { name: words('en', 'action.fillForm'), exact: true })).toHaveAttribute('aria-pressed', 'true');
  await press2(page, 'Town');
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('Dammam');
  await page.keyboard.press('Tab');
  await expect.poll(async () => (await held(page)).filter((line) => line === 'Home=Dammam').length).toBe(2);
  const saved = await save(page, 'undo-one-answer');
  expect(short(await fieldsIn(saved)).filter((line) => /Home|City|Town/.test(line))).toEqual(['Home=Dammam (2)']);

  await tool(page, 'en', 'tool.prepareForm');
  await remove(page, 'en', 'City');
  await expect.poll(async () => (await held(page)).filter((line) => line === 'Home=Dammam').length).toBe(1);
  const left = await save(page, 'undo-one-left');
  expect(short(await fieldsIn(left)).filter((line) => /Home|City|Town/.test(line))).toEqual(['Home=Dammam (1)']);
});

test('ticks: the same answer when linked, their own after Undo; ones that stand for different answers are refused in words', async ({ page, stayLocal: _ }) => {
  await prepare(page, 'ar');
  const before = await held(page);
  await open(page, 'ar', 'News');
  await nameBox(page, 'ar').fill('Agree');
  await nameBox(page, 'ar').press('Tab');
  await page.getByRole('dialog').getByRole('button', { name: words('ar', 'forms.link.go') }).click();
  await expect.poll(async () => (await held(page)).filter((line) => line === 'Agree=Yes').length).toBe(2);
  const linked = await save(page, 'undo-ticks');
  expect(short(await fieldsIn(linked)).filter((line) => /Agree|News/.test(line))).toEqual(['Agree=Yes (2)']);
  await leave(page);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => held(page)).toEqual(before);
  const parted = await save(page, 'undo-ticks-parted');
  expect(short(await fieldsIn(parted))).toEqual(short(await fieldsIn(OWN)));

  // The buttons under the box chosen lie over the next one.
  await clickAt(page, 520, 300);
  await expect(gear(page, 'ar')).toBeHidden();
  await open(page, 'ar', 'Other');
  await nameBox(page, 'ar').fill('Agree');
  await nameBox(page, 'ar').press('Tab');
  await page.getByRole('dialog').getByRole('button', { name: words('ar', 'forms.link.go') }).click();
  await expect(viewer(page).getByText(words('ar', 'forms.link.otherTicks'))).toBeVisible();
  await expect(nameBox(page, 'ar')).toHaveValue('Other');
  expect(await held(page)).toEqual(before);
});

test('two questions of radio buttons made one: one choice between them, and Undo gives each its own', async ({ page, stayLocal: _ }) => {
  await prepare(page, 'en');
  const before = await held(page);
  await open(page, 'en', 'red');
  await nameBox(page, 'en').fill('Pay');
  await nameBox(page, 'en').press('Tab');
  await expect.poll(async () => (await held(page)).filter((line) => line.startsWith('Pay=')).length).toBe(4);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const joined = await save(page, 'undo-radios');
  const pay = (await fieldsIn(joined)).filter((field) => /Pay|Colour/.test(field.name));
  expect(short(pay)).toEqual(['Pay=card (4)']);
  expect(new Set(pay[0]!.states).size).toBe(4);
  await leave(page);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => held(page)).toEqual(before);
  const parted = await save(page, 'undo-radios-parted');
  expect(short(await fieldsIn(parted))).toEqual(short(await fieldsIn(OWN)));
});

test('a drawn field given the name of one the file came with: one field, its box no parent of boxes', async ({ page, stayLocal: _ }) => {
  await prepare(page, 'en');
  await press(page, 'en', 'action.textField');
  await drag(page, [0.3, 0.75], [0.6, 0.78]);
  await expect.poll(async () => (await held(page)).length).toBe(16);
  await page.keyboard.press('Escape');
  await expect(async () => {
    await clickAt(page, 200, 842 - 842 * 0.765);
    await expect(gear(page, 'en')).toBeVisible({ timeout: 1000 });
  }).toPass();
  if (!(await nameBox(page, 'en').isVisible())) await gear(page, 'en').click();
  await nameBox(page, 'en').fill('City');
  await nameBox(page, 'en').press('Tab');
  await page.getByRole('dialog').getByRole('button', { name: words('en', 'forms.link.go') }).click();
  await expect.poll(async () => (await held(page)).filter((line) => line === 'City=Riyadh').length).toBe(2);
  const saved = await save(page, 'undo-drawn-linked');
  const city = (await fieldsIn(saved)).filter((field) => field.name === 'City');
  expect(short(city)).toEqual(['City=Riyadh (2)']);
  const both = readFileSync(saved).toString('latin1').split('endobj').filter((object) => /\/Subtype\s*\/Widget/.test(object) && /\/Kids/.test(object));
  expect(both, 'a box is not a field of boxes').toEqual([]);
});

// The second button too: Undo asked the first button of the question to go off,
// which it was already, and the choice stayed (row L19, sent back 2026-12-31).
for (const name of ['red', 'blue'] as const) {
  test(`Undo of the first choice among radio buttons takes the choice off, on the page and in the file (${name})`, async ({ page, stayLocal: _ }) => {
    await fill(page);
    await expect(async () => {
      await press2(page, name);
      expect(await held(page)).toContain(`Colour=${name}`);
    }).toPass();
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(async () => (await held(page)).filter((line) => line === `Colour=${name}`)).toEqual([]);
    const saved = await save(page, `undo-first-choice-${name}`);
    expect(short(await fieldsIn(saved))).toEqual(short(await fieldsIn(OWN)));
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect.poll(() => held(page)).toContain(`Colour=${name}`);
    expect(short(await fieldsIn(await save(page, `undo-first-choice-again-${name}`)))).toContain(`Colour=${name} (2)`);
  });
}

test('a first choice, a second one and a tick are taken back one by one', async ({ page, stayLocal: _ }) => {
  await fill(page);
  const before = await held(page);
  const colour = async () => (await held(page)).filter((line) => line.startsWith('Colour='));
  await expect(async () => {
    await press2(page, 'blue');
    expect(await held(page)).toContain('Colour=blue');
  }).toPass();
  await press2(page, 'red');
  await expect.poll(() => held(page)).toContain('Colour=red');
  await press2(page, 'News');
  await expect.poll(() => held(page)).toContain('News=Yes');
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => held(page)).toContain('News=Off');
  expect(await colour()).toContain('Colour=red');
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(colour).toContain('Colour=blue');
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => held(page)).toEqual(before);
  expect(short(await fieldsIn(await save(page, 'undo-choices')))).toEqual(short(await fieldsIn(OWN)));
});

test('Undo pressed while the first answer of all is still being written takes it back, and is off again after', async ({ page, stayLocal: _ }) => {
  await fill(page);
  const before = await held(page);
  await slowly(page);
  const undo = viewer(page).getByRole('button', { name: 'Undo', exact: true });
  // The form may still be made ready to fill in: a tick that does nothing is pressed again.
  await expect(async () => {
    await press2(page, 'News');
    await expect.poll(() => held(page), { timeout: 8000, intervals: [5] }).toContain('News=Yes');
  }).toPass();
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => held(page)).toEqual(before);
  await page.waitForTimeout(3000);
  expect(await held(page)).toEqual(before);
  await expect(undo, 'drawn as off: EmbedPDF says it in no other way').toHaveClass(/cursor-not-allowed/);
});

test('Undo pressed while an answer is still being written takes back that one', async ({ page, stayLocal: _ }) => {
  await fill(page);
  const before = await held(page);
  await expect(async () => {
    await press2(page, 'blue');
    expect(await held(page)).toContain('Colour=blue');
  }).toPass();
  await expect(viewer(page).getByRole('button', { name: 'Undo', exact: true })).not.toHaveClass(/cursor-not-allowed/);
  const chosen = await held(page);
  await slowly(page);
  for (const name of ['News', 'red'] as const) {
    await press2(page, name);
    await page.keyboard.press('ControlOrMeta+z');
    await page.waitForTimeout(4000);
    expect(await held(page), name).toEqual(chosen);
  }
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => held(page)).toEqual(before);
});

test('Undo of the first choice in a drop-down or a list leaves nothing chosen, in the file too', async ({ page, stayLocal: _ }) => {
  const plain = fileURLToPath(new URL('../../../tests/fixtures/forms/choices-plain.pdf', import.meta.url));
  await fill(page, plain);
  const answer = async (name: string) => (await held(page)).filter((line) => line.startsWith(`${name}=`));
  for (const [name, option] of [['city', 'Jeddah'], ['dept', 'Finance'], ['region', 'الغربية']] as const) {
    const box = viewer(page).locator(`select[name="${name}"]`);
    await expect(box).toBeVisible();
    await box.selectOption(option);
    await expect.poll(() => answer(name)).not.toEqual([`${name}=`]);
    await leave(page);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => answer(name), name).toEqual([`${name}=`]);
  }
  for (const [name, option] of [['level', 'Senior'], ['skills', 'Excel']] as const) {
    await viewer(page).getByText(option, { exact: true }).click();
    await expect.poll(() => answer(name)).toEqual([`${name}=${option}`]);
    await leave(page);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => answer(name), name).toEqual([`${name}=`]);
  }
  expect(short(await fieldsIn(await save(page, 'undo-first-drop-down')))).toEqual(short(await fieldsIn(plain)));
});

/** `own-fields.pdf` with some words of it changed for others as long. */
function changed(name: string, words: [string, string][]): string {
  let bytes = readFileSync(OWN).toString('latin1');
  for (const [was, now] of words) {
    expect(was.length).toBe(now.length);
    expect(bytes.split(was).length, was).toBe(2);
    bytes = bytes.replace(was, now);
  }
  const path = test.info().outputPath(name);
  writeFileSync(path, bytes, 'latin1');
  return path;
}

test('two fields that share a name in the file: one renamed, deleted and both taken back leaves them two fields', async ({ page, stayLocal: _ }) => {
  // Row L38, 2026-12-31: Save made one field of the two.
  const twins = changed('twins.pdf', [['/T (Town)', '/T (City)']]);
  await prepare(page, 'en', twins);
  const before = await held(page);
  await open(page, 'en', 'City');
  await nameBox(page, 'en').fill('Home');
  await nameBox(page, 'en').press('Tab');
  await expect.poll(async () => (await held(page)).some((line) => line.startsWith('Home='))).toBe(true);
  await leave(page);
  await page.keyboard.press('Delete');
  await expect.poll(async () => (await held(page)).length).toBe(14);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await held(page)).length).toBe(15);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => held(page)).toEqual(before);
  const saved = await save(page, 'undo-twins');
  expect(await fieldsIn(saved)).toEqual(await fieldsIn(twins));
  expect(readFileSync(saved).equals(readFileSync(twins))).toBe(true);
});

// Row L49, 2027-01-01: every box of the name was drawn again where one of them holds words, a tick
// too, so a form's own cross came back as a check mark in a box. A name changes no picture.
for (const [what, words, name] of [
  ['a field', [], 'City'],
  ['one of two fields that share a name', [['/T (Town)', '/T (City)']], 'City'],
  ['a tick box that shares its name with a field of words', [['/T (Agree) ', '/T (City)  ']], 'Agree'],
] as [string, [string, string][], Name][]) {
  test(`${what}, renamed and the name taken back: the saved file is the file that was opened`, async ({ page, stayLocal: _ }) => {
    const file = changed('name-back.pdf', words);
    await prepare(page, 'en', file);
    const before = await held(page);
    await open(page, 'en', name, 'City');
    await nameBox(page, 'en').fill('Home');
    await nameBox(page, 'en').press('Tab');
    await expect.poll(async () => (await held(page)).some((line) => line.startsWith('Home='))).toBe(true);
    await leave(page);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => held(page)).toEqual(before);
    const saved = await save(page, 'undo-name-back');
    expect(readFileSync(saved).subarray(readFileSync(file).length).toString('latin1')).toBe('');
    expect(readFileSync(saved).equals(readFileSync(file))).toBe(true);
  });
}

// Undo took the name back first, as the new name was a step only once all of it was done: the
// field stayed deleted, and of two with one name it came back under the new one (2026-12-31).
for (const [what, words] of [['a field', []], ['one of two fields that share a name', [['/T (Town)', '/T (City)']]]] as [string, [string, string][]][]) {
  test(`${what}, renamed and deleted in one breath: Undo gives it back, and Undo again gives it its name`, async ({ page, stayLocal: _ }) => {
    const file = changed('at-once.pdf', words);
    await prepare(page, 'en', file);
    const before = await held(page);
    await open(page, 'en', 'City');
    await nameBox(page, 'en').fill('Home');
    await nameBox(page, 'en').press('Tab');
    await expect.poll(async () => (await held(page)).some((line) => line.startsWith('Home=')), { intervals: [5] }).toBe(true);
    await leave(page);
    await page.keyboard.press('Delete');
    await expect.poll(async () => (await held(page)).length, { intervals: [5] }).toBe(14);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(async () => (await held(page)).length).toBe(15);
    expect((await held(page)).some((line) => line.startsWith('Home='))).toBe(true);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => held(page)).toEqual(before);
    const saved = await save(page, 'undo-at-once');
    expect(await fieldsIn(saved)).toEqual(await fieldsIn(file));
  });
}

test('Undo pressed while two fields are still being linked parts them again, and takes back nothing else', async ({ page, stayLocal: _ }) => {
  // Row L42, 2026-12-31: the link was no step of Undo's yet, so Undo took back what was done before it.
  await prepare(page, 'en');
  await open(page, 'en', 'Town');
  await nameBox(page, 'en').fill('Village');
  await nameBox(page, 'en').press('Tab');
  await expect.poll(() => held(page)).toContain('Village=Jeddah');
  const before = await held(page);
  await slowly(page);
  await nameBox(page, 'en').fill('City');
  await nameBox(page, 'en').press('Tab');
  await page.getByRole('dialog').getByRole('button', { name: words('en', 'forms.link.go') }).click();
  await leave(page);
  await page.keyboard.press('ControlOrMeta+z');
  // Long enough for the link and its Undo to be written.
  await page.waitForTimeout(6000);
  expect(await held(page)).toEqual(before);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect.poll(async () => (await held(page)).filter((line) => line === 'City=Riyadh').length).toBe(2);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => held(page)).toEqual(before);
  expect(short(await fieldsIn(await save(page, 'undo-linking')))).toEqual(short(await fieldsIn(OWN)).map((line) => line.replace('Town=', 'Village=')));
});

test('a file that arrives with marks like ours in it loses no field, and its fields can be deleted and given back', async ({ page, stayLocal: _ }) => {
  // The judge's note on PR 173, 2026-12-31: such a field was gone at the next save.
  const arrived = changed('arrived.pdf', [['/TU (Where you live)', '/ZoodField (away 4 )']]);
  await prepare(page, 'en', arrived);
  await expect.poll(() => held(page), 'it is on the page').toContain('City=Riyadh');
  await remove(page, 'en', 'Town');
  await expect.poll(async () => (await held(page)).length).toBe(14);
  const without = await save(page, 'undo-arrived');
  expect(short(await fieldsIn(without))).toEqual(short(await fieldsIn(arrived)).filter((line) => !line.startsWith('Town=')));
  await remove(page, 'en', 'City');
  await expect.poll(async () => (await held(page)).length).toBe(13);
  expect(short(await fieldsIn(await save(page, 'undo-arrived-gone')))).toEqual(short(await fieldsIn(arrived)).filter((line) => !/^(Town|City)=/.test(line)));
  for (const count of [14, 15]) {
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(async () => (await held(page)).length).toBe(count);
  }
  expect(short(await fieldsIn(await save(page, 'undo-arrived-back')))).toEqual(short(await fieldsIn(arrived)));
});

test('a drop-down moved keeps what its options stand for, and Undo puts it back as it was', async ({ page, stayLocal: _ }) => {
  await prepare(page, 'en');
  const box = await pageBox(page);
  const at = (x: number, y: number) => [box.x + (box.width * x) / 595, box.y + (box.height * (842 - y)) / 842] as const;
  await expect(async () => {
    await press2(page, 'Size');
    await expect(gear(page, 'en')).toBeVisible({ timeout: 1000 });
  }).toPass();
  await page.mouse.move(...at(230, 550));
  await page.mouse.down();
  await page.mouse.move(...at(260, 545), { steps: 5 });
  await page.mouse.up();
  const moved = await save(page, 'undo-moved');
  const added = readFileSync(moved).subarray(readFileSync(OWN).length).toString('latin1');
  expect(added, 'it was moved').toMatch(/\/Rect/);
  expect(added).not.toMatch(/\/Opt\s*\[\s*\(/);
  expect((await fieldsIn(moved)).find((field) => field.name === 'Size')?.value).toBe((await fieldsIn(OWN)).find((field) => field.name === 'Size')?.value);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => held(page)).toContain('Size=L');
  const back = await save(page, 'undo-moved-back');
  expect(await fieldsIn(back)).toEqual(await fieldsIn(OWN));
});

test('a field below another keeps its name when it is changed, takes a new one, and is not linked to one outside its group', async ({ page, stayLocal: _ }) => {
  await prepare(page, 'en');
  const before = await held(page);
  await open(page, 'en', 'person.first');
  await nameBox(page, 'en').fill('City');
  await nameBox(page, 'en').press('Tab');
  await page.getByRole('dialog').getByRole('button', { name: words('en', 'forms.link.go') }).click();
  await expect(viewer(page).getByText(words('en', 'forms.link.otherGroup'))).toBeVisible();
  expect(await held(page)).toEqual(before);
  await nameBox(page, 'en').fill('person.given');
  await nameBox(page, 'en').press('Tab');
  await expect.poll(() => held(page)).toContain('person.given=Sara');
  const saved = await save(page, 'undo-below');
  expect((await fieldsIn(saved)).map((field) => field.name)).toContain('person.given');
  await leave(page);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => held(page)).toEqual(before);
});

test('every setting of a field, and its place, is taken back by one Undo and brought again by one Redo', async ({ page, stayLocal: _ }) => {
  await prepare(page, 'en');
  await expect.poll(async () => (await held(page)).length).toBe(15);
  const wrong = await page.evaluate(async () => {
    interface Box {
      id: string;
      rect: { origin: { x: number; y: number } };
      field: { name: string; flag: number; maxLen?: number; options?: { label: string; isSelected: boolean }[] };
    }
    type Task<T> = { toPromise(): Promise<T> };
    type Doc = { pages: unknown[] };
    interface Registry {
      getPlugin(id: 'document-manager'): { provides(): { getActiveDocument(): Doc } };
      getPlugin(id: 'annotation'): { provides(): { updateAnnotation(page: number, id: string, change: object): void } };
      getPlugin(id: 'history'): { provides(): { undo(): void; redo(): void } };
      getEngine(): { getPageAnnoWidgets(doc: Doc, page: unknown): Task<Box[]> };
    }
    const registry = await (document.querySelector('embedpdf-container') as unknown as { registry: Promise<Registry> }).registry;
    const doc = registry.getPlugin('document-manager').provides().getActiveDocument();
    const marks = registry.getPlugin('annotation').provides();
    const history = registry.getPlugin('history').provides();
    const read = () => registry.getEngine().getPageAnnoWidgets(doc, doc.pages[0]).toPromise();
    // Once options were changed the view answers with their words; what they
    // stand for comes back as the file is written, which is looked at below.
    const boxes = async () => (await read()).map((box) => (box.field.options?.length ? { ...box, field: { ...box.field, value: undefined } } : box));
    // What was set is asked for until it is there: the view writes it a moment later.
    const until = async (is: (now: string) => boolean) => {
      for (let i = 0; i < 40; i++) {
        if (is(JSON.stringify(await boxes()))) return true;
        await new Promise((go) => setTimeout(go, 50));
      }
      return false;
    };
    const field = (change: (field: Box['field']) => object) => (box: Box) => ({ field: { ...box.field, ...change(box.field) } });
    const flag = (bit: number) => field((now) => ({ flag: now.flag | bit }));
    const move = (box: Box) => ({ rect: { ...box.rect, origin: { x: box.rect.origin.x + 10, y: box.rect.origin.y + 5 } } });
    const cases: [string, string, (box: Box) => object][] = [
      ['read only', 'City', flag(1)],
      ['required', 'City', flag(2)],
      ['several lines', 'City', flag(4096)],
      ['one box a letter', 'City', field((now) => ({ flag: now.flag | (1 << 24), maxLen: 10 }))],
      ['a limit of letters', 'City', field(() => ({ maxLen: 9 }))],
      ['the limit taken off', 'Total', field(() => ({ maxLen: undefined }))],
      ['its answer', 'City', field(() => ({ value: 'New' }))],
      ['fill', 'City', () => ({ color: '#ff0000' })],
      ['line', 'City', () => ({ strokeWidth: 4 })],
      ['letters', 'City', () => ({ fontSize: 20 })],
      ['colour of letters', 'City', () => ({ fontColor: '#00ff00' })],
      ['a new option', 'Size', field((now) => ({ options: [...(now.options ?? []), { label: 'Huge', isSelected: false }] }))],
      ['a tick read only', 'Agree', flag(1)],
      ['a question read only', 'Pay', flag(1)],
      ['a text moved', 'City', move],
      ['a tick moved', 'Agree', move],
      ['a chosen question’s button moved', 'Pay', move],
      ['a drop-down moved', 'Size', move],
      ['a field below another moved', 'person.first', move],
    ];
    const failed: string[] = [];
    for (const [what, name, change] of cases) {
      const now = await boxes();
      const before = JSON.stringify(now);
      const box = now.find((one) => one.field.name === name)!;
      marks.updateAnnotation(0, box.id, change(box));
      if (!(await until((then) => then !== before))) failed.push(`${what}: not done`);
      await new Promise((go) => setTimeout(go, 150));
      const after = JSON.stringify(await boxes());
      history.undo();
      if (!(await until((then) => then === before))) failed.push(`${what}: not taken back`);
      await new Promise((go) => setTimeout(go, 150));
      history.redo();
      if (!(await until((then) => then === after))) failed.push(`${what}: not brought again`);
      history.undo();
      if (!(await until((then) => then === before))) failed.push(`${what}: not taken back again`);
    }
    return failed;
  });
  expect(wrong).toEqual([]);
  const saved = await save(page, 'undo-settings');
  expect(await fieldsIn(saved)).toEqual(await fieldsIn(OWN));
});
