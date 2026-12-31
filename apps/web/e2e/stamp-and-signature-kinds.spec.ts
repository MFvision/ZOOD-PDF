import { deflateSync } from 'node:zlib';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { INVOICE, pageBox, pendingRedactions, test } from './helpers';
import { ENGLISH, changed, drag, draw, expectPart, marksOn, pane, press, save, start, tool, viewer, words } from './markProof';
import type { Lang } from './markProof';
import { textOf } from './pdfBytes';

/**
 * What Fill & sign puts on a page and had no test (bug list, H20): a stamp,
 * a signature made from a picture of one, and a name typed in Arabic as a
 * signature. The drawn and the English typed signature are in
 * `signature-saved.spec.ts`.
 */

const STAMP = 13;
const FILES: Record<Lang, string> = { en: ENGLISH, ar: INVOICE };
const button = (page: Page, lang: Lang, key: string) => pane(page).getByRole('button', { name: words(lang, key), exact: true });

/** A click on the page that arrives as a hand does: over it first. */
async function put(page: Page, at: [number, number]): Promise<void> {
  const box = await pageBox(page);
  await page.mouse.move(box.x + box.width * at[0], box.y + box.height * at[1], { steps: 5 });
  await page.mouse.click(box.x + box.width * at[0], box.y + box.height * at[1]);
}

/**
 * Clicks the first stamp of the list beside the page, which is Approved. The
 * page itself is a picture in the same view, and the only one there until
 * the list has come: the stamp is the first picture under the list's title.
 */
async function clickFirstStamp(page: Page, lang: Lang): Promise<void> {
  const title = viewer(page).getByText(lang === 'ar' ? 'الأختام' : 'Rubber Stamps', { exact: true });
  await expect(title).toBeVisible();
  const at = () =>
    title.evaluate((heading) => {
      const column = heading.getBoundingClientRect();
      for (const image of (heading.getRootNode() as ShadowRoot).querySelectorAll('img')) {
        const box = image.getBoundingClientRect();
        if (image.naturalWidth > 0 && box.width > 0 && box.width < 120 && box.top > column.bottom && Math.abs(box.x - column.x) < 250) return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      }
      return null;
    });
  await expect.poll(at).not.toBeNull();
  const point = (await at())!;
  await page.mouse.click(point.x, point.y);
}

/** A PNG with a see-through ground and a thick blue stroke along its middle, as a scanned signature cut out. */
function signaturePng(width = 300, height = 100): Buffer {
  const rows = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const on = x > 20 && x < width - 20 && Math.abs(y - height / 2 - 20 * Math.sin(x / 25)) < 7;
      if (on) rows.set([10, 30, 160, 255], y * (width * 4 + 1) + 1 + x * 4);
    }
  }
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const chunk = (kind: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(kind, 'latin1'), data]);
    let c = 0xffffffff;
    for (const byte of body) c = table[(c ^ byte) & 255]! ^ (c >>> 8);
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    size.writeUInt32BE(data.length);
    sum.writeUInt32BE((c ^ 0xffffffff) >>> 0);
    return Buffer.concat([size, body, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

for (const lang of ['en', 'ar'] as const) {
  const said = lang === 'ar' ? 'Arabic' : 'English';
  const file = FILES[lang];

  test(`stamp, ${said}: Approved is put where the page is clicked, drawn in the saved file, and still a stamp when opened again`, async ({ page, stayLocal: _ }) => {
    await start(page, lang, file);
    await tool(page, lang, 'tool.fillSign');
    await button(page, lang, 'action.stamp').click();
    const before = await marksOn(page);
    await clickFirstStamp(page, lang);
    await put(page, [0.5, 0.88]);
    await expect.poll(async () => (await marksOn(page)).length).toBe(before.length + 1);
    const stamp = (await marksOn(page)).find((mark) => mark.type === STAMP);
    expect(stamp, 'a stamp is on the page').toBeDefined();
    const middle = [stamp!.part.x + stamp!.part.width / 2, stamp!.part.y + stamp!.part.height / 2];
    expect(Math.hypot(middle[0]! - 0.5, middle[1]! - 0.88), 'where the page was clicked').toBeLessThan(0.05);

    const saved = await save(page, `stamp-${lang}`);
    const seen = changed(await draw(file), await draw(saved));
    expect(seen, 'the stamp is drawn in the saved file').not.toBeNull();
    expectPart(seen!.part, stamp!.part, 0.02, 'the stamp in the saved file');
    expect(seen!.color[1], 'Approved is green').toBeGreaterThan(seen!.color[2]);
    expect(await textOf(saved)).toContain((await textOf(file)).trim().slice(0, 12));

    await start(page, lang, saved);
    await expect.poll(async () => (await marksOn(page)).map((mark) => mark.type)).toEqual([STAMP]);
  });

  test(`signature from a picture, ${said}: placed, saved with a see-through ground, and offered again`, async ({ page, stayLocal: _ }) => {
    await start(page, lang, file);
    await tool(page, lang, 'tool.fillSign');
    await button(page, lang, 'action.createSignature').click();
    await viewer(page).getByRole('button', { name: lang === 'ar' ? 'صورة' : 'Upload', exact: true }).click();
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), viewer(page).getByText(lang === 'ar' ? 'انقر أو اسحب صورة إلى هنا' : /click or drag/i).first().click()]);
    await chooser.setFiles({ name: lang === 'ar' ? 'توقيعي.png' : 'my signature.png', mimeType: 'image/png', buffer: signaturePng() });
    await viewer(page).getByRole('button', { name: lang === 'ar' ? 'حفظ' : 'Save', exact: true }).click();

    await button(page, lang, 'action.placeSignature').click();
    await viewer(page).getByAltText(lang === 'ar' ? /توقيع|Signature/ : 'Signature').first().click();
    await put(page, [0.5, 0.88]);
    await expect.poll(async () => (await marksOn(page)).length).toBe(1);
    const placed = (await marksOn(page))[0]!;

    const saved = await save(page, `signature-picture-${lang}`);
    const seen = changed(await draw(file), await draw(saved));
    expect(seen, 'the signature is drawn in the saved file').not.toBeNull();
    expect(seen!.color[2], 'in the blue of the picture').toBeGreaterThan(seen!.color[0] + 60);
    // The stroke covers a small part of its box: a white or black ground would change all of it, or hide what is under it.
    const shot = await draw(saved);
    const box = placed.part.width * shot.width * placed.part.height * shot.height;
    expect(seen!.pixels / box, 'only the stroke is drawn').toBeLessThan(0.4);

    await start(page, lang, saved);
    await expect.poll(async () => (await marksOn(page)).length).toBe(1);
    await tool(page, lang, 'tool.fillSign');
    await button(page, lang, 'action.placeSignature').click();
    await expect(viewer(page).getByAltText(lang === 'ar' ? /توقيع|Signature/ : 'Signature')).toHaveCount(1);
  });
}

test('a name typed in Arabic as a signature is drawn joined, in the saved file, the way it was offered', async ({ page, stayLocal: _ }) => {
  await start(page, 'ar', INVOICE);
  await tool(page, 'ar', 'tool.fillSign');
  await button(page, 'ar', 'action.createSignature').click();
  await viewer(page).getByRole('button', { name: 'كتابة', exact: true }).click();
  await viewer(page).getByPlaceholder('مثال: سارة أحمد').fill('محمد الغامدي');
  await viewer(page).getByRole('button', { name: 'حفظ', exact: true }).click();
  await button(page, 'ar', 'action.placeSignature').click();
  await viewer(page).getByAltText(/توقيع|Signature/).first().click();
  await put(page, [0.5, 0.88]);
  await expect.poll(async () => (await marksOn(page)).length).toBe(1);
  const placed = (await marksOn(page))[0]!;
  const saved = await save(page, 'signature-arabic');
  const seen = changed(await draw(INVOICE), await draw(saved));
  expect(seen, 'the name is drawn in the saved file').not.toBeNull();
  expect(seen!.pixels).toBeGreaterThan(300);
  expect(seen!.part.width, 'the whole name, not a piece of it').toBeGreaterThan(placed.part.width * 0.6);
  await start(page, 'ar', saved);
  await expect.poll(async () => (await marksOn(page)).length).toBe(1);
});

for (const lang of ['en', 'ar'] as const) {
  test(`redact, ${lang === 'ar' ? 'Arabic' : 'English'}: Clear all marks takes every mark away and leaves every word in the file`, async ({ page, stayLocal: _ }) => {
    const file = FILES[lang];
    await start(page, lang, file);
    await tool(page, lang, 'tool.redact');
    await press(page, lang, 'action.redactArea');
    await drag(page, [0.05, 0.05], [0.95, 0.12]);
    await expect.poll(() => pendingRedactions(page)).toBe(1);
    await drag(page, [0.05, 0.2], [0.95, 0.3]);
    await expect.poll(() => pendingRedactions(page)).toBe(2);
    await button(page, lang, 'action.clearRedactions').click();
    await expect.poll(() => pendingRedactions(page)).toBe(0);
    const saved = await save(page, `redact-cleared-${lang}`);
    expect(await textOf(saved)).toBe(await textOf(file));
    expect(changed(await draw(file), await draw(saved)), 'nothing is left on the page').toBeNull();
    await start(page, lang, saved);
    await expect.poll(() => pendingRedactions(page)).toBe(0);
    expect(await marksOn(page)).toEqual([]);
  });
}
