import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

/**
 * Starts the built web app with the engine of the Mac app behind it:
 * `node start.mjs <port>`, from `playwright.computer.config.ts`. The engine
 * must be built (CLAUDE.md, "Browser tests, the Mac app's way").
 */
const at = (path) => fileURLToPath(new URL(path, import.meta.url));
const out = at('../../node_modules/.computer');
await build({
  configFile: false,
  logLevel: 'error',
  publicDir: false,
  build: { outDir: out, emptyOutDir: false, target: 'es2022', lib: { entry: at('worker.ts'), formats: ['es'], fileName: () => `worker-${process.argv[2]}.js` } },
});
const library = process.env.PDFIUM_LIB_DIR ?? spawnSync('python3', ['-c', 'import pypdfium2_raw,os;print(os.path.dirname(pypdfium2_raw.__file__))'], { encoding: 'utf8' }).stdout.trim();
const engine = process.env.ZOOD_COMPUTER_CORE ?? at('../../../../.tools/pdfium-target/ios/examples/computer_core');
const server = spawn(engine, [process.argv[2], at('../../dist'), `${out}/worker-${process.argv[2]}.js`], { stdio: 'inherit', env: { ...process.env, PDFIUM_LIB_DIR: library } });
server.on('exit', (code) => process.exit(code ?? 1));
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => server.kill());
