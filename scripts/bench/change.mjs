// How long a person waits for the changes of an ordinary day in the web build:
// a word put right in Edit text, and a word redacted all through a file.
// web.mjs times opening, searching, pages and saving; this one is what those
// two tools ask of the engine and of the page view after them.
//
//   LANG=C.UTF-8 node scripts/bench/change.mjs <files-dir> [--runs 3] [--port 4419] [--out change.jsonl]
//                                              [--only text-100.pdf,text-500.pdf] [--parts edit,redact]
//                                              [--step-timeout 180000]
//
// Each run of each part is one JSON line, in a fresh browser:
//   edit     editOpenMs     from choosing Edit to the first page drawn there with its boxes
//            boxMs          from a click on a text to its box being open for typing
//            putRightMs     from leaving the box to the new words being on the page
//            againMs        the same for the next text of the page
//            editDoneMs     from leaving the tool to the page view showing the changed file
//            saveMs         from Save to the file being handed over
//   redact   findMs         from Find to the results being listed
//            markMs         from "Mark selected" to all of them being marked
//            applyMs        from Apply to no mark being left and the pages shown
//            saveMs         as above
//            memoryMb       the renderer's memory after that
// The tree that is measured is the one this script stands in; to measure the
// build of another one with it, name its dist in WARRAQ_BENCH_DIST.
/* global document, requestAnimationFrame */
import { appendFileSync, statSync } from 'node:fs';
import { loadavg } from 'node:os';
import { join } from 'node:path';
import { BENCH_FILES, RARE_WORD } from './make-files.mjs';
import { chromium, mb, memory, serve, sleep } from './web-lib.mjs';

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? fallback : args[at + 1];
};
const dir = args[0];
if (!dir || dir.startsWith('--')) {
  console.error('usage: node scripts/bench/change.mjs <files-dir> [--runs 3] [--port 4419] [--out change.jsonl] [--only a.pdf,b.pdf] [--parts edit,redact] [--step-timeout ms]');
  process.exit(2);
}
const RUNS = Number(flag('runs', 3));
const PORT = Number(flag('port', 4419));
const OUT = flag('out', '');
const ONLY = flag('only', 'text-10.pdf,text-100.pdf,text-500.pdf,text-2000.pdf').split(',');
const PARTS = flag('parts', 'edit,redact').split(',');
/** The longest any one step may take before the run is written down as not finished. */
const STEP_TIMEOUT = Number(flag('step-timeout', 180_000));

/** Until the page view shows a drawn page, looked at every frame. */
const shown = (page) =>
  page.evaluate(async () => {
    for (const until = Date.now() + 120_000; Date.now() < until; ) {
      const root = document.querySelector('embedpdf-container')?.shadowRoot;
      if ([...(root?.querySelectorAll('img') ?? [])].some((image) => image.naturalWidth > 100 && image.getBoundingClientRect().width > 300)) return;
      await new Promise((done) => requestAnimationFrame(done));
    }
    throw new Error('no page was drawn in two minutes');
  });

const pending = (page) =>
  page.evaluate(async () => {
    const registry = await document.querySelector('embedpdf-container')?.registry;
    const id = registry?.getPlugin('document-manager')?.provides?.().getActiveDocumentId() ?? '';
    return Number(registry?.getPlugin('redaction')?.provides?.().forDocument(id).getState().pendingCount ?? -1);
  });

async function until(page, wanted) {
  for (const end = Date.now() + STEP_TIMEOUT; Date.now() < end; await sleep(20)) if ((await pending(page).catch(() => -1)) === wanted) return;
  throw new Error(`the marks never came to ${wanted}`);
}

const save = async (page, result) => {
  const from = Date.now();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('toolbar').getByRole('button', { name: 'Save', exact: true }).click()]);
  result.saveMs = Date.now() - from;
  result.savedMb = mb(statSync(await download.path()).size);
};

const parts = {
  async edit(page, pane, result) {
    let from = Date.now();
    await pane.locator('.tool-card', { hasText: 'Edit' }).first().click();
    const first = page.locator('section[data-page="1"]');
    await first.locator('.edit-box').nth(2).waitFor();
    await page.waitForFunction(() => {
      const canvas = document.querySelector('section[data-page="1"] canvas.page-canvas');
      if (!canvas?.width) return false;
      const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      for (let at = 0; at < data.length; at += 4) if (data[at + 3] > 0 && data[at] < 128) return true;
      return false;
    });
    result.editOpenMs = Date.now() - from;
    // Words that are nowhere else in the files.
    const word = ['زمردة', 'فيروزة'];
    for (const [nth, name] of [[1, 'putRightMs'], [2, 'againMs']]) {
      await sleep(1000);
      from = Date.now();
      await first.locator('.edit-box').nth(nth).click();
      const area = first.locator('.paragraph-editor-area');
      await area.waitFor();
      if (nth === 1) result.boxMs = Date.now() - from;
      const before = await area.inputValue().catch(() => area.textContent());
      // One word of it, the rest as it was: what a person puts right.
      const words = before.split(' ');
      words[1] = word[nth - 1];
      await area.fill(words.join(' '));
      from = Date.now();
      await area.press('Control+Enter');
      await first.locator('.text-layer').filter({ hasText: word[nth - 1] }).waitFor();
      result[name] = Date.now() - from;
    }
    from = Date.now();
    await page.getByRole('button', { name: 'Back to all tools' }).click();
    await shown(page);
    result.editDoneMs = Date.now() - from;
    await save(page, result);
  },

  async redact(page, pane, result) {
    await pane.locator('.tool-card', { hasText: 'Redact' }).first().click();
    await pane.getByLabel('Words to find').fill(RARE_WORD);
    let from = Date.now();
    await pane.getByRole('button', { name: 'Find', exact: true }).click();
    const marking = pane.getByRole('button', { name: /^Mark selected \(\d+\)$/ });
    await marking.waitFor();
    result.findMs = Date.now() - from;
    result.found = Number(/\d+/.exec(await marking.textContent())[0]);
    from = Date.now();
    await marking.click();
    await until(page, result.found);
    result.markMs = Date.now() - from;
    from = Date.now();
    await pane.getByRole('button', { name: 'Apply redactions', exact: true }).click();
    await until(page, 0);
    await shown(page);
    result.applyMs = Date.now() - from;
    await save(page, result);
  },
};

async function measure(part, name) {
  const result = { part, file: name, pages: BENCH_FILES.find((file) => file.name === name).pages, load: loadavg()[0] };
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1400, height: 1000 }, locale: 'en-US', acceptDownloads: true, serviceWorkers: 'block', baseURL: `http://127.0.0.1:${PORT}` });
    const page = await context.newPage();
    page.setDefaultTimeout(STEP_TIMEOUT);
    await page.addInitScript(() => {
      localStorage.setItem('warraq.fontLibrary', JSON.stringify({ allowed: false }));
      localStorage.setItem('zood.settings', JSON.stringify({ hiddenHomeSections: [] }));
      localStorage.setItem('warraq.preferences', JSON.stringify({ lang: 'en', theme: 'system' }));
    });
    const cdp = await context.newCDPSession(page);
    await cdp.send('Performance.enable');
    await page.goto('/');
    await page.locator('input[type="file"]').first().setInputFiles(join(dir, name));
    await shown(page);
    await page.locator('[role="toolbar"] [role="status"][aria-label="Document status"]').filter({ hasText: `of ${result.pages}` }).waitFor();
    await sleep(2000);
    await parts[part](page, page.locator('.pane-end'), result);
    result.memoryMb = Math.round((await memory(page, cdp, await browser.newBrowserCDPSession())).rendererRssMb);
  } catch (error) {
    result.error = String(error?.message ?? error).split('\n')[0].slice(0, 200);
  } finally {
    await browser.close();
  }
  return result;
}

const server = await serve(PORT);
try {
  for (const part of PARTS) {
    for (const name of ONLY) {
      for (let run = 1; run <= RUNS; run += 1) {
        const line = JSON.stringify(await measure(part, name));
        console.log(line);
        if (OUT) appendFileSync(OUT, `${line}\n`);
      }
    }
  }
} finally {
  server.kill();
}
