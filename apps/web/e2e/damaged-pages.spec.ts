import { writeFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import type { Page, TestInfo } from '@playwright/test';
import { chooseTool, embedDocument, openPdf, pendingRedactions, test } from './helpers';
import { pagesOf } from './pdfBytes';

/**
 * Files another program wrote badly: the screen shows all four pages, and the
 * tools worked on a file with the second one blank, or missing, so Delete took
 * the page after the one asked for (bug list, L1 and L2). Every kind of damage
 * goes through every tool in packages/core/warraq-core/tests/damaged_pages.rs;
 * here one of each goes through the real screen.
 */
interface Damage {
  length: string;
  page: string;
  /** How far off every place in the file's own index is. */
  off?: number;
  /** What page 2 lists as its contents, before the content itself. */
  extra?: string;
  /** With a text field on page 1 and a title, for the tools that take those away. */
  form?: boolean;
}

const DAMAGE: Record<string, Damage> = {
  'a page with no length written': { length: '', page: '/Type /Page' },
  'a page that does not say it is one': { length: '/Length 44', page: '' },
  'a page holding a number too long to read': {
    length: '/Length 44',
    page: '/Type /Page /StructParents 99999999999999999999999',
  },
  'a file whose index names the wrong places': { length: '/Length 44', page: '/Type /Page', off: 7 },
  'a page whose contents list names something missing': { length: '/Length 44', page: '/Type /Page', extra: '99 0 R null ' },
};

const words = (n: number) => `Sheet${n} words`;

function damaged(testInfo: TestInfo, { length, page, off = 0, extra, form }: Damage): string {
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R ${form ? '/AcroForm << /Fields [12 0 R] >>' : ''} >>`,
    '<< /Type /Pages /Count 4 /Kids [4 0 R 6 0 R 8 0 R 10 0 R] >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  ];
  for (const n of [1, 2, 3, 4]) {
    const kind = n === 2 ? page : '/Type /Page';
    const content = `BT /F1 24 Tf 60 700 Td (${words(n)}) Tj ET\n`;
    expect(content).toHaveLength(44);
    objects.push(
      `<< ${kind} /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${n === 2 && extra ? `[${extra}${3 + 2 * n} 0 R]` : `${3 + 2 * n} 0 R`} ${form && n === 1 ? '/Annots [12 0 R]' : ''} /Resources << /Font << /F1 3 0 R >> >> >>`,
      `<< ${n === 2 ? length : '/Length 44'} >>\nstream\n${content}endstream`,
    );
  }
  if (form) {
    objects.push(
      '<< /Type /Annot /Subtype /Widget /FT /Tx /T (name) /V (Typed) /F 4 /Rect [60 600 260 630] /P 4 0 R /DA (/Helv 12 Tf 0 g) >>',
      '<< /Title (A title to take out) >>',
    );
  }
  let file = '%PDF-1.7\n';
  let table = '0000000000 65535 f \n';
  objects.forEach((object, i) => {
    table += `${String(file.length + off).padStart(10, '0')} 00000 n \n`;
    file += `${i + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = file.length;
  file += `xref\n0 ${objects.length + 1}\n${table}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R ${form ? '/Info 13 0 R' : ''} >>\nstartxref\n${xref}\n%%EOF\n`;
  const path = testInfo.outputPath('damaged.pdf');
  writeFileSync(path, file, 'latin1');
  return path;
}

/** Which of the four pages the saved file holds, in order; 0 for one without its words. */
async function savedPages(page: Page, testInfo: TestInfo): Promise<number[]> {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('toolbar').getByRole('button', { name: 'Save' }).click(),
  ]);
  const path = testInfo.outputPath('saved.pdf');
  await download.saveAs(path);
  const pages = await pagesOf(path);
  return pages.map(({ text }) => [1, 2, 3, 4].find((n) => text.includes(words(n))) ?? 0);
}

for (const [name, damage] of Object.entries(DAMAGE)) {
  test.describe(name, () => {
    test('Delete takes away the page that was picked', async ({ page, stayLocal: _ }, testInfo) => {
      await page.goto('/');
      await openPdf(page, damaged(testInfo, damage));
      expect((await embedDocument(page)).pages).toBe(4);
      await chooseTool(page, 'Organize pages');
      const tiles = page.getByRole('listbox', { name: 'Pages' }).getByRole('option');
      await expect(tiles).toHaveCount(4);
      await tiles.nth(2).click();
      await page.locator('.pane-end').getByRole('button', { name: 'Delete', exact: true }).click();
      await expect(tiles).toHaveCount(3);
      expect(await savedPages(page, testInfo)).toEqual([1, 2, 4]);
    });

    test('Redact takes the words out of the page they are on, and no other', async ({ page, stayLocal: _ }, testInfo) => {
      await page.goto('/');
      await openPdf(page, damaged(testInfo, damage));
      await chooseTool(page, 'Redact');
      const panel = page.locator('.pane-end');
      await panel.getByLabel('Words to find').fill(words(3));
      await panel.getByRole('button', { name: 'Find', exact: true }).click();
      await expect(panel.getByText('Found: 1', { exact: true })).toBeVisible();
      await panel.getByRole('button', { name: 'Mark selected (1)' }).click();
      await expect.poll(() => pendingRedactions(page)).toBe(1);
      await panel.getByRole('button', { name: 'Apply redactions', exact: true }).click();
      await expect.poll(() => pendingRedactions(page)).toBe(0);
      expect(await savedPages(page, testInfo)).toEqual([1, 2, 0, 4]);
    });
  });
}

/**
 * Both wrote a file with no pages at all and said they were done, when the
 * file's index named the wrong places (bug list, L34).
 */
test.describe('with an index that names the wrong places', () => {
  const file = (testInfo: TestInfo) => damaged(testInfo, { length: '/Length 44', page: '/Type /Page', off: 7, form: true });

  test('Flatten form keeps every page', async ({ page, stayLocal: _ }, testInfo) => {
    await page.goto('/');
    await openPdf(page, file(testInfo));
    await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Flatten form' }).click();
    await expect(page.locator('.toast')).toContainText('The form was flattened');
    expect((await embedDocument(page)).pages).toBe(4);
    expect(await savedPages(page, testInfo)).toEqual([1, 2, 3, 4]);
  });

  test('Remove hidden information keeps every page', async ({ page, stayLocal: _ }, testInfo) => {
    await page.goto('/');
    await openPdf(page, file(testInfo));
    await chooseTool(page, 'Redact');
    const panel = page.locator('.pane-end');
    await panel.getByRole('button', { name: 'Check the file' }).click();
    await expect(panel.getByLabel('Document properties and metadata', { exact: false })).toBeVisible();
    await panel.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(panel.getByText('Removed. The file was written anew')).toBeVisible();
    expect(await savedPages(page, testInfo)).toEqual([1, 2, 3, 4]);
  });
});
