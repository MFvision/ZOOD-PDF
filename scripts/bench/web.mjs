// Times and memory of the real web build, driven as a person drives it, on the
// benchmark files (scripts/bench/make-files.mjs writes them).
//
//   LANG=C.UTF-8 node scripts/bench/web.mjs <files-dir> [--runs 3] [--only text-100.pdf,scan-100.pdf]
//                         [--port 4417] [--out web.jsonl] [--no-export] [--stop-after-search]
//                         [--step-timeout 600000]
//
// Each run is one JSON line, printed and (with --out) appended to that file;
// scripts/bench/summarize.mjs takes the medians.
//
// For each file and run, in a fresh browser (so nothing is warm and memory is
// the file's own):
//   firstPageMs      from choosing the file to the first page picture on screen
//   engineOpenMs     from choosing the file to the toolbar saying "Page 1 of N"
//                    (the engine has opened it and the app knows its pages)
//   memory           the page's JS heap and the renderer process's memory, after
//                    open and after scrolling through the whole file
//   searchFirstHitsMs from typing a word to the first results being listed
//   searchMs         from typing a word to the search being over (both engines
//                    search: ours answers first, the viewer's own search of every
//                    page ends it, embed/embedText.ts)
//   organizeOpenMs   from choosing Organize to its page grid being there
//   deletePageMs     from pressing Delete on one page to the grid having one fewer
//   doneMs           from Done to the page view showing the new file
//   saveMs           from pressing Save to the file being handed over
//   exportWordMs     from pressing Export (Word) to the .docx being handed over
//
// It serves apps/web/dist itself (build it first: `pnpm --filter @warraq/web
// build`), on its own port, and stops only the server it started.
// Memory: the JS heap is the page's main heap only (the two engines live in
// workers and in WebAssembly memory, outside it); "rendererRssMb" is the whole
// renderer process as Linux counts it (/proc/<pid>/status), which holds both.
/* global document */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { appendFileSync, existsSync, readFileSync, statSync } from 'node:fs';
import { loadavg } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BENCH_FILES, RARE_WORD } from './make-files.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const WEB = join(ROOT, 'apps/web');
const { chromium } = createRequire(join(WEB, 'package.json'))('@playwright/test');

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? fallback : args[at + 1];
};
const filesDir = args[0];
if (!filesDir || filesDir.startsWith('--')) {
  console.error('usage: node scripts/bench/web.mjs <files-dir> [--runs 3] [--only a.pdf,b.pdf] [--port 4417] [--out web.jsonl] [--no-export] [--stop-after-search] [--step-timeout ms]');
  process.exit(2);
}
const RUNS = Number(flag('runs', 3));
const PORT = Number(flag('port', 4417));
const ONLY = flag('only', '')?.split(',').filter(Boolean) ?? [];
const OUT = flag('out', '');
const EXPORT = !args.includes('--no-export');
/** Open, scroll and search only: for a closer look at the search without the rest of the run. */
const STOP_AFTER_SEARCH = args.includes('--stop-after-search');
const ORIGIN = `http://127.0.0.1:${PORT}`;
/** The longest any one step may take before it is written down as not finished. */
const STEP_TIMEOUT = Number(flag('step-timeout', 600_000));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const mb = (bytes) => Math.round((bytes / 1048576) * 100) / 100;

async function serve() {
  if (!existsSync(join(WEB, 'dist/index.html'))) throw new Error('apps/web/dist is missing: build the web app first');
  const server = spawn(process.execPath, [join(WEB, 'node_modules/vite/bin/vite.js'), 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], {
    cwd: WEB,
    stdio: 'ignore',
  });
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      if ((await fetch(ORIGIN)).ok) return server;
    } catch {
      /* not up yet */
    }
    await sleep(200);
  }
  server.kill();
  throw new Error(`the preview server did not start on ${ORIGIN}`);
}

/** The memory of the page: its JS heap, and the renderer process that holds it and both engines. */
async function memory(page, cdp, browserCdp) {
  await cdp.send('HeapProfiler.collectGarbage').catch(() => undefined);
  const metrics = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((metric) => [metric.name, metric.value]));
  const own = await page.evaluate(() => {
    const m = performance.memory;
    return m ? { used: m.usedJSHeapSize, total: m.totalJSHeapSize } : null;
  });
  // Every renderer Chrome has; the page's is the largest by far (the others are spares).
  let rendererRss = 0;
  let renderers = 0;
  let allRss = 0;
  try {
    const { processInfo } = await browserCdp.send('SystemInfo.getProcessInfo');
    for (const info of processInfo) {
      let rss = 0;
      try {
        const status = readFileSync(`/proc/${info.id}/status`, 'utf8');
        rss = Number(/VmRSS:\s+(\d+)/.exec(status)?.[1] ?? 0) * 1024;
      } catch {
        /* not Linux, or the process is gone */
      }
      allRss += rss;
      if (info.type === 'renderer') {
        renderers += 1;
        rendererRss = Math.max(rendererRss, rss);
      }
    }
  } catch {
    /* no process list on this browser */
  }
  return {
    jsHeapUsedMb: mb(metrics.JSHeapUsedSize ?? 0),
    jsHeapTotalMb: mb(metrics.JSHeapTotalSize ?? 0),
    performanceMemoryUsedMb: own ? mb(own.used) : null,
    rendererRssMb: mb(rendererRss),
    browserAllProcessesRssMb: mb(allRss),
    renderers,
  };
}

const embedPages = (page) =>
  page.evaluate(async () => {
    const registry = await document.querySelector('embedpdf-container')?.registry;
    return registry?.getPlugin('document-manager')?.provides?.().getActiveDocument()?.pages.length ?? 0;
  });

/** Scrolls the page view from the first page to the last, in at most 250 stops, and back to the top. */
async function scrollThrough(page, pages) {
  const stops = Math.min(pages, 250);
  await page.evaluate(
    async ({ stops }) => {
      const root = document.querySelector('embedpdf-container')?.shadowRoot;
      let scroller = null;
      for (const el of root?.querySelectorAll('*') ?? []) {
        if (el.scrollHeight > el.clientHeight + 100 && (!scroller || el.scrollHeight > scroller.scrollHeight)) scroller = el;
      }
      if (!scroller) return;
      const span = scroller.scrollHeight - scroller.clientHeight;
      for (let stop = 1; stop <= stops; stop += 1) {
        scroller.scrollTop = (span * stop) / stops;
        await new Promise((resolve) => setTimeout(resolve, 80));
      }
      await new Promise((resolve) => setTimeout(resolve, 1500));
      scroller.scrollTop = 0;
      await new Promise((resolve) => setTimeout(resolve, 500));
    },
    { stops },
  );
}

async function measure(file) {
  const path = join(filesDir, file.name);
  const result = { file: file.name, pages: file.pages, fileMb: mb(statSync(path).size), loadBefore: loadavg()[0] };
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1400, height: 1000 }, locale: 'en-US', acceptDownloads: true, serviceWorkers: 'block', baseURL: ORIGIN });
    const page = await context.newPage();
    page.setDefaultTimeout(STEP_TIMEOUT);
    await page.addInitScript(() => {
      localStorage.setItem('warraq.fontLibrary', JSON.stringify({ allowed: false }));
      localStorage.setItem('zood.settings', JSON.stringify({ hiddenHomeSections: [] }));
      localStorage.setItem('warraq.preferences', JSON.stringify({ lang: 'en', theme: 'system' }));
    });
    const cdp = await context.newCDPSession(page);
    const browserCdp = await browser.newBrowserCDPSession();
    await cdp.send('Performance.enable');
    await page.goto('/');
    await page.locator('input[type="file"]').first().waitFor({ state: 'attached' });
    result.memoryIdle = await memory(page, cdp, browserCdp);

    const status = page.getByRole('toolbar').getByRole('status', { name: 'Document status' });
    const pane = page.locator('.pane-end');
    const step = async (name, work) => {
      try {
        result[name] = Math.round(await work());
      } catch (error) {
        result[name] = null;
        result[`${name}Error`] = String(error?.message ?? error).split('\n')[0].slice(0, 200);
      }
    };

    // Open: both moments are read inside the page, on its own clock.
    const firstPage = page.waitForFunction(
      () => {
        const root = document.querySelector('embedpdf-container')?.shadowRoot;
        return root && [...root.querySelectorAll('img')].some((image) => image.naturalWidth > 100 && image.getBoundingClientRect().width > 300) ? Date.now() : false;
      },
      null,
      { polling: 'raf', timeout: STEP_TIMEOUT },
    );
    const engineOpen = page.waitForFunction(
      (pages) => {
        const el = document.querySelector('[role="toolbar"] [role="status"][aria-label="Document status"]');
        return el?.textContent?.includes(`of ${pages}`) ? Date.now() : false;
      },
      file.pages,
      { polling: 'raf', timeout: STEP_TIMEOUT },
    );
    const chosen = Date.now();
    await page.locator('input[type="file"]').first().setInputFiles(path);
    await step('engineOpenMs', async () => (await (await engineOpen).jsonValue()) - chosen);
    await step('firstPageMs', async () => (await (await firstPage).jsonValue()) - chosen);
    await sleep(2000);
    result.memoryAfterOpen = await memory(page, cdp, browserCdp);

    await scrollThrough(page, file.pages);
    result.memoryAfterScroll = await memory(page, cdp, browserCdp);

    // Search (text files carry the word on every tenth page; a scan has no text, which is also an answer).
    await step('searchMs', async () => {
      await page.keyboard.press('ControlOrMeta+f');
      const box = page.locator('embedpdf-container [data-sidebar-id="search-panel"]').getByPlaceholder('Search');
      await box.waitFor();
      const start = Date.now();
      await box.fill(RARE_WORD);
      let value = null;
      while (!value?.over) {
        value = await page.evaluate(async (query) => {
          const registry = await document.querySelector('embedpdf-container').registry;
          const state = registry.getPlugin('search').provides().getState();
          const mine = state.query === query;
          return { at: Date.now(), listed: mine ? state.results.length : 0, over: mine && !state.loading, total: state.total };
        }, RARE_WORD);
        if (value.listed > 0 && result.searchFirstHitsMs === undefined) result.searchFirstHitsMs = value.at - start;
        if (!value.over) {
          if (Date.now() - start > STEP_TIMEOUT) throw new Error('the search never finished');
          await sleep(50);
        }
      }
      result.searchHits = value.total;
      // The panel searches 300 ms after the last key: that wait is the app's, and is counted.
      return value.at - start;
    });
    await page.keyboard.press('ControlOrMeta+f').catch(() => undefined);
    if (STOP_AFTER_SEARCH) return result;

    // Organize: open the grid, delete page 2, Done.
    const grid = page.getByRole('listbox', { name: 'Pages' });
    await step('organizeOpenMs', async () => {
      const start = Date.now();
      await pane.locator('.tool-card', { hasText: 'Organize pages' }).first().click();
      await grid.getByRole('option', { name: 'Page 2', exact: true }).waitFor();
      return Date.now() - start;
    });
    await step('deletePageMs', async () => {
      await grid.getByRole('option', { name: 'Page 2', exact: true }).click();
      const start = Date.now();
      await pane.getByRole('button', { name: 'Delete', exact: true }).click();
      await page.waitForFunction((left) => document.querySelectorAll('[role="listbox"][aria-label="Pages"] [role="option"]').length === left, file.pages - 1, {
        polling: 50,
        timeout: STEP_TIMEOUT,
      });
      return Date.now() - start;
    });
    await step('doneMs', async () => {
      const start = Date.now();
      await pane.getByRole('button', { name: 'Done', exact: true }).click();
      await status.filter({ hasText: `of ${file.pages - 1}` }).waitFor();
      // Until the page view itself has the new file (see the sweep's D1).
      for (;;) {
        if ((await embedPages(page)) === file.pages - 1) break;
        if (Date.now() - start > STEP_TIMEOUT) throw new Error('the page view never took the new file');
        await sleep(50);
      }
      return Date.now() - start;
    });

    // Save after that one edit.
    await step('saveMs', async () => {
      const start = Date.now();
      const [download] = await Promise.all([
        page.waitForEvent('download', { timeout: STEP_TIMEOUT }),
        page.getByRole('toolbar').getByRole('button', { name: 'Save', exact: true }).click(),
      ]);
      const took = Date.now() - start;
      const saved = await download.path();
      result.savedMb = mb(statSync(saved).size);
      return took;
    });
    result.memoryAfterSave = await memory(page, cdp, browserCdp);

    if (EXPORT) {
      await step('exportWordMs', async () => {
        const back = page.getByRole('button', { name: 'Back to all tools' });
        if (await back.isVisible()) await back.click();
        await pane.locator('.tool-card', { hasText: 'Export' }).first().click();
        await pane.getByRole('radio', { name: 'Word (.docx)' }).check();
        const start = Date.now();
        const [download] = await Promise.all([
          page.waitForEvent('download', { timeout: STEP_TIMEOUT }),
          pane.getByRole('button', { name: 'Export', exact: true }).click(),
        ]);
        const took = Date.now() - start;
        result.docxMb = mb(statSync(await download.path()).size);
        return took;
      });
      result.memoryAfterExport = await memory(page, cdp, browserCdp);
    }
  } finally {
    await browser.close();
    result.loadAfter = loadavg()[0];
  }
  return result;
}

const server = await serve();
try {
  for (const file of BENCH_FILES.filter((entry) => ONLY.length === 0 || ONLY.includes(entry.name))) {
    for (let run = 1; run <= RUNS; run += 1) {
      const line = JSON.stringify(await measure(file));
      console.log(line);
      if (OUT) appendFileSync(OUT, `${line}\n`);
    }
  }
} finally {
  server.kill();
}
