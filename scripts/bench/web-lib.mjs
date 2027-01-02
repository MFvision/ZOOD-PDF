// What the browser benchmarks share: serving the built web app, and reading
// how much memory its page takes. Used by web.mjs, day.mjs and change.mjs.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = fileURLToPath(new URL('../../apps/web', import.meta.url));
export const { chromium } = createRequire(join(WEB, 'package.json'))('@playwright/test');

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const mb = (bytes) => Math.round((bytes / 1048576) * 100) / 100;

/** The build that is measured: this tree's, or that of another tree (an older version), to compare with the same scripts. */
const DIST = process.env.WARRAQ_BENCH_DIST ?? join(WEB, 'dist');

/** Serves it on `port`; the answer is the server, for the caller to stop. */
export async function serve(port) {
  if (!existsSync(join(DIST, 'index.html'))) throw new Error(`${DIST} is missing: build the web app first`);
  const server = spawn(process.execPath, [join(WEB, 'node_modules/vite/bin/vite.js'), 'preview', '--outDir', DIST, '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
    cwd: WEB,
    stdio: 'ignore',
  });
  const origin = `http://127.0.0.1:${port}`;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      if ((await fetch(origin)).ok) return server;
    } catch {
      /* not up yet */
    }
    await sleep(200);
  }
  server.kill();
  throw new Error(`the preview server did not start on ${origin}`);
}

/** The memory of the page: its JS heap, and the renderer process that holds it and both engines. */
export async function memory(page, cdp, browserCdp) {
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
