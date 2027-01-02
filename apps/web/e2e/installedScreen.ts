import { writeFileSync } from 'node:fs';
import type { Locator, Page } from '@playwright/test';

/**
 * A window on a real screen, told over its DevTools link to be 1400 by 1000
 * and as fine as that screen (or as a spec asks: `dots` for each point).
 *
 * Four things are another way there than in the browser Playwright starts
 * itself. Each made specs fail on a screen at 175 % that had found nothing.
 */
export async function onRealScreen(page: Page, dots: number): Promise<void> {
  const view = await page.context().newCDPSession(page);

  // 1. With a size of its own Playwright draws at 100 %, and then the specs
  // "at 200%", and all of them on a screen at 175 %, were at 100 %.
  const resize = page.setViewportSize.bind(page);
  page.setViewportSize = async (size) => {
    await resize(size);
    await view.send('Emulation.setDeviceMetricsOverride', { ...size, deviceScaleFactor: dots, mobile: false });
  };
  await page.setViewportSize({ width: 1400, height: 1000 });
  const drawn = await page.evaluate(() => devicePixelRatio);
  // Windows says 2.0000001 for 2.
  if (Math.abs(drawn - dots) > 0.001) throw new Error(`the app is drawn at ${drawn * 100} %, not at ${dots * 100} %`);

  // 2. The screen's own mouse lies somewhere over the window, with no button
  // down, and the system says so again whenever the page changes under it. In
  // the middle of a spec's drag that is a button let go where nobody heard it.
  // A person has one mouse.
  await page.addInitScript(() => {
    let down = false;
    for (const kind of ['pointerdown', 'pointerup', 'pointercancel'] as const) {
      addEventListener(kind, (event) => event.isTrusted && event.pointerType === 'mouse' && (down = kind === 'pointerdown' || event.buttons > 0), true);
    }
    for (const kind of ['pointermove', 'mousemove'] as const) {
      addEventListener(kind, (event) => {
        const touch = event instanceof PointerEvent && event.pointerType !== 'mouse';
        if (down && event.isTrusted && !touch && event.buttons === 0) event.stopImmediatePropagation();
      }, true);
    }
  });
  if (Math.abs(dots - 1) < 0.001) return;

  // 3. Playwright's own pictures are taken at 100 %, after which the page
  // stays so. And one at a time: two at once come out a pixel off.
  let last: Promise<unknown> = Promise.resolve();
  page.screenshot = ({ clip, path, type = 'png', quality } = {}) => {
    const taken = last.then(async () => {
      const { data } = await view.send('Page.captureScreenshot', { format: type, quality, clip: clip && { ...clip, scale: 1 } });
      const picture = Buffer.from(data, 'base64');
      if (path) writeFileSync(path, picture);
      return picture;
    });
    last = taken.catch(() => undefined);
    return taken;
  };

  // 4. Asked to bring a spot of something large into view, the browser takes
  // the screen's scale off twice and scrolls too little: a click low on a
  // zoomed page had nothing under it. So the spot is brought there, and
  // clicked, by hand.
  const locator = Object.getPrototypeOf(page.locator('html')) as Locator;
  const click = locator.click;
  locator.click = async function (this: Locator, options = {}) {
    const { position, ...more } = options;
    if (!position || Object.keys(more).length > 0) return click.call(this, options);
    await this.waitFor();
    const spot = await this.evaluate(bringThere, position);
    await page.mouse.click(spot.x, spot.y);
  };
}

/** Scrolls what `node` is in until the spot `at` of it can be seen, and says where that is in the window. */
function bringThere(node: Element, at: { x: number; y: number }): { x: number; y: number } {
  for (let box = node.parentElement; box; box = box.parentElement) {
    const [spot, seen] = [node.getBoundingClientRect(), box.getBoundingClientRect()];
    const [x, y] = [spot.x + at.x, spot.y + at.y];
    const scrolls = (way: string) => way === 'auto' || way === 'scroll';
    const { overflowX, overflowY } = getComputedStyle(box);
    if (scrolls(overflowY) && (y < seen.top || y > seen.bottom)) box.scrollTop += y - (seen.top + seen.bottom) / 2;
    if (scrolls(overflowX) && (x < seen.left || x > seen.right)) box.scrollLeft += x - (seen.left + seen.right) / 2;
  }
  const { x, y } = node.getBoundingClientRect();
  const spot = { x: x + at.x, y: y + at.y };
  const hit = document.elementFromPoint(spot.x, spot.y);
  if (!hit || !node.contains(hit)) throw new Error(`something else lies there: ${hit?.className ?? 'nothing'}`);
  return spot;
}
