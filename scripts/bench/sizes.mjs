// What the web build weighs: the WebAssembly payloads, the scripts, and the
// rest of apps/web/dist, raw and gzipped (as a server would send them).
//
//   node scripts/bench/sizes.mjs [dist-dir]        prints JSON
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const dist = process.argv[2] ?? fileURLToPath(new URL('../../apps/web/dist', import.meta.url));

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

const files = walk(dist).map((path) => {
  const bytes = readFileSync(path);
  const ext = extname(path).toLowerCase();
  const compressible = ['.wasm', '.js', '.css', '.html', '.json', '.svg', '.traineddata'].includes(ext);
  return { path: relative(dist, path), ext, bytes: bytes.length, gzip: compressible ? gzipSync(bytes, { level: 9 }).length : bytes.length };
});
const sum = (list, key) => list.reduce((total, file) => total + file[key], 0);
const group = (test) => {
  const list = files.filter(test).sort((a, b) => b.bytes - a.bytes);
  return { count: list.length, bytes: sum(list, 'bytes'), gzip: sum(list, 'gzip'), largest: list.slice(0, 8).map(({ path, bytes, gzip }) => ({ path, bytes, gzip })) };
};

console.log(
  JSON.stringify(
    {
      dist,
      total: { count: files.length, bytes: sum(files, 'bytes') },
      wasm: group((file) => file.ext === '.wasm'),
      js: group((file) => file.ext === '.js' || file.ext === '.mjs'),
      css: group((file) => file.ext === '.css'),
      fonts: group((file) => ['.ttf', '.otf', '.woff', '.woff2'].includes(file.ext)),
      ocrModels: group((file) => file.path.startsWith('ocr/') && file.ext !== '.js' && file.ext !== '.wasm'),
      helpMedia: group((file) => ['.jpg', '.png', '.pdf', '.webp', '.mp4', '.webm'].includes(file.ext)),
    },
    null,
    2,
  ),
);
