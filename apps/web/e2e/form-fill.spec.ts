import { INSTALLED, pressKeys } from './installed';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { chooseTool, openPdf, pageBox, test } from './helpers';
import { callOn, readable } from './pdfBytes';
import { readFileSync } from 'node:fs';

/**
 * Filling a form's drop-downs and lists, as HR forms hold them
 * (tests/fixtures/forms/make_choices.py; no real data). The owner, 2026-12-21:
 * tick boxes worked, but a drop-down, "when you select it, it does not work",
 * and choosing or ticking should fill the fields that follow from it.
 */
const fixture = (name: string): string =>
  fileURLToPath(new URL(`../../../tests/fixtures/forms/${name}`, import.meta.url));

const panel = (page: Page) => page.locator('.pane-end');
const form = (page: Page) => page.locator('embedpdf-container');
const select = (page: Page, name: string) => form(page).locator(`select[name="${name}"]`);
const undo = (page: Page) => form(page).getByRole('button', { name: 'Undo' });

/** The form's values as EmbedPDF holds them, by field name; empty ones left out. */
const values = (page: Page): Promise<Record<string, string>> =>
  page.evaluate(async () => {
    interface Registry {
      getPlugin(id: string): { provides(): never };
    }
    const registry = await (document.querySelector('embedpdf-container') as unknown as { registry: Promise<Registry> }).registry;
    const manager = registry.getPlugin('document-manager').provides() as { getActiveDocumentId(): string };
    const forms = registry.getPlugin('form').provides() as {
      forDocument(id: string): { getFormValues(): Record<string, string> };
    };
    const all = forms.forDocument(manager.getActiveDocumentId()).getFormValues();
    return Object.fromEntries(Object.entries(all).filter(([, value]) => value !== '' && value !== 'Off'));
  });

/** What a drop-down shows the person: the words of its chosen option, when its own text is what is seen. */
const shown = (control: Locator) =>
  control.evaluate((node) => {
    const element = node as HTMLSelectElement;
    const style = getComputedStyle(element);
    return { seen: style.opacity === '1', words: element.selectedOptions[0]?.text ?? '', direction: style.direction };
  });

/**
 * Whether PDFium's picture of the field is put away under its control: null
 * before the picture is there at all.
 */
const pictureHidden = (control: Locator) =>
  control.evaluate((node) => {
    const picture = node.parentElement?.querySelector('img');
    return picture ? getComputedStyle(picture).visibility === 'hidden' : null;
  });

/**
 * The field that holds the cursor: a box or a drop-down by its name. A list,
 * a tick box and a radio button are given no name by EmbedPDF, so each is
 * told by its place among those of the page.
 */
const cursorIn = (page: Page): Promise<string | null> =>
  page.evaluate(() => {
    const root = document.querySelector('embedpdf-container')?.shadowRoot;
    const active = root?.activeElement;
    if (!root || !active) return null;
    const name = active.getAttribute('name') ?? active.getAttribute('aria-label');
    return name ?? `unnamed ${[...root.querySelectorAll('div[tabindex="0"]')].indexOf(active)}`;
  });

async function save(page: Page): Promise<{ path: string; bytes: Buffer }> {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('toolbar').getByRole('button', { name: 'Save' }).click(),
  ]);
  // A folder of the test's own: three specs saved under one name, and side by side one read another's file (2026-12-31).
  const path = test.info().outputPath(download.suggestedFilename());
  await download.saveAs(path);
  return { path, bytes: readFileSync(path) };
}

interface Inspected {
  fields: { name: string; value: string }[];
  notRun: unknown[];
}
/** The saved file's values, read by the core as any reader would read them. */
async function savedValues(path: string): Promise<Record<string, string>> {
  const { result } = await callOn<Inspected>('forms.inspect', path, { password: null });
  return Object.fromEntries(result.fields.filter((f) => f.value !== '' && f.value !== 'Off').map((f) => [f.name, f.value]));
}

/** Clicks a point of the page given in PDF points from its top-left corner (A4: 595 wide). */
async function clickAt(page: Page, x: number, fromTop: number): Promise<void> {
  const box = await pageBox(page);
  const scale = box.width / 595;
  await page.mouse.click(box.x + x * scale, box.y + fromTop * scale);
}

/**
 * Picks from an open list with the arrows. On a Mac the open list is the
 * system's own menu, outside the page: the keys a test sends go to the page
 * and never reach it, so there the option is chosen directly.
 */
async function pickWithKeys(page: Page, list: Locator, down: number, words: string): Promise<void> {
  if (process.platform === 'darwin') {
    await list.selectOption(words);
    return;
  }
  if (INSTALLED) {
    // By its first letter: Windows' list opens on its first row, the browser's on none.
    await page.waitForTimeout(500);
    await pressKeys(`${words[0]}{ENTER}`);
    return;
  }
  for (let step = 0; step < down; step += 1) await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
}

test.describe('drop-downs and lists', () => {
  test('a choice shows the words chosen, is kept by Save for every reader, and Undo takes it back', async ({
    page,
    stayLocal: _,
  }) => {
    await page.goto('/');
    await openPdf(page, fixture('choices-plain.pdf'));
    await chooseTool(page, 'Fill & sign');

    // With the keyboard, as a person opens a list and picks from it.
    await select(page, 'city').click();
    await pickWithKeys(page, select(page, 'city'), 2, 'Jeddah');
    await expect.poll(() => values(page)).toMatchObject({ city: 'Jeddah' });
    // Words that are their own value: PDFium's picture of the field says them.
    expect(await shown(select(page, 'city'))).toMatchObject({ seen: false, words: 'Jeddah' });
    await expect.poll(() => pictureHidden(select(page, 'city'))).toBe(false);

    // "Finance" is stored as FIN: the field showed FIN. Now it shows the words chosen.
    await select(page, 'dept').selectOption('Finance');
    await expect.poll(() => values(page)).toMatchObject({ dept: 'FIN' });
    await expect.poll(() => shown(select(page, 'dept'))).toMatchObject({ seen: true, words: 'Finance', direction: 'ltr' });
    // …and only them: the picture, which says FIN, showed through under the
    // words, the two read as one smudge ("FINance").
    await expect.poll(() => pictureHidden(select(page, 'dept'))).toBe(true);

    // Arabic options showed nothing at all once chosen.
    await select(page, 'nationality').selectOption('مصري');
    await expect.poll(() => shown(select(page, 'nationality'))).toMatchObject({ seen: true, words: 'مصري', direction: 'rtl' });
    await select(page, 'region').selectOption('الغربية');
    await expect.poll(() => shown(select(page, 'region'))).toMatchObject({ seen: true, words: 'الغربية', direction: 'rtl' });
    await expect.poll(() => pictureHidden(select(page, 'region'))).toBe(true);

    // Under a parent field, with the options on the parent, and in a font the file does not hold.
    await select(page, 'emp.grade').selectOption('G2');
    await select(page, 'emp2.band').selectOption('B3');
    await select(page, 'nofont').selectOption('Night');
    await expect.poll(() => values(page)).toMatchObject({ 'emp.grade': 'G2', 'emp2.band': 'B3', nofont: 'Night', region: 'W' });

    // Lists: one choice, and several. Each is drawn once (its options showed doubled).
    const level = form(page).getByText('Senior', { exact: true });
    await level.click();
    await expect.poll(() => values(page)).toMatchObject({ level: 'Senior' });
    await form(page).getByText('Excel', { exact: true }).click();
    await expect.poll(() => values(page)).toMatchObject({ skills: 'Excel' });
    await form(page).getByText('Arabic', { exact: true }).click();
    await page.mouse.click(5, 500);
    await expect(level.locator('xpath=../..').locator('img')).toHaveCount(0);
    await expect(form(page).getByText('Senior', { exact: true })).toHaveCount(1);

    // A read-only drop-down cannot be opened; a required field is marked so.
    await expect(select(page, 'locked')).toBeDisabled();
    await expect(form(page).locator('input[name="needed"]')).toHaveAttribute('required', '');
    // …and the browser puts no words of its own, in its own language, over it.
    await expect(form(page).locator('input[name="needed"]')).toHaveAttribute('title', '');

    const saved = await save(page);
    expect(await savedValues(saved.path)).toMatchObject({
      city: 'Jeddah',
      dept: 'FIN',
      nationality: 'مصري',
      region: 'W',
      'emp.grade': 'G2',
      'emp2.band': 'B3',
      nofont: 'Night',
      level: 'Senior',
      skills: 'Excel, Arabic',
    });
    // What other readers draw: the option's words, not the value stored for
    // them; the Arabic ones joined, in a face the file carries.
    const text = readable(saved.bytes);
    expect(text).toContain('(Finance) Tj');
    expect(text).toContain('(Jeddah) Tj');
    expect(text).toContain('WarraqArabic');
    // Which options are chosen, by number, for readers that go by that.
    expect(text).toMatch(/\/I\s*\[\s*0\s+2\s*\]/);

    // Opened again, every choice is there and shows its words.
    await page.goto('/');
    await openPdf(page, saved.path);
    await chooseTool(page, 'Fill & sign');
    await expect.poll(() => values(page)).toMatchObject({ city: 'Jeddah', dept: 'FIN', region: 'W', level: 'Senior' });
    expect(await shown(select(page, 'dept'))).toMatchObject({ seen: true, words: 'Finance' });
    expect(await shown(select(page, 'region'))).toMatchObject({ seen: true, words: 'الغربية' });
    expect(await shown(select(page, 'nationality'))).toMatchObject({ seen: true, words: 'مصري' });

    // A choice made now is taken back by Undo.
    await select(page, 'dept').selectOption('Human Resources');
    await expect.poll(() => values(page)).toMatchObject({ dept: 'HR' });
    await page.mouse.click(5, 500);
    await undo(page).click();
    await expect.poll(() => values(page)).toMatchObject({ dept: 'FIN' });
  });

  test('on a computer set to dark, a drop-down opens black on white, as the paper is', async ({ page, stayLocal: _ }) => {
    // The owner's evaluation form, 2026-12-21: on Windows in dark mode the
    // list opened black, its numbers dark blue on it and unreadable.
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto('/');
    await openPdf(page, fixture('choices-plain.pdf'));
    await chooseTool(page, 'Fill & sign');
    for (const name of ['dept', 'nationality']) {
      const colours = await select(page, name).evaluate((node) => {
        const style = getComputedStyle(node);
        const sum = (colour: string) => (colour.match(/\d+/g) ?? []).slice(0, 3).reduce((a, b) => a + Number(b), 0);
        return { scheme: style.colorScheme, darkText: sum(style.color) < 300 };
      });
      expect(colours, name).toEqual({ scheme: 'light', darkText: true });
    }
  });

  // A list (not a drop-down) of Arabic options was right on screen and rows
  // of nothing in every other reader after Save: PDFium draws each row in
  // Helvetica, and only drop-downs were redrawn.
  test('a list of Arabic options keeps its rows, and the one chosen, in the saved file', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openPdf(page, fixture('choices-list-ar.pdf'));
    await chooseTool(page, 'Fill & sign');
    await form(page).getByText('جدة', { exact: true }).click();
    await expect.poll(() => values(page)).toMatchObject({ branch_ar: 'J' });
    await form(page).getByText('الفرنسية', { exact: true }).click();
    await expect.poll(() => values(page)).toMatchObject({ langs_ar: 'الفرنسية' });
    await page.mouse.click(5, 500);

    const saved = await save(page);
    expect(await savedValues(saved.path)).toMatchObject({ branch_ar: 'J', langs_ar: 'الفرنسية' });
    // Both lists drawn by Warraq, in a face the file carries, each with its chosen row tinted.
    const text = readable(saved.bytes);
    expect(text).toContain('WarraqArabic');
    expect(text.split('/WarraqText').length - 1).toBeGreaterThanOrEqual(2);
    expect(text.split('.6 .757 .855 rg').length - 1 + (text.split('0.6 0.757 0.855 rg').length - 1)).toBeGreaterThanOrEqual(2);
  });

  // A click on a row of a several-choice list said "the rows as last drawn,
  // and this one": a second row clicked before the first was drawn left the
  // first out, and only the second was in the file.
  test('two rows of a several-choice list clicked at once are both chosen, and a third click takes one back', async ({
    page,
    stayLocal: _,
  }) => {
    await page.goto('/');
    await openPdf(page, fixture('choices-list-ar.pdf'));
    await chooseTool(page, 'Fill & sign');
    const row = (words: string) => form(page).getByText(words, { exact: true });
    const chosen = () =>
      form(page).evaluate((host) =>
        [...(host.shadowRoot?.querySelectorAll('div') ?? [])]
          .filter((div) => div.childElementCount === 0 && getComputedStyle(div).backgroundColor === 'rgb(0, 51, 113)')
          .map((div) => div.textContent ?? ''),
      );
    // The first click opens the list for filling; its rows are then the ones clicked.
    await row('الفرنسية').click();
    await expect.poll(chosen).toEqual(['الفرنسية']);
    await row('الفرنسية').click();
    await expect.poll(chosen).toEqual([]);

    // Both within one frame: nothing can be drawn in between.
    const together = async (...rows: string[]) => {
      const found = await Promise.all(rows.map((words) => row(words).elementHandle()));
      await page.evaluate((all) => all.forEach((one) => (one as HTMLElement).click()), found);
    };
    await together('العربية', 'الإنجليزية');
    await expect.poll(chosen).toEqual(['العربية', 'الإنجليزية']);
    // One more, and the first taken back, in the same breath.
    await together('الفرنسية', 'العربية');
    await expect.poll(chosen).toEqual(['الإنجليزية', 'الفرنسية']);
    // Later clicks go by what is on screen, not by what was asked for then.
    await page.waitForTimeout(400);
    await page.mouse.click(5, 500);
    await undo(page).click();
    await expect.poll(chosen).toEqual(['العربية', 'الإنجليزية', 'الفرنسية']);
    await undo(page).click();
    await expect.poll(chosen).toEqual(['العربية', 'الإنجليزية']);
    await row('العربية').click();
    await expect.poll(chosen).toEqual(['الإنجليزية']);
    await row('الفرنسية').click();
    await expect.poll(chosen).toEqual(['الإنجليزية', 'الفرنسية']);

    await page.mouse.click(5, 500);
    const saved = await save(page);
    expect(await savedValues(saved.path)).toMatchObject({ langs_ar: 'الإنجليزية, الفرنسية' });
  });

  // A drop-down the form lets the person type into (/Ff Edit) could only be
  // chosen from: EmbedPDF shows every drop-down as a list, and its engine
  // sets one by the number of an option. It is now a box to type in with its
  // list at the end, and words of the person's own are the field's value, as
  // other readers keep them.
  test("a drop-down that can be typed into takes the person's own words, or one of its options", async ({
    page,
    stayLocal: _,
  }) => {
    await page.goto('/');
    await openPdf(page, fixture('choices-typed.pdf'));
    await chooseTool(page, 'Fill & sign');
    const box = (name: string) => form(page).locator(`input[name="${name}"]`);
    const list = (name: string) => form(page).locator(`select[aria-label="${name}"]`);
    const retype = async (name: string, words: string) => {
      await box(name).click();
      await page.keyboard.press('ControlOrMeta+a');
      if (words) await page.keyboard.type(words);
      else await page.keyboard.press('Delete');
    };

    // A press on the arrow opens the list and leaves it open: the keys go to it.
    // (The box took the keyboard from it, and the list shut as it opened.)
    await list('job').click();
    await expect(list('job')).toBeFocused();
    await pickWithKeys(page, list('job'), 1, 'Engineer');
    await expect.poll(() => values(page)).toMatchObject({ job: 'Engineer' });
    await expect(box('job')).toHaveValue('Engineer');

    // Typed over the option, a space and all; Tab goes on to the next field, not to the list's arrow.
    await retype('job', 'Team lead');
    await expect.poll(() => values(page)).toMatchObject({ job: 'Team lead' });
    await page.keyboard.press('Tab');
    await expect(box('city_ar')).toBeFocused();

    // Chosen from its list: the box says the option.
    await list('job').selectOption('Manager');
    await expect.poll(() => values(page)).toMatchObject({ job: 'Manager' });
    await expect(box('job')).toHaveValue('Manager');

    // Undo goes back to the words typed, which are no option of the list.
    await page.mouse.click(5, 500);
    await undo(page).click();
    await expect.poll(() => values(page)).toMatchObject({ job: 'Team lead' });
    await expect(box('job')).toHaveValue('Team lead');
    // …in the file too, not only on the screen: an option was chosen in between.
    expect(await savedValues((await save(page)).path)).toMatchObject({ job: 'Team lead' });
    // The box is all there is to see: PDFium's picture of the field is put away under it.
    expect(await pictureHidden(box('job'))).toBe(true);

    // An option's own words, typed, are that option.
    await retype('job', 'Analyst');
    await expect.poll(() => values(page)).toMatchObject({ job: 'Analyst' });
    await expect(list('job')).toHaveValue('Analyst');
    // Emptied, the field holds nothing.
    await retype('job', '');
    await expect.poll(() => values(page)).not.toHaveProperty('job');
    await retype('job', 'Consultant');
    await expect.poll(() => values(page)).toMatchObject({ job: 'Consultant' });

    // Arabic options stored under Latin values: one chosen, then a city of the person's own.
    await list('city_ar').selectOption('جدة');
    await expect.poll(() => values(page)).toMatchObject({ city_ar: 'JED' });
    await expect(box('city_ar')).toHaveValue('جدة');
    await expect(box('city_ar')).toHaveCSS('direction', 'rtl');
    await retype('city_ar', 'الخبر');
    await expect.poll(() => values(page)).toMatchObject({ city_ar: 'الخبر' });

    // A drop-down that can only be chosen from is still a list alone.
    await expect(select(page, 'grade')).toHaveCount(1);
    await expect(box('grade')).toHaveCount(0);
    await page.mouse.click(5, 500);

    const saved = await save(page);
    expect(await savedValues(saved.path)).toMatchObject({ job: 'Consultant', city_ar: 'الخبر' });
    // What other readers draw: the words typed, the Arabic ones in a face the file carries.
    const text = readable(saved.bytes);
    expect(text).toContain('(Consultant) Tj');
    expect(text).toContain('WarraqArabic');

    // Opened again, the words are in their boxes.
    await page.goto('/');
    await openPdf(page, saved.path);
    await chooseTool(page, 'Fill & sign');
    await expect(box('job')).toHaveValue('Consultant');
    await expect(box('city_ar')).toHaveValue('الخبر');
  });

  // In a form with scripts every value written to a drop-down was checked as
  // a choice made. Typed into, that was at every key, and a key that fell
  // while the runtime was writing what followed from the key before was not
  // checked at all: "45" stayed in a field that allows 1 to 30. What is
  // typed is checked once, when its box is left, as a text field's is.
  test('a number typed into a drop-down is checked when its box is left, not at every key', async ({
    page,
    stayLocal: _,
  }) => {
    await page.goto('/');
    await openPdf(page, fixture('choices-typed-calc.pdf'));
    await chooseTool(page, 'Fill & sign');
    const days = form(page).locator('input[name="days"]');
    const refused = page.getByRole('status').filter({ hasText: "outside the field's allowed range" });

    // Being typed: nothing is refused, and what follows from it is calculated as it goes.
    await days.click();
    await page.keyboard.type('45');
    await expect.poll(() => values(page)).toMatchObject({ days: '45', days_twice: '90' });
    await page.waitForTimeout(600);
    // Looked at once: a notice that had come would still be up, and waited for it would go.
    expect(await refused.count()).toBe(0);
    expect(await values(page)).toMatchObject({ days: '45' });

    // Left: 45 is more than the form allows. The field and its box go back to what they held.
    await page.keyboard.press('Tab');
    await expect(refused).toBeVisible();
    await expect.poll(() => values(page)).not.toHaveProperty('days');
    await expect(days).toHaveValue('');

    // 25 is allowed, and stays.
    await days.click();
    await page.keyboard.type('25');
    await page.keyboard.press('Tab');
    await expect.poll(() => values(page)).toMatchObject({ days: '25', days_twice: '50' });
    await page.waitForTimeout(800);
    expect(await values(page)).toMatchObject({ days: '25', days_twice: '50' });
    await expect(days).toHaveValue('25');

    // Chosen from the list, it is checked and calculated with at once, as before.
    await form(page).locator('select[aria-label="days"]').selectOption('10');
    await expect.poll(() => values(page)).toMatchObject({ days: '10', days_twice: '20' });
    await expect(days).toHaveValue('10');

    // Words that are an option's own choose it, and the number the form
    // stores for it (250, between the 50 and the 300 it allows) is what is
    // checked when the box is left: the word itself was checked there, and
    // "Premium" was refused as a number outside the range.
    await expect(refused).toHaveCount(0);
    const rate = form(page).locator('input[name="rate"]');
    await rate.click();
    await page.keyboard.type('Premium');
    await page.keyboard.press('Tab');
    await expect.poll(() => values(page)).toMatchObject({ rate: '250', rate_twice: '500' });
    await page.waitForTimeout(1500);
    expect(await refused.count()).toBe(0);
    expect(await values(page)).toMatchObject({ rate: '250', rate_twice: '500' });
    await expect(rate).toHaveValue('Premium');
  });

  // A required field was marked and nothing more: the form was saved, and
  // sent, with it empty. The save still happens; the word after it says so.
  test('Save says which required field is still empty, and saves all the same', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openPdf(page, fixture('choices-plain.pdf'));
    await chooseTool(page, 'Fill & sign');
    const toast = page.locator('.toast');
    // Nothing filled yet: reading a form is not filling it, and nothing is said.
    await save(page);
    await expect(toast).toHaveText(/Downloaded/);
    await select(page, 'city').selectOption('Jeddah');
    await expect.poll(() => values(page)).toMatchObject({ city: 'Jeddah' });
    const first = await save(page);
    await expect(toast).toHaveText('Saved. One required field is still empty: «needed».');
    expect(await savedValues(first.path)).toMatchObject({ city: 'Jeddah' });
    // Filled: the plain word again.
    await form(page).locator('input[name="needed"]').click();
    await page.keyboard.type('Here');
    await page.mouse.click(5, 500);
    await expect.poll(() => values(page)).toMatchObject({ needed: 'Here' });
    await save(page);
    await expect(toast).toHaveText(/Downloaded/);
  });

  test('text fields keep to their length, and a date field refuses what is not a date', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openPdf(page, fixture('choices-plain.pdf'));
    await chooseTool(page, 'Fill & sign');
    const code = form(page).locator('input[name="code"]');
    await code.click();
    await page.keyboard.type('ABCDEFG');
    // Tab goes on to the next field of the form.
    await page.keyboard.press('Tab');
    await expect(form(page).locator('input[name="iban"]')).toBeFocused();
    await page.keyboard.type('123456789');
    await page.keyboard.press('Tab');
    await expect(form(page).locator('input[name="joined"]')).toBeFocused();
    await page.keyboard.type('31/02/2026');
    await page.keyboard.press('Tab');
    await expect(page.getByRole('status').filter({ hasText: 'not a date' })).toBeVisible();
    await expect.poll(() => values(page)).toEqual({ code: 'ABCD', iban: '123456', fixed: 'Head office', locked: 'Jeddah' });
    await expect(form(page).locator('input[name="fixed"]')).toBeDisabled();
  });

  // A field takes the cursor a moment after it becomes the chosen one, once
  // the screen has drawn: EmbedPDF's own doing. It took it even when the
  // person had gone on by then, and the cursor came back: of two Tabs pressed
  // quickly the second did nothing, and the test above, which types and
  // presses Tab at once, failed one run in three on a busy computer
  // (2026-12-21). The screen's frames are held back here, so every Tab comes
  // before that moment.
  test('Tab pressed again before the screen has drawn goes on to the next field, for every kind of field', async ({
    page,
    stayLocal: _,
  }) => {
    await page.clock.install();
    await page.goto('/');
    await openPdf(page, fixture('choices-plain.pdf'));
    await chooseTool(page, 'Fill & sign');
    // The lists, the tick box and the two radio buttons, in the page's order.
    const [level, skills, agree, morning, evening] = [0, 1, 2, 3, 4].map((n) => `unnamed ${n}`);

    const tabThrough = async (from: Locator, stops: (string | undefined)[]): Promise<void> => {
      await from.click();
      await expect(from).toBeFocused();
      // What the click began is drawn; from here on no frame is.
      await page.waitForTimeout(300);
      await page.clock.pauseAt(Date.now() + 2000);
      for (const stop of stops) {
        await page.keyboard.press('Tab');
        expect(await cursorIn(page)).toBe(stop);
      }
      // And when the screen draws again, no field passed on the way takes the cursor back.
      await page.clock.resume();
      await page.waitForTimeout(500);
      expect(await cursorIn(page)).toBe(stops.at(-1));
    };

    // Boxes, a tick box, radio buttons, a drop-down ("fixed" and "locked" cannot be changed, and are passed over).
    await tabThrough(form(page).locator('input[name="code"]'), ['iban', 'joined', 'needed', agree, morning, evening, 'nationality']);
    // A drop-down that can be typed into, lists, drop-downs.
    await tabThrough(form(page).locator('input[name="title"]'), [level, skills, 'region', 'emp.grade', 'emp2.band']);
  });

  // EmbedPDF writes a field at every key, one write after another: typed
  // quickly, the letters are still reaching the page when the box is left.
  // The first to arrive after that was taken for the whole of what was
  // typed and checked; the date was refused, but the page held "3" by then,
  // which looked like something the person had typed since, so nothing was
  // taken back, and the rest arrived and stayed: a wrong date under its own
  // notice (4 runs of 4 on a busy computer, 2026-12-21).
  test('a wrong date typed quickly is taken back, however late its letters reach the page', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openPdf(page, fixture('choices-plain.pdf'));
    await chooseTool(page, 'Fill & sign');
    const joined = form(page).locator('input[name="joined"]');
    await joined.click();
    // Long, so that its letters are still on their way when the box is left.
    await page.keyboard.type('31/02/2026 is not a day of any month');
    await page.keyboard.press('Tab');
    await expect(page.getByRole('status').filter({ hasText: 'not a date' })).toBeVisible();
    const empty = { fixed: 'Head office', locked: 'Jeddah' };
    await expect.poll(() => values(page), { timeout: 60_000 }).toEqual(empty);
    await expect(joined).toHaveValue('');
    // And no letter written late brings it back.
    await page.waitForTimeout(3000);
    expect(await values(page)).toEqual(empty);
    await expect(joined).toHaveValue('');
  });

  // EmbedPDF wrote a field's value at every key, each write begun before the
  // one before it had ended: on a slow computer an early write ended last and
  // "123456" stayed "12". Slowed eight times here, it lost letters in two
  // runs of three before each write was made to wait for the last.
  test('letters typed quickly on a slow computer are all kept', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openPdf(page, fixture('choices-plain.pdf'));
    await chooseTool(page, 'Fill & sign');
    const slow = await page.context().newCDPSession(page);
    await slow.send('Emulation.setCPUThrottlingRate', { rate: 8 });
    await form(page).locator('input[name="code"]').click();
    await page.keyboard.type('ABCD');
    await form(page).locator('input[name="iban"]').click();
    await page.keyboard.type('123456');
    await form(page).locator('input[name="needed"]').click();
    await page.keyboard.type('Quick brown fox');
    await page.mouse.click(5, 500);
    const typed = { code: 'ABCD', iban: '123456', needed: 'Quick brown fox' };
    await expect.poll(() => values(page), { timeout: 60_000 }).toMatchObject(typed);
    // And nothing written late takes a letter back.
    await page.waitForTimeout(3000);
    expect(await values(page)).toMatchObject(typed);
  });
});

test.describe('choices and ticks that fill other fields in', () => {
  test('a choice or a tick is calculated with at once, by the value the form stores for it; Undo takes back both', async ({
    page,
    stayLocal: _,
  }) => {
    await page.goto('/');
    await openPdf(page, fixture('choices-calc.pdf'));
    await chooseTool(page, 'Fill & sign');
    // Every script of it is run, the drop-down's own keystroke script too.
    await expect(panel(page).locator('details.form-scripts')).toHaveCount(0);

    // "Premium" stores 250: the product is worked out with the 250.
    await select(page, 'qty').selectOption('3');
    await select(page, 'price').selectOption('Premium');
    await expect.poll(() => values(page)).toMatchObject({ qty: '3', price: '250', total: '750' });
    // The form's own function, from the value stored for "Gold".
    await select(page, 'plan').selectOption('Gold');
    await expect.poll(() => values(page)).toMatchObject({ plan: 'G', plan_name: 'Gold cover' });
    // Checked and calculated with as it is chosen, with the list still in focus.
    await select(page, 'days').selectOption('15');
    await expect.poll(() => values(page)).toMatchObject({ days: '15', days_twice: '30' });
    // The drop-down's own keystroke script writes the option's value into another field.
    await select(page, 'branch').selectOption('Jeddah');
    await expect.poll(() => values(page)).toMatchObject({ branch: 'JED', branch_code: 'JED' });
    await select(page, 'branch').selectOption('Riyadh');
    await expect.poll(() => values(page)).toMatchObject({ branch: 'RUH', branch_code: 'RUH' });

    // A tick box and radio buttons: the fee follows each.
    await clickAt(page, 48, 842 - 578);
    await expect.poll(() => values(page)).toMatchObject({ express: 'Yes', fee: '25' });
    await clickAt(page, 168, 842 - 578);
    await expect.poll(() => values(page)).toMatchObject({ ship: 'Air', fee: '65' });
    await clickAt(page, 258, 842 - 578);
    await expect.poll(() => values(page)).toMatchObject({ ship: 'Sea', fee: '35' });
    // Tick boxes that stand for numbers are added up.
    await clickAt(page, 48, 842 - 528);
    await clickAt(page, 168, 842 - 528);
    await expect.poll(() => values(page)).toMatchObject({ 'extra.a': '10', 'extra.b': '20', extras: '30' });

    // One Undo takes back the last tick and what was calculated from it
    // (it used to bring the calculated value straight back, and stop there).
    await undo(page).click();
    await expect.poll(() => values(page)).toMatchObject({ 'extra.a': '10', extras: '10' });
    // The sum goes back a few milliseconds before the tick does: a single look on a busy computer
    // can fall between the two.
    await expect.poll(async () => (await values(page))['extra.b']).toBeUndefined();
    await undo(page).click();
    await expect.poll(async () => (await values(page)).extras).toBe('0');
    // And a choice with what followed from it.
    await undo(page).click();
    await expect.poll(() => values(page)).toMatchObject({ ship: 'Air', fee: '65' });

    const saved = await save(page);
    expect(await savedValues(saved.path)).toMatchObject({
      qty: '3',
      price: '250',
      total: '750',
      plan: 'G',
      plan_name: 'Gold cover',
      days: '15',
      days_twice: '30',
      branch: 'RUH',
      branch_code: 'RUH',
      express: 'Yes',
      ship: 'Air',
      fee: '65',
    });
    // The page says "Premium" and "Gold", as the person chose.
    const text = readable(saved.bytes);
    expect(text).toContain('(Premium) Tj');
    expect(text).toContain('(Gold) Tj');
    expect(text).toContain('(Riyadh) Tj');
  });
});
