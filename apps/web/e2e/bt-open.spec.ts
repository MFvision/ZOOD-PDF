// Break-test: a page turned right after a PDF is opened from outside (a double click in Explorer). Real interface, desktop host stood in for.
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { desk, phone, present } from './bt-desk';
import { corpus, pageOnScreen } from './helpers';

const LONG = corpus('generated/perf-text-100-pages.pdf');
const box = (page: Page) => page.getByRole('textbox', { name: 'Current page' });
const to = async (page: Page, n: number) => {
  // BT_TYPE=person: pressed in and typed key by key, as by hand; otherwise written at once.
  if (process.env.BT_TYPE === 'person') {
    await box(page).click();
    await page.keyboard.press('Control+A');
    await page.keyboard.type(String(n), { delay: 70 });
  } else await box(page).fill(String(n));
  await box(page).press('Enter');
};
const next = (page: Page) => page.getByRole('button', { name: 'Next page', exact: true });
const prev = (page: Page) => page.getByRole('button', { name: 'Previous page', exact: true });
const wheel = async (page: Page, dy: number) => {
  await page.mouse.move(690, 600);
  await page.mouse.wheel(0, dy);
};

/** What is done, the file's pages, and the page it must end on (or a check of its own). */
const CASES: Record<string, { file?: string; pages: number; act: (page: Page) => Promise<unknown>; ends: number | ((n: number) => boolean) }> = {
  'page box 2': { pages: 3, act: (p) => to(p, 2), ends: 2 },
  'page box 40': { file: LONG, pages: 100, act: (p) => to(p, 40), ends: 40 },
  'last page': { file: LONG, pages: 100, act: (p) => to(p, 100), ends: 100 },
  'Next': { file: LONG, pages: 100, act: (p) => next(p).click(), ends: 2 },
  'Next, twice': { file: LONG, pages: 100, act: async (p) => { await next(p).click(); await p.waitForTimeout(GAP); await next(p).click(); }, ends: 3 },
  'Next five times': { file: LONG, pages: 100, act: async (p) => { for (let i = 0; i < 5; i += 1) { await next(p).click(); await p.waitForTimeout(GAP); } }, ends: 6 },
  'box 40, then 7': { file: LONG, pages: 100, act: async (p) => { await to(p, 40); await p.waitForTimeout(GAP); await to(p, 7); }, ends: 7 },
  'box 40, then Previous': { file: LONG, pages: 100, act: async (p) => { await to(p, 40); await p.waitForTimeout(GAP); await prev(p).click(); }, ends: 39 },
  'the phone, Next twice': { file: LONG, pages: 100, act: async (p) => { await phone(p, { t: 'next' }); await phone(p, { t: 'next' }); }, ends: 3 },
  'the phone, a page picked': { file: LONG, pages: 100, act: (p) => phone(p, { t: 'go', page: 40 }), ends: 40 },
  'box 40, then zoomed in': { file: LONG, pages: 100, act: async (p) => { await to(p, 40); await p.getByRole('button', { name: 'Zoom in' }).click(); }, ends: 40 },
  'box 40, then the person scrolls on': { file: LONG, pages: 100, act: async (p) => { await to(p, 40); await p.waitForTimeout(1500); await wheel(p, 6000); }, ends: (n) => n > 42 && n < 60 },
  'box 40, then scrolled at once': { file: LONG, pages: 100, act: async (p) => { await to(p, 40); await wheel(p, 6000); }, ends: (n) => n >= 40 && n < 60 },
};
/** Between two presses, ms: 0 is a script's speed, 150 a fast finger, 400 a page number typed after another. */
const GAP = Number(process.env.BT_GAP ?? 0);
const WAITS = (process.env.BT_WAITS ?? '0,250,600,1000').split(',').map(Number);

for (const [name, { file, pages, act, ends }] of Object.entries(CASES))
  for (const wait of WAITS)
    test(`O1 ${name}, ${wait} ms after the page box shows`, async ({ page }) => {
      await page.addInitScript(() => localStorage.setItem('warraq.tour', JSON.stringify({ seen: true, version: 99 })));
      await desk(page, file, 'main', undefined, false);
      await page.waitForTimeout(wait);
      // What the box said meanwhile, for a page that is lost.
      await page.evaluate(() => { const w = window as unknown as { __box: string[] }; w.__box = []; const t0 = performance.now(); let last = ''; setInterval(() => { const v = document.querySelector<HTMLInputElement>('.toolbar input')?.value ?? '?'; if (v !== last) w.__box.push(`${Math.round(performance.now() - t0)}:${(last = v)}`); }, 20); });
      await act(page);
      const seen: number[] = [];
      for (let i = 0; i < 9; i += 1) {
        await page.waitForTimeout(500);
        seen.push(await pageOnScreen(page, pages));
      }
      const last = seen.at(-1)!;
      const said = `on screen, each half second: ${seen.join(' ')}; the box says ${await box(page).inputValue()}; before: ${await page.evaluate(() => (window as unknown as { __box: string[] }).__box.join(' '))}`;
      expect(typeof ends === 'number' ? last === ends : ends(last), said).toBe(true);
      expect(await box(page).inputValue(), said).toBe(String(last));
    });

test('O2 presenting from the phone the moment a file opens: Next turns the slide, and the view follows', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('warraq.tour', JSON.stringify({ seen: true, version: 99 })));
  await desk(page, undefined, 'main', undefined, false);
  await phone(page, { t: 'present', on: true });
  await expect(present(page)).toBeVisible();
  await phone(page, { t: 'next' });
  await expect(present(page).getByText('Page 2 of 3')).toBeAttached();
  await page.waitForTimeout(2500);
  await expect(present(page).getByText('Page 2 of 3')).toBeAttached();
  await phone(page, { t: 'present', on: false });
  await expect(present(page)).toBeHidden();
  await page.waitForTimeout(1500);
  expect(await pageOnScreen(page, 3)).toBe(2);
});
