import { expect } from '@playwright/test';
import { INVOICE, chooseTool, corpus, documentStatus, openPdf, pageOnScreen, test } from './helpers';

/**
 * Document tabs: a second PDF opens beside the first, and pages dragged
 * from Organize onto the other tab are copied to the end of its document.
 */
test('two PDFs open as tabs, and pages dragged onto a tab are copied there', async ({ page, stayLocal: _ }) => {
  await page.goto('/');
  await openPdf(page, corpus('generated/chrome-notonaskh-justified-3pages.pdf'));
  // With a document open, File → Open's input is the first of several.
  await page.locator('input[type="file"]').first().setInputFiles(corpus('generated/chrome-cairo-mixed-invoice.pdf'));
  const tabs = page.getByRole('tablist', { name: 'Open documents' }).getByRole('tab');
  await expect(tabs).toHaveCount(2);
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');

  await tabs.nth(0).click();
  await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'true');
  await chooseTool(page, 'Organize');
  const tiles = page.locator('.organize-tile');
  await expect(tiles).toHaveCount(3);

  // Drag page 1 onto the other tab, with the pointer as a person does.
  const from = (await tiles.nth(0).boundingBox())!;
  const to = (await page.locator('[data-tab-drop]').first().boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 40, from.y + 40, { steps: 5 });
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 10 });
  await expect(page.locator('.organize-drag-ghost')).toHaveText('Pages: 1');
  await page.mouse.up();
  await expect(page.getByText('The pages were copied to the end of that document.', { exact: false })).toBeVisible();
  // The other tab is marked changed, and has the page at its end.
  await expect(tabs.nth(1)).toContainText('•');
  await tabs.nth(1).click();
  await expect(tiles).toHaveCount(2);
});

/**
 * Tab groups and tabs down the side, as a browser has them: a tab put in a
 * new group gets a name and a colour, another joins it, the group folds
 * away and opens again, a tab dragged along the bar moves, and the tabs go
 * down the side from a right click on the bar, and back.
 */
test('tabs gather in a named group, fold, move, and go down the side', async ({ page, stayLocal: _ }) => {
  await page.goto('/');
  await openPdf(page, corpus('generated/chrome-notonaskh-justified-3pages.pdf'));
  const tabs = page.getByRole('tablist', { name: 'Open documents' }).getByRole('tab');
  await page.locator('input[type="file"]').first().setInputFiles(corpus('generated/chrome-cairo-mixed-invoice.pdf'));
  await expect(tabs).toHaveCount(2);
  await page.locator('input[type="file"]').first().setInputFiles(INVOICE);
  await expect(tabs).toHaveCount(3);
  const names = () => page.locator('.tab:not(.tab-home) .tab-title').allTextContents();
  const [first, second, third] = await names();

  // A new group from the first tab: its editor opens to name it.
  await page.locator('.tab').filter({ hasText: first! }).click({ button: 'right' });
  await page.getByRole('menu').getByRole('menuitem', { name: 'Add tab to a new group' }).click();
  const name = page.getByRole('textbox', { name: 'Name this group' });
  await expect(name).toBeFocused();
  await name.fill('Contracts');
  await page.getByRole('radio', { name: 'Green' }).click();
  await name.press('Enter');
  const chip = page.locator('[data-group-chip]');
  await expect(chip).toHaveText('Contracts');
  await expect(chip).toHaveAttribute('data-colour', 'green');

  // The third tab joins it, beside the first.
  await page.locator('.tab').filter({ hasText: third! }).click({ button: 'right' });
  await page.getByRole('menu').getByRole('menuitem', { name: 'Add to group “Contracts”' }).click();
  await expect.poll(names).toEqual([first, third, second]);
  await expect(page.locator('.tab.in-group')).toHaveCount(2);

  // Folded, only the tab on screen of the group stays; opened again, both.
  await chip.click();
  await expect(chip).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.tab.in-group')).toHaveCount(1);
  await chip.click();
  await expect(page.locator('.tab.in-group')).toHaveCount(2);

  // The last tab dragged before the first: it moves there, outside the group.
  const from = (await page.locator('.tab').filter({ hasText: second! }).locator('.tab-name').boundingBox())!;
  const to = (await page.locator('.tab').filter({ hasText: first! }).locator('.tab-name').boundingBox())!;
  await page.mouse.move(from.x + 20, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x - 30, from.y + from.height / 2, { steps: 4 });
  // Before the group's label, not inside the group: on the label's own side of the first tab.
  await page.mouse.move(to.x + 4, to.y + to.height / 2, { steps: 10 });
  await page.mouse.up();
  await expect.poll(names).toEqual([second, first, third]);
  await expect(page.locator('.tab.in-group')).toHaveCount(2);

  // Down the side from the bar's own menu, and back to the top.
  await page.locator('.tab').filter({ hasText: first! }).click({ button: 'right' });
  await page.getByRole('menu').getByRole('menuitem', { name: 'Show tabs down the side' }).click();
  await expect(page.locator('.tab-bar-side')).toBeVisible();
  await expect(page.getByRole('tablist', { name: 'Open documents' })).toHaveAttribute('aria-orientation', 'vertical');
  await page.locator('.tab-bar-side .tab').first().click({ button: 'right' });
  await page.getByRole('menu').getByRole('menuitem', { name: 'Show tabs along the top' }).click();
  await expect(page.locator('.tab-bar-side')).toHaveCount(0);
  await expect(tabs).toHaveCount(3);
});

/**
 * The page a tab was left on is the page shown when it comes back, not only
 * the page the box says: EmbedPDF reports a page it is sent to at once, and
 * a file still coming on screen was sent there before its opening zoom,
 * which put the view back on page 1 (Ship's check of 0.4.36, a tab reopened
 * at start). Read from where the pages are scrolled to.
 */
test('a tab comes back on the page it was left on, really shown', async ({ page, stayLocal: _ }) => {
  await page.goto('/');
  await openPdf(page, corpus('generated/perf-text-100-pages.pdf'));
  await expect(documentStatus(page)).toContainText('Page 1 of 100');
  await page.getByRole('menubar').getByRole('menuitem', { name: 'Edit', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Go to page…' }).click();
  await page.getByLabel('Page number (1–100)').fill('40');
  await page.getByRole('button', { name: 'Go', exact: true }).click();
  await expect.poll(() => pageOnScreen(page, 100), { timeout: 15_000 }).toBe(40);

  const tabs = page.getByRole('tablist', { name: 'Open documents' }).getByRole('tab');
  await page.locator('input[type="file"]').first().setInputFiles(INVOICE);
  await expect(tabs).toHaveCount(2);
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');

  await tabs.nth(0).click();
  await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'true');
  await expect(documentStatus(page)).toContainText('Page 40 of 100', { timeout: 15_000 });
  await expect.poll(() => pageOnScreen(page, 100), { timeout: 15_000 }).toBe(40);
  // And it stays there once the view has settled.
  await page.waitForTimeout(1500);
  expect(await pageOnScreen(page, 100)).toBe(40);
});

/**
 * A page asked for as soon as the page box shows, before the file's own opening zoom is set. That
 * zoom put the view back on page 1: the box said 2 with page 1 on screen, or went back to 1 by
 * itself (the break-test of 2026-12-31, O1). Read from where the pages are scrolled to.
 */
for (const how of ['the page box', 'Next page, twice'] as const) {
  test(`a page asked for the moment a file opens is gone to: ${how}`, async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await page.locator('input[type="file"]').first().setInputFiles(corpus('generated/perf-text-100-pages.pdf'));
    const box = page.getByRole('textbox', { name: 'Current page' });
    const wanted = how === 'the page box' ? 40 : 3;
    if (how === 'the page box') {
      await box.fill('40');
      await box.press('Enter');
    } else {
      const next = page.getByRole('button', { name: 'Next page', exact: true });
      await next.click();
      await next.click();
    }
    await expect.poll(() => pageOnScreen(page, 100), { timeout: 15_000 }).toBe(wanted);
    // And it stays there once the view has settled, with the box saying the same.
    await page.waitForTimeout(2000);
    expect(await pageOnScreen(page, 100)).toBe(wanted);
    await expect(box).toHaveValue(String(wanted));
  });
}

/**
 * The next page asked for before the view has settled on the first: the number being typed was
 * written over by the page the view was passing, and Next and Previous page counted from it.
 */
for (const how of ['another number typed', 'Previous page'] as const) {
  test(`a second page asked for while the first is still on its way is the one gone to: ${how}`, async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await page.locator('input[type="file"]').first().setInputFiles(corpus('generated/perf-text-100-pages.pdf'));
    const box = page.getByRole('textbox', { name: 'Current page' });
    // The page the view measures on its way, once EmbedPDF says that the jump is over and before the view is
    // at rest, then a press of Previous page: the worst moment, which a busy computer comes to by itself.
    const passing = (n: number, press: boolean) =>
      page.evaluate(
        async ({ pageNumber, press }) => {
          type Scroll = { getPageChangeState(): { isChanging: boolean } };
          const container = document.querySelector('embedpdf-container') as unknown as {
            registry: Promise<{ getPlugin(id: string): { pageChange$: { emit(event: object): void }; completePageChange(documentId: string): void; provides(): unknown } }>;
          };
          const registry = await container.registry;
          const documentId = (registry.getPlugin('document-manager').provides() as { getActiveDocumentId(): string }).getActiveDocumentId();
          const scroll = registry.getPlugin('scroll');
          const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
          // Said here rather than waited for: on a busy computer the view was at rest by the time it was.
          if ((scroll.provides() as Scroll).getPageChangeState().isChanging) scroll.completePageChange(documentId);
          scroll.pageChange$.emit({ documentId, pageNumber, totalPages: 100 });
          await pause(30);
          if (press) document.querySelector<HTMLElement>('.toolbar-pages button')!.click();
        },
        { pageNumber: n, press },
      );
    await box.fill('40');
    await box.press('Enter');
    await expect.poll(() => pageOnScreen(page, 100), { timeout: 15_000 }).toBe(40);
    if (how === 'another number typed') {
      await box.fill('7');
      await passing(12, false);
      await box.press('Enter');
    } else {
      // Asked for again, so that it is on its way.
      await box.fill('60');
      await box.press('Enter');
      await passing(12, true);
    }
    const wanted = how === 'another number typed' ? 7 : 59;
    await expect.poll(() => pageOnScreen(page, 100), { timeout: 15_000 }).toBe(wanted);
    await page.waitForTimeout(1500);
    expect(await pageOnScreen(page, 100)).toBe(wanted);
    await expect(box).toHaveValue(String(wanted));
  });
}

for (const wait of [390, 840]) {
  test(`a page turned from elsewhere, as by the phone, just after a file opens is not taken back: ${wait} ms`, async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await page.locator('input[type="file"]').first().setInputFiles(corpus('generated/perf-text-100-pages.pdf'));
    // Once the opening zoom is set, and while the file is still kept at its start; with no key and no click of the person's.
    await page.evaluate(async (ms) => {
      const pause = (time: number) => new Promise((resolve) => setTimeout(resolve, time));
      type Zoom = { getDocumentState(id: string): { zoomLevel: unknown } | undefined };
      const zoomed = async () => {
        const registry = await (document.querySelector('embedpdf-container') as unknown as { registry?: Promise<{ getPlugin(id: string): unknown }> } | null)?.registry;
        const id = (registry?.getPlugin('document-manager') as { provides(): { getActiveDocumentId(): string | null } } | null)?.provides().getActiveDocumentId();
        return Boolean(id) && (registry!.getPlugin('zoom') as Zoom).getDocumentState(id!)?.zoomLevel === 'fit-width';
      };
      while (!(await zoomed().catch(() => false))) await pause(10);
      await pause(ms);
      document.querySelector<HTMLButtonElement>('.toolbar-pages button[aria-label="Next page"]')!.click();
      // EmbedPDF takes the way to be over before it is, as it does on a busy computer: page 1 is still the one seen.
      const registry = await (document.querySelector('embedpdf-container') as unknown as { registry: Promise<{ getPlugin(id: string): unknown }> }).registry;
      const id = (registry.getPlugin('document-manager') as { provides(): { getActiveDocumentId(): string } }).provides().getActiveDocumentId();
      await pause(20);
      (registry.getPlugin('scroll') as { completePageChange(id: string): void }).completePageChange(id);
    }, wait);
    await page.waitForTimeout(3000);
    expect(await pageOnScreen(page, 100)).toBe(2);
    await expect(page.getByRole('textbox', { name: 'Current page' })).toHaveValue('2');
  });
}

/**
 * After End the pages are held at their end until they lie still (`readingKeys.ts`), which a key or a
 * click ends. A page turned from the phone in that moment is neither, and is gone to all the same.
 */
test('a page turned from elsewhere, as by the phone, straight after End is gone to', async ({ page, stayLocal: _ }) => {
  await page.goto('/');
  await openPdf(page, corpus('generated/perf-text-100-pages.pdf'));
  await page.waitForTimeout(3000);
  await page.mouse.click(690, 600);
  await page.keyboard.press('End');
  // As soon as the page box follows, which is while they are held: before that there is no page before page 1.
  await page.evaluate(async () => {
    const box = document.querySelector<HTMLInputElement>('.page-input')!;
    while (box.value !== '100') await new Promise(requestAnimationFrame);
    document.querySelector<HTMLButtonElement>('.toolbar-pages button[aria-label="Previous page"]')!.click();
  });
  await page.waitForTimeout(3000);
  const box = page.getByRole('textbox', { name: 'Current page' });
  const said = Number(await box.inputValue());
  expect(said).toBeLessThan(100);
  expect(Math.abs((await pageOnScreen(page, 100)) - said)).toBeLessThanOrEqual(1);
});

/**
 * The pages glide to a page asked for. The wheel turned meanwhile moved them on, and the rest of the
 * glide took that back: 53,284 down the file, then 47,354 again (found by the fourth check on a busy
 * computer, row G16, 2026-12-31). Used before the page was on screen, the wheel or a key was lost in
 * going there: End left page 40 on screen.
 */
for (const [what, when, left, from, to] of [
  // 6,000 points are nearly five pages.
  ['the wheel', 'before the page is on screen', 6000, 44, 46],
  ['the wheel', 'as the page comes to rest', 200, 44, 46],
  ['End', 'before the page is on screen', 6000, 100, 100],
  ['PageUp', 'before the page is on screen', 6000, 39, 39],
] as const) {
  test(`the wheel or a key used while the pages glide to a page counts from that page: ${what}, ${when}`, async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openPdf(page, corpus('generated/perf-text-100-pages.pdf'));
    await page.waitForTimeout(3000);
    await page.mouse.move(690, 600);
    await page.evaluate((left) => {
      const root = document.querySelector('embedpdf-container')!.shadowRoot!;
      const tall = [...root.querySelectorAll<HTMLElement>('*')].filter((one) => one.scrollHeight > one.clientHeight + 100);
      const pages = tall.reduce((most, one) => (one.scrollHeight > most.scrollHeight ? one : most));
      const target = (39 * pages.scrollHeight) / 100;
      const seen = globalThis as unknown as { __near?: boolean };
      const look = () => {
        if (pages.scrollTop > 0 && target - pages.scrollTop < left) seen.__near = true;
        else requestAnimationFrame(look);
      };
      look();
    }, left);
    const box = page.getByRole('textbox', { name: 'Current page' });
    await box.fill('40');
    await box.press('Enter');
    // The keyboard is on the pages, as after a press on them; a press now would itself end the way.
    await box.evaluate((input: HTMLElement) => input.blur());
    await page.waitForFunction(() => (globalThis as unknown as { __near?: boolean }).__near, null, { polling: 'raf' });
    if (what === 'the wheel') await page.mouse.wheel(0, 6000);
    else await page.keyboard.press(what);
    await page.waitForTimeout(2500);
    expect(await pageOnScreen(page, 100)).toBeGreaterThanOrEqual(from);
    expect(await pageOnScreen(page, 100)).toBeLessThanOrEqual(to);
    expect(Number(await box.inputValue())).toBeGreaterThanOrEqual(from);
  });
}

test('a page number selected to be typed over stays selected while the view passes other pages', async ({ page, stayLocal: _ }) => {
  await page.goto('/');
  await page.locator('input[type="file"]').first().setInputFiles(corpus('generated/perf-text-100-pages.pdf'));
  const box = page.getByRole('textbox', { name: 'Current page' });
  await box.fill('40');
  await box.press('Enter');
  await expect.poll(() => pageOnScreen(page, 100), { timeout: 15_000 }).toBe(40);
  await page.waitForTimeout(1000);
  await box.selectText();
  await page.evaluate(async () => {
    const container = document.querySelector('embedpdf-container') as unknown as {
      registry: Promise<{ getPlugin(id: string): { pageChange$: { emit(event: object): void }; provides(): unknown } }>;
    };
    const registry = await container.registry;
    const documentId = (registry.getPlugin('document-manager').provides() as { getActiveDocumentId(): string }).getActiveDocumentId();
    registry.getPlugin('scroll').pageChange$.emit({ documentId, pageNumber: 4, totalPages: 100 });
  });
  await page.waitForTimeout(300);
  await expect(box).toHaveValue('40');
  await page.keyboard.type('7');
  await expect(box).toHaveValue('7');
  await page.keyboard.press('Enter');
  await expect.poll(() => pageOnScreen(page, 100), { timeout: 15_000 }).toBe(7);
  // Selected and left at that: the box says the page on screen again once the pages have stopped.
  await page.waitForTimeout(1000);
  await box.selectText();
  await page.getByRole('button', { name: 'Next page', exact: true }).evaluate((button: HTMLElement) => button.click());
  await expect(box).toHaveValue('8');
});

/**
 * The keys and the wheel used while a file just opened still settles and the page asked for waits:
 * they moved page 1, and were gone when the view went to the page (page 40 on screen, not 41 or
 * further; the fourth check, 2026-12-31). They count from the page asked for, once it is there.
 */
for (const [how, pageLayout, least] of [
  ['Page Down three times', 'continuous', 41],
  ['the wheel', 'continuous', 43],
  ['Page Down three times', 'single', 43],
  ['the wheel', 'single', 41],
] as const) {
  test(`what is pressed while a page asked for at opening is waited for counts from that page: ${how}, ${pageLayout}`, async ({ page, stayLocal: _ }) => {
    await page.addInitScript((layout) => localStorage.setItem('zood.settings', JSON.stringify({ hiddenHomeSections: [], pageLayout: layout })), pageLayout);
    await page.goto('/');
    await page.locator('input[type="file"]').first().setInputFiles(corpus('generated/perf-text-100-pages.pdf'));
    const box = page.getByRole('textbox', { name: 'Current page' });
    await box.fill('40');
    await box.press('Enter');
    await page.mouse.click(690, 600);
    if (how === 'the wheel') await page.mouse.wheel(0, 6000);
    else for (let press = 0; press < 3; press += 1) await page.keyboard.press('PageDown');
    await expect.poll(async () => Number(await box.inputValue()), { timeout: 15_000 }).toBeGreaterThanOrEqual(least);
    await page.waitForTimeout(1500);
    const said = Number(await box.inputValue());
    // What is on screen, where the pages are one under another: the sideways strip has no height to measure.
    if (pageLayout === 'continuous') expect(Math.abs((await pageOnScreen(page, 100)) - said)).toBeLessThanOrEqual(1);
    expect(said).toBeGreaterThanOrEqual(least);
    expect(said).toBeLessThan(50);
  });
}

test('a page asked for in a file left at once is kept for its tab, and the other file is not moved', async ({ page, stayLocal: _ }) => {
  await page.goto('/');
  await openPdf(page, corpus('generated/chrome-notonaskh-justified-3pages.pdf'));
  await page.locator('input[type="file"]').first().setInputFiles(corpus('generated/perf-text-100-pages.pdf'));
  const tabs = page.getByRole('tablist', { name: 'Open documents' }).getByRole('tab');
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  const box = page.getByRole('textbox', { name: 'Current page' });
  await box.fill('2');
  await box.press('Enter');
  await tabs.nth(0).click();
  await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'true');
  await page.waitForTimeout(2500);
  expect(await pageOnScreen(page, 3), 'the other file stays where it was').toBe(1);
  await tabs.nth(1).click();
  await expect.poll(() => pageOnScreen(page, 100), { timeout: 15_000 }).toBe(2);
});

/**
 * Tabs turned quickly: each file is left the moment its view is laid out, before the size of the
 * view has been the same for 150 ms, which is when EmbedPDF looks at it again. It looked at a file
 * that was closed by then, and the window reported an error (GitHub's run of 2026-12-31).
 */
test('a tab left the moment its pages are laid out leaves no error behind', async ({ page, stayLocal: _ }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await openPdf(page, corpus('generated/chrome-notonaskh-justified-3pages.pdf'));
  await page.locator('input[type="file"]').first().setInputFiles(corpus('generated/chrome-cairo-mixed-invoice.pdf'));
  const tabs = page.getByRole('tablist', { name: 'Open documents' }).getByRole('tab');
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  const left = await page.evaluate(async () => {
    type Gates = { hasGate(key: string, id: string): boolean };
    type Documents = { getActiveDocumentId(): string | null };
    const container = document.querySelector('embedpdf-container') as unknown as {
      registry: Promise<{ getPlugin(id: string): { provides(): unknown } }>;
    };
    const registry = await container.registry;
    const documents = registry.getPlugin('document-manager').provides() as Documents;
    const viewport = registry.getPlugin('viewport').provides() as Gates;
    const laidOut = (id: string) => {
      try {
        return !viewport.hasGate('zoom', id);
      } catch {
        return false;
      }
    };
    let turned = 0;
    for (let turn = 0; turn < 8; turn += 1) {
      const before = documents.getActiveDocumentId();
      document.querySelectorAll<HTMLElement>('.tab-name')[turn % 2]!.click();
      const limit = performance.now() + 5000;
      for (;;) {
        const now = documents.getActiveDocumentId();
        if (now && now !== before && laidOut(now)) break;
        if (performance.now() > limit) return turned;
        await new Promise((resolve) => setTimeout(resolve, 4));
      }
      turned += 1;
    }
    return turned;
  });
  expect(left, 'every tab was laid out before it was left').toBe(8);
  await expect(documentStatus(page)).toContainText('of 1');
  await page.waitForTimeout(400);
  expect(errors).toEqual([]);
});
