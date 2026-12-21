import { expect } from '@playwright/test';
import type { Locator } from '@playwright/test';
import { WORD_EXPORT, enterEditText, ink, openPdf, test } from './helpers';

test.describe('the interface does what it shows', () => {
  test('every tool on the list is built: none is marked Later', async ({
    page,
    stayLocal: _stayLocal,
  }) => {
    await page.goto('/');
    // One list, not two: the tools pane used to repeat the grid beside it.
    await expect(page.locator('.tool-card')).toHaveCount(20);
    const grid = page.locator('.tool-cards-grid');
    await expect(grid.locator('.tool-card')).toHaveCount(20);
    // Tripwire: when a tool is built, this number has to change with it.
    await expect(grid.locator('.tool-card-pending')).toHaveCount(0);
    await expect(grid.locator('.tool-card-pending .tool-card-later')).toHaveCount(0);
  });

  test('nothing on screen promises a later phase, in the viewer or in Edit text', async ({
    page,
    stayLocal: _stayLocal,
  }) => {
    await page.goto('/');
    await openPdf(page, WORD_EXPORT);
    await expect(page.getByText(/later phase|coming soon|not built yet/i)).toHaveCount(0);
    await enterEditText(page);
    const navigation = page.getByRole('complementary', { name: 'Navigation' });
    await expect(navigation).toContainText('Thumbnails');
    // Every tab opens a pane that works (e2e/panes.spec.ts); none only says "later".
    const tabs = navigation.getByRole('tab');
    await expect(tabs).toHaveCount(4);
    for (const name of ['Thumbnails', 'Bookmarks', 'Attachments', 'Layers']) {
      await navigation.getByRole('tab', { name }).click();
      await expect(navigation.getByRole('heading', { name })).toBeVisible();
      await expect(page.getByText(/later phase|coming soon|not built yet/i)).toHaveCount(0);
    }
    await expect(page.getByText(/later phase|coming soon|not built yet/i)).toHaveCount(0);
  });

  test('opens an Arabic Word export and puts readable text on the page', async ({
    page,
    stayLocal: _stayLocal,
  }) => {
    await page.goto('/');
    await openPdf(page, WORD_EXPORT);
    const first = await enterEditText(page);
    await expect(first.locator('.text-layer')).toContainText('صباح الخير');
  });

  test('replaces a paragraph and the new text is on the page', async ({
    page,
    stayLocal: _stayLocal,
  }) => {
    await page.goto('/');
    await openPdf(page, WORD_EXPORT);
    const first = await enterEditText(page);
    await first.locator('.edit-box').first().click();
    const area = first.locator('.paragraph-editor-area');
    await expect(area).toBeVisible();
    const replacement = 'فقرة جديدة كتبها الاختبار';
    await area.fill(replacement);
    await area.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter');
    await expect(first.locator('.text-layer')).toContainText(replacement);
  });

  test('adds a line of text where you click', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, WORD_EXPORT);
    const first = await enterEditText(page);
    // The control lives in the Edit panel of the tools pane.
    await page.getByRole('button', { name: 'Add text' }).click();
    const target = first.locator('.edit-place-target');
    await expect(target).toBeVisible();
    const box = await target.boundingBox();
    if (!box) throw new Error('no placement target');
    // Top margin, right-hand side — where an Arabic note would start. A point
    // relative to the element, so Playwright scrolls it into view first.
    await target.click({ position: { x: box.width * 0.8, y: box.height * 0.035 } });
    const input = page.getByRole('textbox', { name: 'New text' });
    await expect(input).toBeVisible();
    const note = 'ملاحظة أضافها الاختبار';
    await input.fill(note);
    await input.press('Enter');
    await expect(first.locator('.text-layer')).toContainText(note);
  });

  test('saves a file that reopens with the edit in it', async ({ page, stayLocal: _stayLocal }) => {
    await page.goto('/');
    await openPdf(page, WORD_EXPORT);
    const first = await enterEditText(page);
    const before = await ink(first.locator('canvas.page-canvas'));
    await first.locator('.edit-box').first().click();
    const area = first.locator('.paragraph-editor-area');
    const replacement = 'نص محفوظ في الملف';
    await area.fill(replacement);
    await area.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter');
    await expect(first.locator('.text-layer')).toContainText(replacement);
    // The text layer updates before the canvas finishes redrawing.
    await expect.poll(() => ink(first.locator('canvas.page-canvas'))).not.toBe(before);

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('toolbar').getByRole('button', { name: 'Save' }).click(),
    ]);
    const saved = await download.path();
    expect(saved).toBeTruthy();

    await page.goto('/');
    await openPdf(page, saved as string);
    const reopened = await enterEditText(page);
    await expect(reopened.locator('.text-layer')).toContainText(replacement);
  });

  test('undo then redo of a replacement that wraps draws its last line once, on screen and in the saved file', async ({
    page,
    stayLocal: _stayLocal,
  }) => {
    // Sweep 2026-12-21, D6: redo replayed "paragraph 1" after the new text had
    // wrapped into more pieces, and the last line was drawn a second time.
    const marker = 'ZoodWrapEnd';
    const count = async (layer: Locator) =>
      ((await layer.textContent()) ?? '').split(marker).length - 1;
    await page.goto('/');
    await openPdf(page, WORD_EXPORT);
    const first = await enterEditText(page);
    await first.locator('.edit-box').first().click();
    const area = first.locator('.paragraph-editor-area');
    const replacement = `فقرة جديدة للاختبار رقم 123 مع نص طويل يلتف على أكثر من سطر واحد في الصفحة حتى ${marker}`;
    await area.fill(replacement);
    await area.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter');
    const layer = first.locator('.text-layer');
    await expect(layer).toContainText(marker);
    expect(await count(layer)).toBe(1);

    const toolbar = page.getByRole('toolbar');
    await toolbar.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(layer).not.toContainText(marker);
    await toolbar.getByRole('button', { name: 'Redo', exact: true }).click();
    await expect(layer).toContainText(marker);
    expect(await count(layer)).toBe(1);

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      toolbar.getByRole('button', { name: 'Save' }).click(),
    ]);
    const saved = await download.path();
    expect(saved).toBeTruthy();
    await page.goto('/');
    await openPdf(page, saved as string);
    const reopened = (await enterEditText(page)).locator('.text-layer');
    await expect(reopened).toContainText(marker);
    expect(await count(reopened)).toBe(1);
  });
});
