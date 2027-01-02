import { readFileSync, writeFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import type { Page, TestInfo } from '@playwright/test';
import { chooseTool, embedPage, openPdf, pageBox, showWholePage, test } from './helpers';

/**
 * The small pages at the side show what is on the page: its comments, the
 * answers of its form and a signature too. They showed the bare page, whatever
 * had been put on it (L175, 2027-01-02).
 */

/**
 * Six pages of 300 by 400 points: page 1 with a form and comments, page 6, far
 * below the screen, with what holds no picture, and between them one line each.
 */
function filled(testInfo: TestInfo): string {
  const picture = (draws: string, box: string) => `<< /Type /XObject /Subtype /Form /BBox [${box}] /Resources << /Font << /Helv 5 0 R >> >> /Length ${draws.length} >>\nstream\n${draws}\nendstream`;
  const line = 'BT /Helv 30 Tf 20 350 Td (Employee) Tj ET';
  const plain = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Contents 6 0 R /Resources << /Font << /Helv 5 0 R >> >> >>';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [8 0 R 9 0 R 10 0 R 15 0 R] /DA (/Helv 30 Tf 0 g) /DR << /Font << /Helv 5 0 R >> >> >> >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R 17 0 R 18 0 R 19 0 R 14 0 R] /Count 6 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Annots [8 0 R 9 0 R 10 0 R 11 0 R 12 0 R] /Contents 6 0 R /Resources << /Font << /Helv 5 0 R >> >> >>',
    plain,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    `<< /Length ${line.length} >>\nstream\n${line}\nendstream`,
    picture('/Tx BMC 0.2 g 0 0 260 40 re f EMC', '0 0 260 40'),
    // An answer with its picture, bars as a barcode's, one without, and an empty one to type into.
    '<< /Type /Annot /Subtype /Widget /F 4 /FT /Tx /T (name) /V (Khalid Saleh) /DA (/Helv 30 Tf 0 g) /Rect [20 290 280 330] /AP << /N 7 0 R >> >>',
    '<< /Type /Annot /Subtype /Widget /F 4 /FT /Tx /T (city) /V (Riyadh) /DA (/Helv 30 Tf 0 g) /Rect [20 240 280 280] >>',
    '<< /Type /Annot /Subtype /Widget /F 4 /FT /Tx /T (team) /DA (/Helv 30 Tf 0 g) /Rect [20 190 280 230] >>',
    // A box drawn round something, with its picture, and a highlight without.
    '<< /Type /Annot /Subtype /Square /F 4 /C [1 0 0] /Rect [20 100 120 160] /AP << /N 13 0 R >> >>',
    '<< /Type /Annot /Subtype /Highlight /F 4 /C [1 0 0] /Rect [180 100 280 160] /QuadPoints [180 160 280 160 180 100 280 100] >>',
    picture('1 0 0 rg 0 0 100 60 re f', '0 0 100 60'),
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Annots [15 0 R 16 0 R] /Contents 6 0 R /Resources << /Font << /Helv 5 0 R >> >> >>',
    '<< /Type /Annot /Subtype /Widget /F 4 /FT /Tx /T (branch) /V (Jeddah) /DA (/Helv 30 Tf 0 g) /Rect [20 240 280 280] >>',
    '<< /Type /Annot /Subtype /Highlight /F 4 /C [1 0 0] /Rect [180 100 280 160] /QuadPoints [180 160 280 160 180 100 280 100] >>',
    plain,
    plain,
    plain,
  ];
  let file = '%PDF-1.7\n';
  const places = objects.map((object, i) => {
    const at = file.length;
    file += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(at).padStart(10, '0')} 00000 n \n`;
  });
  const index = file.length;
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${places.join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${index}\n%%EOF\n`;
  const path = testInfo.outputPath('filled.pdf');
  writeFileSync(path, file, 'latin1');
  return path;
}

const PARTS = {
  words: [20, 340, 280, 380],
  name: [20, 290, 280, 330],
  city: [20, 240, 280, 280],
  team: [20, 190, 280, 230],
  box: [20, 100, 120, 160],
  highlight: [180, 100, 280, 160],
  below: [20, 20, 280, 90],
} as const;
type Found = Record<keyof typeof PARTS, number>;

/** How much of each part of small page `n` is not paper, in hundredths; null before its picture is there. */
const smallPage = (page: Page, n: number): Promise<Found | null> =>
  page.evaluate(
    ([wanted, parts]) => {
      const root = document.querySelector('embedpdf-container')?.shadowRoot;
      const label = [...(root?.querySelectorAll('span') ?? [])].find(
        (span) => span.textContent?.trim() === String(wanted) && span.parentElement?.previousElementSibling?.querySelector('img'),
      );
      const picture = label?.parentElement?.previousElementSibling?.querySelector('img');
      if (!picture?.complete || !picture.naturalWidth) return null;
      const canvas = new OffscreenCanvas(picture.naturalWidth, picture.naturalHeight);
      const context = canvas.getContext('2d')!;
      context.drawImage(picture, 0, 0);
      const scale = canvas.width / 300;
      const share = ([x0, y0, x1, y1]: readonly number[]) => {
        const { data } = context.getImageData(x0! * scale, (400 - y1!) * scale, (x1! - x0!) * scale, (y1! - y0!) * scale);
        let inked = 0;
        for (let i = 0; i < data.length; i += 4) if (Math.min(data[i]!, data[i + 1]!, data[i + 2]!) < 140) inked += 1;
        return Math.round((400 * inked) / data.length);
      };
      return Object.fromEntries(Object.entries(parts).map(([name, part]) => [name, share(part)])) as never;
    },
    [n, PARTS] as const,
  );

const open = async (page: Page, testInfo: TestInfo) => {
  await page.addInitScript(() => localStorage.setItem('warraq.preferences', JSON.stringify({ lang: 'en', tourSeen: true })));
  await page.goto('/');
  await openPdf(page, filled(testInfo));
  await expect.poll(async () => (await smallPage(page, 1))?.words ?? 0).toBeGreaterThan(3);
};

test.describe('the small pages at the side', () => {
  test('show the comments and the answers a file came with', async ({ page, stayLocal: _ }, testInfo) => {
    await open(page, testInfo);
    // The picture the wait ended with: the next moment another may be on its way.
    let found!: Found;
    await expect.poll(async () => (found = (await smallPage(page, 1)) ?? found)?.box).toBeGreaterThan(90);
    expect.soft(found.highlight).toBeGreaterThan(90);
    // Its own picture, and not its words over it.
    expect.soft(found.name).toBeGreaterThan(90);
    expect.soft(found.city).toBeGreaterThan(2);
    // No field is tinted, as it is not on the page.
    expect.soft(found.team).toBe(0);
    expect.soft(found.below).toBe(0);
    expect.soft(await smallPage(page, 2)).toMatchObject({ name: 0, city: 0, team: 0, box: 0, highlight: 0 });
  });

  test('follow what is typed into a field, and what is undone', async ({ page, stayLocal: _ }, testInfo) => {
    await open(page, testInfo);
    await chooseTool(page, 'Fill & sign');
    const viewer = page.locator('embedpdf-container');
    await viewer.locator('input[name="team"]').click();
    await page.keyboard.type('Purchasing');
    await expect.poll(async () => (await smallPage(page, 1))?.team).toBeGreaterThan(3);
    await page.mouse.click(5, 500);
    // One step for each letter.
    const answer = viewer.locator('input[name="team"]');
    while (await answer.inputValue()) {
      const held = await answer.inputValue();
      await viewer.getByRole('button', { name: 'Undo' }).click();
      await expect(answer).not.toHaveValue(held);
    }
    await expect.poll(async () => (await smallPage(page, 1))?.team).toBe(0);
  });

  // PDFium gives what holds no picture one while it draws: that must never be
  // in the file the person saves.
  test('are drawn without a change to the file', async ({ page, stayLocal: _ }, testInfo) => {
    await open(page, testInfo);
    await expect.poll(async () => (await smallPage(page, 6))?.city).toBeGreaterThan(2);
    expect((await smallPage(page, 6))!.highlight).toBeGreaterThan(90);
    await chooseTool(page, 'Fill & sign');
    await page.locator('embedpdf-container').locator('input[name="team"]').click();
    await page.keyboard.type('Purchasing');
    await expect.poll(async () => (await smallPage(page, 1))?.team).toBeGreaterThan(3);
    const save = page.getByRole('toolbar').getByRole('button', { name: 'Save', exact: true });
    const [download] = await Promise.all([page.waitForEvent('download'), save.click()]);
    const before = readFileSync(testInfo.outputPath('filled.pdf'));
    const saved = readFileSync(await download.path());
    expect(saved.subarray(0, before.length).equals(before)).toBe(true);
    const added = [...saved.subarray(before.length).toString('latin1').matchAll(/(?:^|\s)(\d+) 0 obj\b/g)].map(([, n]) => Number(n));
    expect(added).toContain(10);
    // The highlights without a picture, and everything else, as they were. The
    // two answers without one (9, 15) get theirs as the viewer reads the file,
    // and did before the small pages showed them.
    expect(added.filter((n) => n <= 19 && ![9, 10, 15].includes(n))).toEqual([]);
  });

  test('follow a comment as it is made and deleted, on its own page', async ({ page, stayLocal: _ }, testInfo) => {
    await open(page, testInfo);
    await showWholePage(page);
    expect(await embedPage(page)).toBe(1);
    const sheet = await pageBox(page);
    const at = (x: number, y: number) => [sheet.x + (x / 300) * sheet.width, sheet.y + ((400 - y) / 400) * sheet.height] as const;
    // The line of words, selected by dragging over it, and highlighted from the menu beside it.
    await page.mouse.move(...at(22, 360));
    await page.mouse.down();
    await page.mouse.move(...at(150, 360), { steps: 10 });
    await page.mouse.up();
    const before = (await smallPage(page, 1))!.words;
    const viewer = page.locator('embedpdf-container');
    await viewer.getByRole('button', { name: 'Highlight', exact: true }).last().click();
    await expect.poll(async () => (await smallPage(page, 1))?.words).toBeGreaterThan(before + 10);
    expect((await smallPage(page, 2))?.words).toBeLessThanOrEqual(before);
    await viewer.getByRole('button', { name: 'Undo' }).click();
    await expect.poll(async () => (await smallPage(page, 1))?.words).toBe(before);
  });
});
