import { readFileSync, writeFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import type { Page, TestInfo } from '@playwright/test';
import { chooseTool, openPdf, test } from './helpers';

/**
 * A form filled in by a company's own system, and a colleague's highlight: the
 * file says the answers and holds no picture of them (`/AP`), which is allowed.
 * They are on the screen, and were missing from a picture of the page, from
 * its text, and for good from the form once it was flattened (2027-01-01).
 */
function filledByASystem(testInfo: TestInfo): string {
  const text = '/Type /Annot /Subtype /Widget /F 4 /FT /Tx';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [6 0 R 7 0 R 8 0 R] /NeedAppearances true /DA (/Helv 12 Tf 0 g) /DR << /Font << /Helv 5 0 R >> >> >> >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Annots [6 0 R 7 0 R 8 0 R 9 0 R] /Contents 4 0 R /Resources << /Font << /Helv 5 0 R >> >> >>',
    '<< /Length 41 >>\nstream\nBT /Helv 12 Tf 20 155 Td (Employee) Tj ET\nendstream',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    `<< ${text} /T (name) /V (Khalid Saleh) /Rect [100 150 280 170] >>`,
    // «خالد صالح»
    `<< ${text} /T (arabic) /Q 2 /V <FEFF062E06270644062F0020063506270644062D> /Rect [100 120 280 140] >>`,
    '<< /Type /Annot /Subtype /Widget /F 4 /FT /Btn /T (agreed) /V /Yes /AS /Yes /Rect [100 90 116 106] >>',
    '<< /Type /Annot /Subtype /Highlight /F 4 /C [1 0 0] /Rect [20 20 120 60] /QuadPoints [20 60 120 60 20 20 120 20] >>',
  ];
  let file = '%PDF-1.7\n';
  const places = objects.map((object, i) => {
    const at = file.length;
    file += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(at).padStart(10, '0')} 00000 n \n`;
  });
  const index = file.length;
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${places.join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${index}\n%%EOF\n`;
  const path = testInfo.outputPath('filled-by-a-system.pdf');
  writeFileSync(path, file, 'latin1');
  return path;
}

const panel = (page: Page) => page.locator('.pane-end');

async function exported(page: Page, testInfo: TestInfo, format: string): Promise<Uint8Array> {
  await chooseTool(page, 'Export');
  await panel(page).getByRole('radio', { name: format }).check();
  const [download] = await Promise.all([page.waitForEvent('download'), panel(page).getByRole('button', { name: 'Export', exact: true }).click()]);
  const path = testInfo.outputPath(download.suggestedFilename());
  await download.saveAs(path);
  return new Uint8Array(readFileSync(path));
}

/** Dots of the page's picture, by where they are in points from its foot. */
async function dots(page: Page, png: Uint8Array) {
  return page.evaluate(async (bytes) => {
    const picture = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }));
    const canvas = new OffscreenCanvas(picture.width, picture.height);
    const context = canvas.getContext('2d')!;
    context.drawImage(picture, 0, 0);
    const scale = picture.width / 300;
    const count = ([x0, y0, x1, y1]: number[], dark: boolean) => {
      const { data } = context.getImageData(x0! * scale, (200 - y1!) * scale, (x1! - x0!) * scale, (y1! - y0!) * scale);
      let found = 0;
      for (let i = 0; i < data.length; i += 4) if (dark ? data[i]! < 110 : data[i]! > 200 && data[i + 1]! < 60) found += 1;
      return found;
    };
    return { name: count([100, 150, 280, 170], true), arabic: count([100, 120, 280, 140], true), tick: count([100, 90, 116, 106], true), highlight: count([20, 20, 120, 60], false) };
  }, [...png]);
}

const whole = { name: 150, arabic: 80, tick: 15, highlight: 3900 };
const enough = (found: typeof whole) => Object.entries(whole).filter(([key, least]) => found[key as keyof typeof whole] < least);

test.describe('answers and comments that hold no picture of their own', () => {
  test('are in a picture of the page and in its text', async ({ page, stayLocal: _ }, testInfo) => {
    await page.goto('/');
    await openPdf(page, filledByASystem(testInfo));
    await page.screenshot({ path: testInfo.outputPath('screen.png') });
    const picture = await exported(page, testInfo, 'Page images (.png)');
    expect.soft(enough(await dots(page, picture))).toEqual([]);
    const text = new TextDecoder().decode(await exported(page, testInfo, 'Plain text (.txt)'));
    expect.soft(text).toContain('Khalid Saleh');
    expect.soft(text).toContain('خالد صالح');
  });

  test('stay on the page when the form is flattened', async ({ page, stayLocal: _ }, testInfo) => {
    await page.goto('/');
    await openPdf(page, filledByASystem(testInfo));
    await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Flatten form' }).click();
    await expect(page.locator('.toast')).toContainText('The form was flattened');
    await page.screenshot({ path: testInfo.outputPath('screen.png') });
    const picture = await exported(page, testInfo, 'Page images (.png)');
    expect.soft(enough(await dots(page, picture))).toEqual([]);
    const text = new TextDecoder().decode(await exported(page, testInfo, 'Plain text (.txt)'));
    expect.soft(text).toContain('Khalid Saleh');
    expect.soft(text).toContain('خالد صالح');
  });
});
