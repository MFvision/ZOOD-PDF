import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { test } from './helpers';
import { ENGLISH, pane, start, tool } from './markProof';

/**
 * A switched-off button can still be read: its words say what the person is
 * about to be able to do. A panel's main button kept its full colour with
 * faint grey words on it (row L4 of the bug list, 2026-12-31), as good as
 * blank in most of the looks.
 *
 * Measured on the real buttons of tools with nothing to work on yet, in every look,
 * light and dark: the colour of the words against what is behind them.
 */

const LOOKS = ['glass', 'zood', 'workbench', 'concept', 'mono', 'lantern', 'garden', 'silver', 'amethyst', 'walnut', 'latte', 'terra', 'atlas'] as const;
/** What the eye needs for words this size; an accessibility rule asks 3 of large ones, and none of a button that is off. */
const LEAST = 3.5;

/** Every switched-off button with words in the pane, with its contrast, and whether it is a main one. */
const offButtons = (page: Page) =>
  pane(page).evaluate((root) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ink = canvas.getContext('2d', { willReadFrequently: true })!;
    type Rgb = [number, number, number];
    /** `colour` laid over `under`, whatever way the colour is written. */
    const over = (colour: string, under: Rgb, opacity = 1): Rgb => {
      ink.globalAlpha = 1;
      ink.fillStyle = `rgb(${under.join(' ')})`;
      ink.fillRect(0, 0, 1, 1);
      ink.globalAlpha = opacity;
      ink.fillStyle = colour;
      ink.fillRect(0, 0, 1, 1);
      return [...ink.getImageData(0, 0, 1, 1).data.slice(0, 3)] as Rgb;
    };
    const light = ([r, g, b]: Rgb) => {
      const [x, y, z] = [r, g, b].map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)) as Rgb;
      return 0.2126 * x + 0.7152 * y + 0.0722 * z;
    };
    const behind = (element: Element | null): Rgb => {
      if (!element) return getComputedStyle(document.documentElement).colorScheme.includes('dark') ? [0, 0, 0] : [255, 255, 255];
      return over(getComputedStyle(element).backgroundColor, behind(element.parentElement));
    };
    return [...root.querySelectorAll<HTMLButtonElement>('button:disabled')]
      .filter((button) => button.offsetParent && button.textContent?.trim())
      .map((button) => {
        const style = getComputedStyle(button);
        const under = behind(button.parentElement);
        const opacity = Number(style.opacity);
        const face = over(style.backgroundColor, under, opacity);
        const words = over(style.color, face, opacity);
        const [a, b] = [light(words), light(face)];
        return {
          name: button.textContent!.trim(),
          main: button.classList.contains('icon-btn-primary'),
          contrast: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05),
        };
      });
  });

test('a switched-off button can be read, in every look, light and dark', async ({ page, stayLocal: _ }) => {
  await start(page, 'en', ENGLISH);
  const faint: string[] = [];
  let main = 0;
  for (const card of ['tool.compare', 'tool.certificates', 'tool.ai']) {
    await tool(page, 'en', card);
    await expect.poll(async () => (await offButtons(page)).length).toBeGreaterThan(0);
    for (const look of LOOKS) {
      for (const side of ['light', 'dark']) {
        await page.evaluate(
          ([l, s]) => {
            document.documentElement.dataset.theme = s;
            if (l === 'glass') delete document.documentElement.dataset.look;
            else document.documentElement.dataset.look = l;
            // Colours that glide to their new value are read at the end of the way.
            document.getAnimations().forEach((animation) => animation.finish());
          },
          [look, side] as const,
        );
        for (const button of await offButtons(page)) {
          if (button.main) main++;
          if (button.contrast < LEAST) faint.push(`${look} ${side}: "${button.name}" ${button.contrast.toFixed(2)}`);
        }
      }
    }
  }
  expect(main, 'a main button was among them').toBeGreaterThan(0);
  expect(faint).toEqual([]);
});
