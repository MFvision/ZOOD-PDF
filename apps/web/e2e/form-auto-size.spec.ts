import { readFileSync, writeFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import type { Page, TestInfo } from '@playwright/test';
import { chooseTool, openPdf, showWholePage, test } from './helpers';
import { core } from './pdfBytes';

/**
 * A form whose fields set the size of their letters by themselves (`0 Tf`),
 * which is what Acrobat gives a new field. Nothing could be typed into one,
 * and an Arabic answer in it was not to be seen (2027-01-02). The keys are
 * pressed here one by one: text put into the box by `fill()` did arrive, and
 * that is how every test before this one filled such a form.
 */

/** Where each field stands, in points from the page's foot; the page is 300 by 400. */
const PLACES = {
  name: [20, 340, 280, 360],
  tall: [20, 280, 280, 330],
  narrow: [20, 250, 80, 270],
  lines: [20, 180, 280, 240],
  digits: [20, 150, 170, 170],
  secret: [20, 120, 280, 140],
  city: [20, 80, 280, 110],
  // Its size is the form's own: it stays as it is.
  fixed: [20, 50, 280, 70],
} as const;
type Name = keyof typeof PLACES;
const MORE: Partial<Record<Name, string>> = {
  lines: '/Ff 4096',
  digits: '/Ff 16777216 /MaxLen 10',
  secret: '/Ff 8192',
  city: `/V <FEFF${Buffer.from('مدينة الرياض', 'utf16le').swap16().toString('hex')}>`,
  fixed: '/DA (/Helv 9 Tf 0 g)',
};

function form(testInfo: TestInfo): string {
  const names = Object.keys(PLACES) as Name[];
  const refs = names.map((_n, i) => `${i + 5} 0 R`).join(' ');
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [${refs}] /DA (/Helv 0 Tf 0 g) /DR << /Font << /Helv 4 0 R >> >> >> >>`,
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Annots [${refs}] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    ...names.map(
      (name) =>
        `<< /Type /Annot /Subtype /Widget /F 4 /FT /Tx /T (${name}) /Rect [${PLACES[name].join(' ')}] ${/\/DA/.test(MORE[name] ?? '') ? '' : '/DA (/Helv 0 Tf 0 g)'} ${MORE[name] ?? ''} >>`,
    ),
  ];
  let file = '%PDF-1.7\n';
  const places = objects.map((object, i) => {
    const at = file.length;
    file += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(at).padStart(10, '0')} 00000 n \n`;
  });
  const index = file.length;
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${places.join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${index}\n%%EOF\n`;
  const path = testInfo.outputPath('auto-size.pdf');
  writeFileSync(path, file, 'latin1');
  return path;
}

const field = (page: Page, name: Name) => page.locator('embedpdf-container').locator(`input[name="${name}"], textarea[name="${name}"]`);

/** Dark dots of a field as the screen shows it, its edge and the cursor left out. */
async function seen(page: Page, name: Name): Promise<number> {
  const box = (await field(page, name).boundingBox())!;
  const clip = { x: box.x + 3, y: box.y + 3, width: box.width - 6, height: box.height - 6 };
  const shot = (await page.screenshot({ clip, caret: 'hide' })).toString('base64');
  return page.evaluate(async (data) => {
    const picture = await createImageBitmap(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))]));
    const pen = new OffscreenCanvas(picture.width, picture.height).getContext('2d')!;
    pen.drawImage(picture, 0, 0);
    const dots = pen.getImageData(0, 0, picture.width, picture.height).data;
    let dark = 0;
    for (let i = 0; i < dots.length; i += 4) if (Math.max(dots[i]!, dots[i + 1]!, dots[i + 2]!) < 120) dark += 1;
    return dark;
  }, shot);
}

/** The size of the letters in a field, in points of the page. */
const sizeOf = async (page: Page, name: Name) => {
  const { width } = (await field(page, name).boundingBox())!;
  const [x0, , x1] = PLACES[name];
  const px = await field(page, name).evaluate((box) => Number.parseFloat(getComputedStyle(box).fontSize));
  return (px * (x1 - x0)) / width;
};

const TYPED: [Name, string][] = [
  ['name', 'Khalid Saleh'],
  ['tall', 'محمد'],
  ['narrow', 'Procurement department'],
  ['lines', 'First line\nالسطر الثاني'],
  ['digits', '1234567890'],
  ['secret', 'hunter2'],
  ['fixed', 'Riyadh'],
];

const open = async (page: Page, testInfo: TestInfo) => {
  await page.addInitScript(() => localStorage.setItem('warraq.preferences', JSON.stringify({ lang: 'en', tourSeen: true })));
  await page.goto('/');
  await openPdf(page, form(testInfo));
  await showWholePage(page);
};

test('an Arabic answer in a field that sizes its own letters is seen on the page', async ({ page, stayLocal: _ }, testInfo) => {
  await open(page, testInfo);
  await expect.poll(() => seen(page, 'city')).toBeGreaterThan(40);
});

test('what is typed into fields that size their own letters is taken, seen, saved and there again', async ({ page, stayLocal: _ }, testInfo) => {
  await open(page, testInfo);
  await chooseTool(page, 'Fill & sign');
  for (const [name, words] of TYPED) {
    await field(page, name).click();
    await page.keyboard.type(words, { delay: 15 });
    await expect(field(page, name), name).toHaveValue(words);
    expect(await seen(page, name), `${name}, while it is typed`).toBeGreaterThan(20);
  }
  expect(await sizeOf(page, 'fixed')).toBeCloseTo(9, 0);
  // Long words are smaller, not cut off; a tall box of Arabic is the size it is saved in.
  expect(await sizeOf(page, 'narrow')).toBeLessThanOrEqual(6);
  expect(await sizeOf(page, 'tall')).toBeCloseTo(12, 0);

  // Left: each is on the page still.
  await page.mouse.click(5, 500);
  for (const [name] of TYPED) await expect.poll(() => seen(page, name), name).toBeGreaterThan(20);

  const save = page.getByRole('toolbar').getByRole('button', { name: 'Save', exact: true });
  const [download] = await Promise.all([page.waitForEvent('download'), save.click()]);
  const path = testInfo.outputPath('saved.pdf');
  await download.saveAs(path);
  const { call_static } = await core();
  const reply = call_static('forms.inspect', JSON.stringify({ password: null }), [new Uint8Array(readFileSync(path))]) as unknown as { json: string };
  const { fields } = JSON.parse(reply.json) as { fields: { name: string; value: string | null }[] };
  const kept = Object.fromEntries(fields.map((each) => [each.name, each.value]));
  for (const [name, words] of TYPED) expect(kept[name]?.replace(/\r\n?/g, '\n'), name).toBe(words);
});
