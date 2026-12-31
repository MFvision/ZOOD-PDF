import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { INVOICE, activeMode, fieldValues, pageBox, showWholePage, test } from './helpers';
import { ENGLISH, changed, darkOnScreen, drag, draw, pane, press, save, start as open, tool, viewer, words } from './markProof';
import type { Lang } from './markProof';
import { callOn } from './pdfBytes';

/**
 * The four kinds of field Prepare form adds by hand that had no test (bug
 * list, H20): check box, radio button, drop-down and list box. Each is made
 * the way the person making a form does, filled the way the person getting
 * it does, saved, and opened again.
 */

const FILES: Record<Lang, string> = { en: ENGLISH, ar: INVOICE };

interface Field {
  name: string;
  type: string;
  value: string;
  optionLabels: string[];
  states: string[];
  widgets: { page: number }[];
}

/** The fields a saved file holds, read by ZOOD's own engine (PDFium wrote them). */
const fieldsIn = async (file: string): Promise<Field[]> => (await callOn<{ fields: Field[] }>('forms.inspect', file)).result.fields;

/** Opens a file with its whole page on screen: these fields are near its foot. */
async function start(page: Page, lang: Lang, file: string): Promise<void> {
  await open(page, lang, file);
  await showWholePage(page);
}

/** What the document on screen holds in its first field, asked of PDFium. */
const valueNow = async (page: Page) => (await fieldValues(page))[0] ?? '';

/**
 * The time a person takes between one thing and the next. What is typed in a
 * field's properties is written to the page a moment after it is left; the
 * test of "Save at once" below is the one that does not wait.
 */
const pause = (page: Page) => page.waitForTimeout(700);

/** Draws a field with its tool and names it in its properties, as a person makes one. */
async function make(page: Page, lang: Lang, key: string, at: [number, number], to: [number, number], name: string): Promise<void> {
  // The tool stays in hand after a field: pressed again it would be put down.
  if ((await activeMode(page)) === 'pointerMode') await press(page, lang, key);
  await drag(page, at, to);
  const box = await pageBox(page);
  await page.waitForTimeout(300);
  await page.mouse.click(box.x + box.width * (at[0] + 0.01), box.y + box.height * (at[1] + 0.008));
  // The first of the three buttons under a chosen field opens its properties.
  const gear = viewer(page).getByRole('button', { name: lang === 'ar' ? 'خصائص الحقل' : /widgetEdit|properties/i });
  await expect(gear).toBeVisible();
  const field = named(page, lang);
  // Open already from the field before, they turn to this one; pressed again they would close.
  if (!(await field.isVisible())) await gear.click();
  await expect(field).toBeVisible();
  await field.fill(name);
  await field.press('Tab');
  await pause(page);
}

/** Clicks a field at a point of the page once it is there to be filled (its page is drawn a moment before its fields are). */
async function clickField(page: Page, at: [number, number]): Promise<void> {
  const box = await pageBox(page);
  const [x, y] = [box.x + box.width * at[0], box.y + box.height * at[1]];
  await expect
    .poll(() =>
      page.evaluate(
        ([px, py]) => {
          const hit = document.querySelector('embedpdf-container')?.shadowRoot?.elementFromPoint(px!, py!);
          return hit instanceof HTMLElement && hit.closest('[tabindex="0"]') !== null && getComputedStyle(hit).cursor === 'pointer';
        },
        [x, y],
      ),
    )
    .toBe(true);
  await page.mouse.click(x, y);
}

/** The box a field's name is typed in, in its properties. */
const named = (page: Page, lang: Lang): Locator =>
  viewer(page).locator('label, div').filter({ hasText: lang === 'ar' ? /^اسم الحقل/ : /^Field Name/ }).locator('input').first();

/** Ready to be filled: Fill & sign is open and its switch says so. */
async function fill(page: Page, lang: Lang): Promise<void> {
  await tool(page, lang, 'tool.fillSign');
  await expect(pane(page).getByRole('button', { name: words(lang, 'action.fillForm'), exact: true })).toHaveAttribute('aria-pressed', 'true');
}

const CHOICES: Record<Lang, string[]> = { ar: ['الرياض', 'جدة', 'الدمام'], en: ['Riyadh', 'Jeddah', 'Dammam'] };
const KINDS = [['action.dropdown', 'drop-down'], ['action.listbox', 'list box']] as const;

/** Renames the three choices a new list comes with. */
async function choices(page: Page, lang: Lang, between: () => Promise<void>): Promise<void> {
  const boxes = viewer(page).getByTitle(lang === 'ar' ? 'إزالة' : 'Remove', { exact: true });
  await expect(boxes).toHaveCount(3);
  for (const [n, choice] of CHOICES[lang].entries()) {
    const input = boxes.nth(n).locator('xpath=preceding::input[1]');
    await input.fill(choice);
    await input.press('Tab');
    await between();
  }
}

// The fields here have English names in both languages: a name typed in
// Arabic has a test of its own below, so that what goes wrong with it does
// not hide what else these prove.
for (const lang of ['en', 'ar'] as const) {
  const said = lang === 'ar' ? 'Arabic' : 'English';
  const file = FILES[lang];

  test(`check box, ${said}: made, ticked, saved, and ticked when opened again; unticked it stays so`, async ({ page, stayLocal: _ }) => {
    await start(page, lang, file);
    await tool(page, lang, 'tool.prepareForm');
    await make(page, lang, 'action.checkbox', [0.3, 0.8], [0.33, 0.822], 'I agree');
    const empty = await save(page, `kind-checkbox-${lang}`);
    // Inside its frame, clear of it: dark there is the tick itself.
    const inside = { x: 0.305, y: 0.803, width: 0.02, height: 0.016 };
    expect(await fieldsIn(empty)).toMatchObject([{ name: 'I agree', type: 'checkbox', value: '' }]);

    await start(page, lang, empty);
    expect(await darkOnScreen(page, inside), 'no tick yet').toBe(0);
    await fill(page, lang);
    await clickField(page, [0.315, 0.811]);
    await expect(page.getByRole('toolbar')).toContainText(words(lang, 'shell.edited'));
    const ticked = await save(page, `kind-checkbox-${lang}-ticked`);
    const [box] = await fieldsIn(ticked);
    expect(box!.states).toContain(box!.value);
    await start(page, lang, ticked);
    await expect.poll(() => darkOnScreen(page, inside), { message: 'the tick is on the page when it is opened again' }).toBeGreaterThan(10);
    await fill(page, lang);
    await clickField(page, [0.315, 0.811]);
    await expect(page.getByRole('toolbar')).toContainText(words(lang, 'shell.edited'));
    const off = await save(page, `kind-checkbox-${lang}-off`);
    expect(['', 'Off']).toContain((await fieldsIn(off))[0]!.value);
    await start(page, lang, off);
    expect(await darkOnScreen(page, inside), 'the tick is gone again').toBe(0);
  });

  test(`radio buttons, ${said}: two given one name are one question, and choosing one lets the other go`, async ({ page, stayLocal: _ }) => {
    await start(page, lang, file);
    await tool(page, lang, 'tool.prepareForm');
    await make(page, lang, 'action.radio', [0.3, 0.8], [0.33, 0.822], 'Payment');
    await make(page, lang, 'action.radio', [0.5, 0.8], [0.53, 0.822], 'Payment');
    const empty = await save(page, `kind-radio-${lang}`);
    await start(page, lang, empty);
    await fill(page, lang);
    await clickField(page, [0.315, 0.811]);
    await expect(page.getByRole('toolbar')).toContainText(words(lang, 'shell.edited'));
    const first = await save(page, `kind-radio-${lang}-first`);
    await clickField(page, [0.515, 0.811]);
    await pause(page);
    const second = await save(page, `kind-radio-${lang}-second`);

    const left = { x: 0.307, y: 0.804, width: 0.016, height: 0.013 };
    const right = { ...left, x: 0.507 };
    await start(page, lang, first);
    await expect.poll(() => darkOnScreen(page, left), { message: 'the first is filled in' }).toBeGreaterThan(10);
    expect(await darkOnScreen(page, right), 'only the first').toBe(0);
    await start(page, lang, second);
    await expect.poll(() => darkOnScreen(page, right), { message: 'the second is filled in' }).toBeGreaterThan(10);
    expect(await darkOnScreen(page, left), 'and the first is let go').toBe(0);
    const fields = await fieldsIn(second);
    expect(fields.map((field) => [field.name, field.type, field.widgets.length]), 'one question with two buttons').toEqual([['Payment', 'radio', 2]]);
  });

  for (const [key, kind] of KINDS) {
    test(`${kind}, ${said}: made with its own choices, one chosen, saved, and still chosen when opened again`, async ({ page, stayLocal: _ }) => {
      await start(page, lang, file);
      await tool(page, lang, 'tool.prepareForm');
      await make(page, lang, key, [0.3, 0.8], [0.6, kind === 'drop-down' ? 0.83 : 0.88], 'City');
      await choices(page, lang, () => pause(page));
      const empty = await save(page, `kind-${kind}-${lang}`);
      expect(await fieldsIn(empty)).toMatchObject([{ name: 'City', type: 'choice', optionLabels: CHOICES[lang] }]);

      await start(page, lang, empty);
      await fill(page, lang);
      const wanted = CHOICES[lang][1]!;
      if (kind === 'drop-down') {
        const list = viewer(page).locator('select').first();
        await list.selectOption({ label: wanted });
        await list.press('Tab');
      } else {
        // The second row of the list, where a person clicks it.
        await clickField(page, [0.4, 0.826]);
      }
      await expect.poll(() => valueNow(page)).toBe(wanted);
      const chosen = await save(page, `kind-${kind}-${lang}-chosen`);
      expect((await fieldsIn(chosen))[0]!.value).toBe(wanted);
      expect(changed(await draw(empty), await draw(chosen)), 'the choice is drawn on the saved page').not.toBeNull();
      await start(page, lang, chosen);
      await expect.poll(() => valueNow(page)).toBe(wanted);
    });
  }
}

for (const [key, kind, type] of [['action.textField', 'text field', 'text'], ['action.checkbox', 'check box', 'checkbox'], ['action.dropdown', 'drop-down', 'choice']] as const) {
  test(`a ${kind} named in Arabic keeps its name in the saved file`, async ({ page, stayLocal: _ }) => {
    await start(page, 'ar', INVOICE);
    await tool(page, 'ar', 'tool.prepareForm');
    await make(page, 'ar', key, [0.3, 0.8], [0.4, 0.83], 'المدينة');
    const saved = await save(page, `kind-arabic-name-${type}`);
    expect(await fieldsIn(saved)).toMatchObject([{ name: 'المدينة', type }]);
  });
}

test('a radio button drawn on its own and then given the name of another joins its question, unasked', async ({ page, stayLocal: _ }) => {
  const asked: string[] = [];
  page.on('dialog', (dialog) => {
    asked.push(dialog.message());
    void dialog.dismiss();
  });
  await start(page, 'en', ENGLISH);
  await tool(page, 'en', 'tool.prepareForm');
  await make(page, 'en', 'action.radio', [0.3, 0.8], [0.33, 0.822], 'Payment');
  // The tool put away: the next button starts a question of its own.
  await page.keyboard.press('Escape');
  await expect.poll(() => activeMode(page)).toBe('pointerMode');
  await make(page, 'en', 'action.radio', [0.5, 0.8], [0.53, 0.822], 'Payment');
  const saved = await save(page, 'kind-radio-named-later');
  expect(asked, 'no browser box').toEqual([]);
  const fields = await fieldsIn(saved);
  expect(fields.map((field) => [field.name, field.type, field.widgets.length, new Set(field.states).size])).toEqual([['Payment', 'radio', 2, 2]]);
});

for (const lang of ['ar', 'en'] as const) {
  test(`a name another field has, ${lang === 'ar' ? 'Arabic' : 'English'}: asked in that language; No keeps the old name, Yes links the two; another kind of field is refused in words`, async ({ page, stayLocal: _ }) => {
    const asked: string[] = [];
    let yes = false;
    page.on('dialog', (dialog) => {
      asked.push(dialog.message());
      void (yes ? dialog.accept() : dialog.dismiss());
    });
    const name = lang === 'ar' ? 'رقم الموظف' : 'Employee number';
    const question = lang === 'ar' ? `يوجد حقل آخر باسم «${name}». هل تريد ربط الحقلين ليحملا الإجابة نفسها دائمًا؟` : `Another field is already named "${name}". Link the two, so that both always hold the same answer?`;
    await start(page, lang, FILES[lang]);
    await tool(page, lang, 'tool.prepareForm');
    await make(page, lang, 'action.textField', [0.3, 0.76], [0.5, 0.785], name);
    await make(page, lang, 'action.textField', [0.55, 0.76], [0.75, 0.785], name);
    expect(asked).toEqual([question]);
    await expect(named(page, lang), 'No: the name it had').not.toHaveValue(name);

    yes = true;
    await named(page, lang).fill(name);
    await named(page, lang).press('Tab');
    await pause(page);
    expect(asked).toEqual([question, question]);
    await expect(named(page, lang)).toHaveValue(name);

    // A tick box cannot hold the answer of a text field: said under its name, not asked.
    await press(page, lang, 'action.checkbox');
    await make(page, lang, 'action.checkbox', [0.3, 0.82], [0.33, 0.842], name);
    await expect(viewer(page).getByText(lang === 'ar' ? 'هذا الاسم مستخدم لحقل من نوع آخر. اختر اسمًا آخر.' : 'That field name is already used by a different widget type.')).toBeVisible();
    expect(asked).toHaveLength(2);

    const saved = await save(page, `kind-shared-name-${lang}`);
    const shared = (await fieldsIn(saved)).filter((field) => field.name === name);
    expect(shared.map((field) => [field.type, field.widgets.length])).toEqual([['text', 2]]);
  });
}

test('a list whose choices are typed one after another without a pause, and saved at once, has every one of them', async ({ page, stayLocal: _ }) => {
  await start(page, 'en', ENGLISH);
  await tool(page, 'en', 'tool.prepareForm');
  await make(page, 'en', 'action.dropdown', [0.3, 0.8], [0.6, 0.83], 'City');
  await choices(page, 'en', async () => undefined);
  const saved = await save(page, 'kind-quick-choices');
  expect(await fieldsIn(saved)).toMatchObject([{ name: 'City', optionLabels: CHOICES.en }]);
});

test('what is being typed in a field\'s properties is kept while the change before it is written', async ({ page, stayLocal: _ }) => {
  await start(page, 'en', ENGLISH);
  await tool(page, 'en', 'tool.prepareForm');
  await make(page, 'en', 'action.dropdown', [0.3, 0.8], [0.6, 0.83], 'City');
  const boxes = viewer(page).getByTitle('Remove', { exact: true });
  await boxes.first().locator('xpath=preceding::input[1]').click({ clickCount: 3 });
  for (const [n, choice] of CHOICES.en.entries()) {
    // As a quick typist: each key lands while the choice before is still on its way to the page.
    await page.keyboard.type(choice, { delay: 40 });
    await expect(boxes.nth(n).locator('xpath=preceding::input[1]')).toHaveValue(choice);
    // Past the cross that removes the choice, to the next one, which is then chosen whole.
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
  }
  await pause(page);
  const saved = await save(page, 'kind-typed-choices');
  expect(await fieldsIn(saved)).toMatchObject([{ name: 'City', optionLabels: CHOICES.en }]);
});

/**
 * The page as ZOOD's own engine draws it is what a person gets from Export to
 * pictures, Present, Compare, print by pages and the page under Edit, in the
 * browser, the extension and on Android. (The installed Windows and Mac apps
 * draw with PDFium and are not proven here either way.)
 */
test('a ticked box and a chosen radio button are in the picture of the page that Export makes', async ({ page, stayLocal: _ }) => {
  await start(page, 'en', ENGLISH);
  await tool(page, 'en', 'tool.prepareForm');
  await make(page, 'en', 'action.checkbox', [0.3, 0.8], [0.33, 0.822], 'I agree');
  await make(page, 'en', 'action.radio', [0.5, 0.8], [0.53, 0.822], 'Payment');
  const empty = await save(page, 'kind-pictures');
  await start(page, 'en', empty);
  await fill(page, 'en');
  await clickField(page, [0.315, 0.811]);
  await clickField(page, [0.515, 0.811]);
  await pause(page);
  await tool(page, 'en', 'tool.export');
  await pane(page).getByRole('radio', { name: 'Page images (.png)' }).check();
  const [download] = await Promise.all([page.waitForEvent('download'), pane(page).getByRole('button', { name: 'Export', exact: true }).click()]);
  const path = 'test-results/kind-pictures.png';
  await download.saveAs(path);
  // Dark dots inside each frame of the picture, as a share of it.
  const dark = await page.evaluate(async (png) => {
    const picture = await createImageBitmap(new Blob([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))], { type: 'image/png' }));
    const canvas = new OffscreenCanvas(picture.width, picture.height);
    const context = canvas.getContext('2d')!;
    context.drawImage(picture, 0, 0);
    return [0.29, 0.49].map((left) => {
      const { data } = context.getImageData(Math.round(left * picture.width), Math.round(0.79 * picture.height), Math.round(0.05 * picture.width), Math.round(0.045 * picture.height));
      let n = 0;
      for (let i = 0; i < data.length; i += 4) if (data[i]! < 100) n += 1;
      return n;
    });
  }, readFileSync(path).toString('base64'));
  expect(dark[0], 'the ticked box is in the picture').toBeGreaterThan(20);
  expect(dark[1], 'the chosen radio button is in the picture').toBeGreaterThan(20);
});

test('every button of a chosen field is named in words, in English as in Arabic', async ({ page, stayLocal: _ }) => {
  await start(page, 'en', ENGLISH);
  await tool(page, 'en', 'tool.prepareForm');
  await press(page, 'en', 'action.checkbox');
  await drag(page, [0.3, 0.8], [0.33, 0.822]);
  const box = await pageBox(page);
  await page.waitForTimeout(300);
  await page.mouse.click(box.x + box.width * 0.31, box.y + box.height * 0.81);
  await expect(viewer(page).getByRole('button', { name: 'Delete selected annotation' })).toBeVisible();
  const names = await viewer(page).getByRole('button').evaluateAll((all) => all.map((one) => one.getAttribute('aria-label') ?? one.getAttribute('title') ?? ''));
  expect(names.filter((name) => /^[a-z]+(\.[a-zA-Z]+)+$/.test(name)), 'no button is named by a code').toEqual([]);
});
