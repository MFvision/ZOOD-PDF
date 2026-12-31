import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { corpus, openPdf, test } from './helpers';

/**
 * Present mode (packages/ui/src/remote/PresentMode.tsx): the open PDF full
 * screen, a page at a time, turned by the keyboard or a presenter's clicker.
 * The phone remote drives the same mode on the desktop; here it is the PC's
 * own keys.
 */

const THREE_PAGES = corpus('generated/chrome-notonaskh-justified-3pages.pdf');

test('Present shows the page full screen, turns with the keys, blacks out, and ends with Esc', async ({ page, stayLocal: _ }) => {
  await page.goto('/');
  await openPdf(page, THREE_PAGES);
  await page.getByRole('toolbar').getByRole('button', { name: 'Present', exact: true }).click();

  const present = page.getByRole('dialog', { name: 'Present mode' });
  await expect(present).toBeVisible();
  await expect(present.getByText('Page 1 of 3')).toBeVisible();
  // The page is drawn, not left blank.
  await expect(present.locator('canvas.present-canvas')).toBeVisible();

  await page.keyboard.press('ArrowRight');
  await expect(present.getByText('Page 2 of 3')).toBeVisible();
  // A clicker sends Page Down.
  await page.keyboard.press('PageDown');
  await expect(present.getByText('Page 3 of 3')).toBeVisible();
  await expect(present.getByRole('button', { name: 'Next page' })).toBeDisabled();
  await page.keyboard.press('Home');
  await expect(present.getByText('Page 1 of 3')).toBeVisible();

  await page.keyboard.press('b');
  await expect(present.getByLabel('The screen is black')).toBeVisible();
  await page.keyboard.press('b');
  await expect(present.getByLabel('The screen is black')).toBeHidden();

  await present.getByRole('button', { name: 'Next page' }).click();
  await expect(present.getByText('Page 2 of 3')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(present).toBeHidden();
  // The editor is left on the page the presentation ended on.
  await expect(page.getByRole('textbox', { name: 'Current page' })).toHaveValue('2');
});

/**
 * Slides as AI tools make them: HTML with colour gradients, shadows and glass
 * cards, printed to PDF by Chrome. The engine takes seconds over a page of
 * these, where a plain page takes milliseconds.
 *
 * The owner pressed Present on such files, on the PC and from the phone, and
 * got a black screen he could do nothing about (2026-12-31): the page was
 * drawn anew for every size the window passed through on its way to full
 * screen, and nothing was shown until the last of them was done.
 */
const AI_SLIDES = fileURLToPath(new URL('../../../tests/fixtures/present/ai-slides.pdf', import.meta.url));

/** The share of the presented page that is not black, or 0 while nothing is shown. */
const lit = (page: Page) =>
  page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('.present-canvas');
    if (!canvas || canvas.width === 0 || getComputedStyle(canvas).visibility !== 'visible' || document.querySelector('.present-black')) return 0;
    const small = document.createElement('canvas');
    small.width = 64;
    small.height = 36;
    const context = small.getContext('2d');
    if (!context) return 0;
    context.drawImage(canvas, 0, 0, 64, 36);
    const { data } = context.getImageData(0, 0, 64, 36);
    let bright = 0;
    for (let i = 0; i < data.length; i += 4) if ((data[i] ?? 0) + (data[i + 1] ?? 0) + (data[i + 2] ?? 0) > 40) bright += 1;
    return bright / (64 * 36);
  });
/** The third slide is the brown one: which page is on the screen, not only that one is. */
const showsThird = (page: Page) =>
  page.locator('canvas.present-canvas').evaluate((canvas) => {
    const [red = 0, , blue = 0] = (canvas as HTMLCanvasElement).getContext('2d')?.getImageData(5, 5, 1, 1).data ?? [];
    return red > blue + 40;
  });
const drawnWidth = (page: Page) => page.locator('canvas.present-canvas').evaluate((canvas) => (canvas as HTMLCanvasElement).width);

/** The window on its way to full screen, in steps, as Windows and macOS animate it. */
async function growToFullScreen(page: Page) {
  for (let step = 1; step <= 8; step += 1) {
    await page.setViewportSize({ width: 1280 + step * 80, height: 800 + step * 35 });
    await page.waitForTimeout(40);
  }
}

test.describe('slides made by an AI tool, on a screen at 200%', () => {
  test.use({ deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });

  test('Present shows them at once, sharpens them, and the black screen goes both ways', async ({ page, stayLocal: _ }) => {
    await page.goto('/');
    await openPdf(page, AI_SLIDES);
    await page.getByRole('toolbar').getByRole('button', { name: 'Present', exact: true }).click();
    await growToFullScreen(page);
    // It was 32 seconds of black here. Generous, for a busy machine.
    await expect.poll(() => lit(page), { timeout: 6_000 }).toBeGreaterThan(0.5);
    // Then sharp: as many pixels as the screen has.
    await expect.poll(() => drawnWidth(page), { timeout: 40_000 }).toBeGreaterThan(3700);

    // The next page is there as soon as it is turned to, and lit.
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('dialog', { name: 'Present mode' }).getByText('Page 3 of 3')).toBeVisible();
    await expect.poll(() => lit(page), { timeout: 6_000 }).toBeGreaterThan(0.5);

    await expect.poll(() => showsThird(page), { timeout: 6_000 }).toBe(true);

    await page.keyboard.press('b');
    await expect.poll(() => lit(page)).toBe(0);
    await page.keyboard.press('b');
    await expect.poll(() => lit(page), { timeout: 2_000 }).toBeGreaterThan(0.5);
  });

  test('from the phone too, while the phone asks for pictures of its own', async ({ page, stayLocal: _ }) => {
    const path = 'C:\\Users\\me\\Documents\\slides.pdf';
    await desktopWithPhone(page, path, readFileSync(AI_SLIDES).toString('base64'));
    await expect(page.getByRole('toolbar').getByRole('button', { name: 'Present', exact: true })).toBeVisible();
    // The phone's page and its strip, asked for as it joins, then Present.
    for (const width of [900, 180]) for (const at of [1, 2, 3]) await fromPhone(page, { t: 'picture', page: at, width });
    await fromPhone(page, { t: 'present', on: true });
    await growToFullScreen(page);
    await expect.poll(() => lit(page), { timeout: 8_000 }).toBeGreaterThan(0.5);

    await fromPhone(page, { t: 'black', on: true });
    await expect.poll(() => lit(page)).toBe(0);
    await fromPhone(page, { t: 'black', on: false });
    await expect.poll(() => lit(page), { timeout: 2_000 }).toBeGreaterThan(0.5);
    await fromPhone(page, { t: 'go', page: 3 });
    await expect(page.getByRole('dialog', { name: 'Present mode' }).getByText('Page 3 of 3')).toBeVisible();
    await expect.poll(() => lit(page), { timeout: 8_000 }).toBeGreaterThan(0.5);
    await expect.poll(() => showsThird(page), { timeout: 8_000 }).toBe(true);
    // The phone still gets every picture it asked for.
    await expect.poll(() => page.evaluate(() => (window as unknown as { __pictures: string[] }).__pictures.length), { timeout: 40_000 }).toBe(6);
    await fromPhone(page, { t: 'present', on: false });
    await expect(page.getByRole('dialog', { name: 'Present mode' })).toBeHidden();
  });
});

test('a page that cannot be drawn says so on the screen, and the others still show', async ({ page, stayLocal: _ }) => {
  // The engine refuses to draw page 1, whatever the size.
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, message: { id?: number; kind?: string; index?: number }, ...rest: unknown[]) {
      if (message?.kind === 'render_page' && message.index === 0 && document.querySelector('.present')) {
        const data = { id: message.id, ok: false, error: { code: 'E_RENDER', message: 'E_RENDER: refused by the test' } };
        setTimeout(() => this.dispatchEvent(new MessageEvent('message', { data })), 0);
        return;
      }
      (post as (...all: unknown[]) => void).call(this, message, ...rest);
    } as typeof post;
  });
  await page.goto('/');
  await openPdf(page, THREE_PAGES);
  await page.getByRole('toolbar').getByRole('button', { name: 'Present', exact: true }).click();
  await expect(page.getByText('This page could not be shown.')).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByText('This page could not be shown.')).toBeHidden();
  await expect.poll(() => lit(page)).toBeGreaterThan(0.5);
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByText('This page could not be shown.')).toBeVisible();
});

const fromPhone = (page: Page, message: unknown) =>
  page.evaluate((said) => (window as unknown as { __phone: (message: unknown) => void }).__phone(said), message);

/**
 * The desktop app with a phone joined and `path` opened from outside, played
 * by a stand-in for the host as in `open-from-outside.spec.ts`. The engine is
 * the real one.
 */
async function desktopWithPhone(page: Page, path: string, file: string) {
  await page.addInitScript(
    (given) => {
      const callbacks = new Map<number, (payload: unknown) => void>();
      const listening = new Map<string, number>();
      let next = 1;
      const waiting = [{ path: given.path, tool: null }];
      const pictures: string[] = [];
      const status = { running: true, url: null, qr: null, codeUntil: null, address: null, phones: [{ peer: 1, device: 'd', name: 'Phone' }], remembered: [], pcControl: false, pcControlAvailable: true, clipboard: false, clipboardAvailable: true, keepReady: false, waiting: 0, pcPairing: false, codeUsed: true };
      const stub = {
        metadata: { currentWindow: { label: 'main' } },
        transformCallback: (callback: (payload: unknown) => void) => {
          callbacks.set(next, callback);
          return next++;
        },
        unregisterCallback: (id: number) => callbacks.delete(id),
        invoke: (cmd: string, args: { event?: string; handler?: number; message?: { t: string; page: number; width: number } }) => {
          switch (cmd) {
            case 'open_requests':
              return Promise.resolve(waiting.splice(0));
            case 'read_file_bytes':
              return Promise.resolve(Uint8Array.from(atob(given.file), (c) => c.charCodeAt(0)).buffer);
            case 'remote_status':
              return Promise.resolve(status);
            case 'remote_fullscreen':
              return Promise.resolve(true);
            case 'remote_send':
              if (args.message?.t === 'picture') pictures.push(`${args.message.page}:${args.message.width}`);
              return Promise.resolve(null);
            case 'plugin:event|listen':
              listening.set(args.event ?? '', args.handler ?? 0);
              return Promise.resolve(next++);
            case 'session_load':
            case 'session_save':
            case 'plugin:event|unlisten':
              return Promise.resolve(null);
            default:
              return Promise.reject(new Error(`not played by this stand-in: ${cmd}`));
          }
        },
      };
      let shown = false;
      window.Worker = new Proxy(window.Worker, {
        construct(target, parameters) {
          const made = Reflect.construct(target, parameters) as Worker;
          shown = true;
          return made;
        },
      });
      Object.defineProperty(window, '__TAURI_INTERNALS__', { get: () => (shown ? stub : undefined), configurable: true });
      const w = window as unknown as Record<string, unknown>;
      w.__pictures = pictures;
      w.__phone = (message: unknown) => {
        const event = 'warraq://remote-message';
        callbacks.get(listening.get(event) ?? 0)?.({ event, payload: { peer: 1, message } });
      };
    },
    { path, file },
  );
  await page.goto('/');
}
