import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { base64, desktop, onDesk, sheets } from './desk';
import { chooseTool, test } from './helpers';

/**
 * The on-device model's download on the desktop, as the person sees it. It
 * takes minutes, so people do something else meanwhile: leaving the AI tool
 * used to leave the bar frozen on return, with a Stop that did nothing,
 * because the download was held by the panel that had been closed. And a
 * download that failed was told in the host's own words ("E_NET: io: failed
 * to lookup address information").
 */

const PATH = 'C:\\Users\\me\\Documents\\Talk.pdf';
const TOTAL = 1117e6;

interface Model {
  state: 'missing' | 'downloading' | 'ready';
  received: number;
  calls: string[];
  /** Ends the download that is under way. */
  end: (failure?: string) => void;
}

/** The host's half of the model: a download waits until the test ends it. */
async function open(page: Page, state: Model['state'] = 'missing', failure = '', tool = true): Promise<void> {
  await page.addInitScript(
    ({ state, failure, total }) => {
      let settle: { ok: (value: null) => void; no: (error: string) => void } | null = null;
      const model: Model = {
        state,
        received: 100e6,
        calls: [],
        end: (error) => {
          model.state = error === undefined ? 'ready' : 'missing';
          if (error === undefined) settle?.ok(null);
          else settle?.no(error);
          settle = null;
        },
      };
      Object.assign(window, {
        __model: model,
        __plays: {
          speech_engine: () => 'neural',
          speech_list_voices: () => [],
          speech_neural_voices: () => [{ id: 'supertonic-3', name: 'Supertonic 3', bytes: total, state: model.state, received: model.received, voices: [] }],
          speech_neural_download: () => {
            model.calls.push('download');
            model.state = 'downloading';
            return new Promise((ok, no) => (settle = { ok, no }));
          },
          speech_neural_cancel_download: () => {
            model.calls.push('stop');
            model.end('E_CANCELLED: the download was stopped');
            return null;
          },
          ai_memory_bytes: () => 8 * 1024 ** 3,
          ai_runtime: () => 'cpu',
          ai_struck: () => [],
          ai_model_status: () => ({ state: model.state, bytes: model.state === 'ready' ? total : 0, received: model.received, total }),
          ai_model_download: () => {
            model.calls.push('download');
            if (model.state === 'downloading') return Promise.reject('E_BUSY: this model is already being downloaded');
            if (failure) return Promise.reject(failure);
            model.state = 'downloading';
            return new Promise((ok, no) => (settle = { ok, no }));
          },
          ai_model_cancel_download: () => {
            model.calls.push('stop');
            model.end('E_CANCELLED: the download was stopped');
            return null;
          },
        },
      });
    },
    { state, failure, total: TOTAL },
  );
  await desktop(page, { files: { [PATH]: base64(sheets(1)) }, waiting: [PATH] });
  await expect(page.getByRole('textbox', { name: 'Current page' })).toBeVisible();
  if (tool) await chooseTool(page, 'AI');
}

const ai = (page: Page) => page.locator('.pane-end');
const downloadButton = (page: Page) => ai(page).getByRole('button', { name: /^Download the on-device model/ });
const stopButton = (page: Page) => ai(page).getByRole('button', { name: 'Stop the download' });
const calls = (page: Page) => page.evaluate(() => (window as unknown as { __model: Model }).__model.calls);
const end = (page: Page, failure?: string) => page.evaluate((error) => (window as unknown as { __model: Model }).__model.end(error), failure);
/**
 * The host says how much of the file has come: of the model the AI tool asks for on a computer with 8 GB (`defaultBrainFor`).
 * And it says the same when it is asked, which a download from elsewhere is once a second: still answering with the first
 * 100 MB, it took the number back before a busy computer had looked (2027-01-02).
 */
const comes = (page: Page, received: number) =>
  onDesk(
    page,
    (desk, got) => {
      (window as unknown as { __model: Model }).__model.received = got.received;
      desk.emit('warraq://ai-download', got);
    },
    { id: 'qwen3.5-2b', received, total: TOTAL },
  );
async function elsewhereAndBack(page: Page): Promise<void> {
  await chooseTool(page, 'Compress');
  await expect(downloadButton(page).or(stopButton(page))).toHaveCount(0);
  await chooseTool(page, 'AI');
}

test('the bar goes on after another tool was opened, and the model is ready at the end', async ({ page }) => {
  await open(page);
  await downloadButton(page).click();
  await comes(page, 300e6);
  await expect(ai(page)).toContainText('300 MB');
  await elsewhereAndBack(page);
  await expect(ai(page)).toContainText('300 MB');
  await comes(page, 700e6);
  await expect(ai(page)).toContainText('700 MB');
  await end(page);
  await expect(stopButton(page)).toHaveCount(0);
  await expect(downloadButton(page)).toHaveCount(0);
  expect(await calls(page)).toEqual(['download']);
});

test('Stop stops it after another tool was opened', async ({ page }) => {
  await open(page);
  await downloadButton(page).click();
  await comes(page, 300e6);
  await elsewhereAndBack(page);
  await stopButton(page).click();
  await expect(downloadButton(page)).toBeVisible();
  expect(await calls(page)).toEqual(['download', 'stop']);
  await expect(ai(page).getByRole('alert')).toHaveCount(0);
});

test('a download that ends while another tool is open is over on return', async ({ page }) => {
  await open(page);
  await downloadButton(page).click();
  await comes(page, 300e6);
  await chooseTool(page, 'Compress');
  await end(page);
  await chooseTool(page, 'AI');
  await expect(stopButton(page)).toHaveCount(0);
  await expect(downloadButton(page)).toHaveCount(0);
});

test('a download that fails while another tool is open is told on return', async ({ page }) => {
  await open(page);
  await downloadButton(page).click();
  await comes(page, 300e6);
  await chooseTool(page, 'Compress');
  await end(page, 'E_NET: the download stalled');
  await chooseTool(page, 'AI');
  await expect(ai(page).getByRole('alert')).toContainText('internet');
  await expect(downloadButton(page)).toBeVisible();
});

test('a download that another window began moves here too, ends here, and can be stopped here', async ({ page }) => {
  await open(page, 'downloading');
  await expect(ai(page)).toContainText('100 MB');
  await comes(page, 500e6);
  await expect(ai(page)).toContainText('500 MB');
  await stopButton(page).click();
  await expect(downloadButton(page)).toBeVisible();
  expect(await calls(page)).toEqual(['stop']);
});

test('a download that begins in another window while the tool is open is shown', async ({ page }) => {
  await open(page);
  await expect(downloadButton(page)).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as { __model: Model }).__model.state = 'downloading';
  });
  await comes(page, 500e6);
  await expect(ai(page)).toContainText('500 MB');
  await end(page);
  await expect(stopButton(page)).toHaveCount(0);
  await expect(downloadButton(page)).toHaveCount(0);
});

for (const [what, failure, said] of [
  ['no internet', 'E_NET: io: failed to lookup address information: Name or service not known', /internet/i],
  ['a damaged file', 'E_VERIFY: the download did not match the catalogue (size 200, sha256 aabbccddeeff…)', /damaged/i],
  ['a full disk on a Mac', 'E_IO: No space left on device (os error 28)', /space/i],
  ['a full disk on Windows', 'E_IO: There is not enough space on the disk. (os error 112)', /space/i],
  ['a folder that cannot be written', 'E_IO: C:\\Users\\me\\models: Access is denied. (os error 5)', /could not be saved/i],
  ['something unknown', 'E_WHAT: 0x80004005', /did not finish/i],
] as const)
  test(`${what} is told in plain words, with Download still there`, async ({ page }) => {
    await open(page, 'missing', failure);
    await downloadButton(page).click();
    const alert = ai(page).getByRole('alert');
    await expect(alert).toContainText(said);
    expect(await alert.innerText()).not.toMatch(/E_[A-Z]+|sha256|os error|lookup|0x|C:/);
    await expect(downloadButton(page)).toBeVisible();
  });

test("a natural voice's bar goes on, ends and stops after Settings was closed and opened again", async ({ page }) => {
  await open(page, 'missing', '', false);
  const settings = page.getByRole('dialog', { name: 'Settings' });
  const voices = settings.locator('.natural-voices');
  const show = async () => {
    await page.keyboard.press('Control+,');
    await settings.getByRole('tab', { name: 'AI', exact: true }).or(settings.getByRole('button', { name: 'AI', exact: true })).first().click();
    await expect(voices.last()).toBeVisible();
  };
  const bar = voices.last().getByRole('progressbar');
  const voiceComes = (received: number) => onDesk(page, (desk, got) => desk.emit('warraq://speech-download', got), { id: 'supertonic-3', received, total: TOTAL });
  await show();
  await voices.last().getByRole('button', { name: /^Download \(/ }).click();
  await voiceComes(TOTAL * 0.3);
  await expect(bar).toHaveAttribute('value', '0.3');
  await page.keyboard.press('Escape');
  await expect(settings).toHaveCount(0);
  await show();
  await voiceComes(TOTAL * 0.7);
  await expect(bar).toHaveAttribute('value', '0.7');
  await voices.last().getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(voices.last().getByRole('button', { name: /^Download \(/ })).toBeVisible();
  // Once more, to the end.
  await voices.last().getByRole('button', { name: /^Download \(/ }).click();
  await page.keyboard.press('Escape');
  await expect(settings).toHaveCount(0);
  await show();
  await end(page);
  await expect(voices.last().getByRole('button', { name: 'Delete' })).toBeVisible();
  expect(await calls(page)).toEqual(['download', 'stop', 'download']);
});
