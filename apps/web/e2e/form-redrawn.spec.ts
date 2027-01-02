import { readFileSync, writeFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { chooseTool, openPdf, test } from './helpers';
import { readable } from './pdfBytes';

/**
 * Forms that ask for their answers to be drawn anew (`/NeedAppearances true`),
 * as every form of LibreOffice does and those filled in by a program (row L220).
 */

/** A page of text fields, four in a row, each with its answer and, where given, the picture of another one. */
function formOf(answers: { value?: string; drawn?: string }[]): string {
  const objects = ['<< /Type /Catalog /Pages 2 0 R /AcroForm 4 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'];
  const utf16 = (text: string) => `<FEFF${[...text].map((c) => c.charCodeAt(0).toString(16).padStart(4, '0')).join('')}>`;
  const boxes = answers.map(({ value, drawn }, k) => {
    const [x, y] = [40 + (k % 4) * 130, 790 - Math.floor(k / 4) * 26];
    let picture = '';
    if (drawn !== undefined) {
      const words = `/Tx BMC q BT /Helv 10 Tf 0 g 2 6 Td (${drawn}) Tj ET Q EMC`;
      objects.push(`<< /Type /XObject /Subtype /Form /BBox [0 0 120 20] /Resources << /Font << /Helv 5 0 R >> >> /Length ${words.length} >>\nstream\n${words}\nendstream`);
      picture = `/AP << /N ${objects.length} 0 R >>`;
    }
    objects.push(
      `<< /Type /Annot /Subtype /Widget /FT /Tx /T (f${k}) /F 4 /P 3 0 R /DA (/Helv 10 Tf 0 g) /Rect [${x} ${y} ${x + 120} ${y + 20}] ${value ? `/V ${utf16(value)}` : ''} ${picture} >>`,
    );
    return `${objects.length} 0 R`;
  });
  objects[2] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Annots [${boxes.join(' ')}] >>`;
  objects[3] = `<< /Fields [${boxes.join(' ')}] /DA (/Helv 0 Tf 0 g) /DR << /Font << /Helv 5 0 R >> >> /NeedAppearances true >>`;
  let file = '%PDF-1.7\n';
  const places = objects.map((object, k) => {
    const at = file.length;
    file += `${k + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(at).padStart(10, '0')} 00000 n \n`;
  });
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${places.join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${file.length}\n%%EOF\n`;
  const path = test.info().outputPath('form.pdf');
  writeFileSync(path, file, 'latin1');
  return path;
}

const field = (page: Page, name: string) => page.locator('embedpdf-container').locator(`input[name="${name}"]`);

async function save(page: Page): Promise<string> {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('toolbar').getByRole('button', { name: 'Save' }).click(),
  ]);
  const path = test.info().outputPath(download.suggestedFilename());
  await download.saveAs(path);
  return readable(readFileSync(path));
}

test.describe('A form that asks for its answers to be drawn anew', () => {
  test('shows what is typed at once, however many Arabic answers it holds, and keeps its wish', async ({ page, stayLocal: _ }) => {
    const answers = Array.from({ length: 80 }, (_answer, k) => (k === 0 ? {} : { value: 'محمد علي' }));
    await page.goto('/');
    await openPdf(page, formOf(answers));
    await chooseTool(page, 'Fill & sign');
    const first = field(page, 'f0');
    await first.click();
    await page.keyboard.type('Riyadh 12', { delay: 40 });
    await page.keyboard.press('Tab');
    // It took 5.8 s on this machine: at every letter all 79 were drawn, twice.
    await expect(first).toHaveValue('Riyadh 12', { timeout: 2_000 });
    await expect(field(page, 'f5')).toHaveValue('محمد علي');

    const saved = await save(page);
    expect(saved).toContain('(Riyadh 12)');
    expect(saved).toMatch(/\/NeedAppearances true/);
    expect(saved).not.toContain('ZoodAppearances');
  });

  test('shows the answers it holds, not the ones it was last drawn with', async ({ page, stayLocal: _ }) => {
    const answers = [{}, { value: 'New answer', drawn: 'Old answer' }, { value: 'Drawn', drawn: 'Drawn' }];
    await page.goto('/');
    await openPdf(page, formOf(answers));
    await chooseTool(page, 'Fill & sign');
    await field(page, 'f0').click();
    await page.keyboard.type('Here');
    await page.keyboard.press('Tab');
    await expect(field(page, 'f0')).toHaveValue('Here');
    const saved = await save(page);
    expect(saved).toContain('(New answer) Tj');
    // The one that was right is as its maker drew it.
    expect(saved.match(/\(Drawn\) Tj/g)).toHaveLength(1);
  });
});
