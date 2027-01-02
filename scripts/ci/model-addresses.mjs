#!/usr/bin/env node
// Asks for every file the app downloads after it is installed (the models of
// models.json, the voices of voices.json, the iPhone's own model) and stops a
// release when one of them is not the file the app expects.
//
//   node scripts/ci/model-addresses.mjs
//
// The app keeps a download only when its size and SHA-256 are the pinned ones.
// On 2026-11-21 the makers of the models that hear put new files at the same
// addresses: from that day nobody new could set up speaking to ZOOD, in a
// version already released, and no check of ours said so (found 2026-12-31).
//
// A large file is not downloaded: Hugging Face gives its size and SHA-256 in
// the answer's headers. A small one, which it keeps in git and names no
// SHA-256 for, is read and its own is worked out.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
/** The largest file read whole: the licences, settings and voice styles are well under it. */
const MAX_READ = 8 * 1024 * 1024;
const TRIES = 3;

/** Every file the app may fetch, with what the app expects of it: `{ from, url, bytes, sha256 }`. */
export function downloads(repo = REPO) {
  const read = (path) => readFileSync(join(repo, path), 'utf8');
  const list = [];
  const models = 'packages/ui/src/ai/device/models.json';
  for (const model of JSON.parse(read(models)).models) {
    for (const part of [model, model.projector]) if (part) list.push({ from: models, url: part.url, bytes: part.bytes, sha256: part.sha256 });
  }
  const voices = 'apps/desktop/src-tauri/src/neural/voices.json';
  for (const pack of JSON.parse(read(voices)).packs) for (const file of pack.files) list.push({ from: voices, url: file.url, bytes: file.bytes, sha256: file.sha256 });
  const phone = 'apps/ios/PDFEditor/AI/ZoodModelEngine.swift';
  const swift = read(phone);
  list.push({
    from: phone,
    url: /static let url = URL\(string: "([^"]+)"\)/.exec(swift)?.[1],
    bytes: Number(/static let bytes: Int64 = ([\d_]+)/.exec(swift)?.[1].replaceAll('_', '')),
    sha256: /static let sha256 = "([0-9a-f]+)"/.exec(swift)?.[1],
  });
  for (const file of list) {
    if (!file.url || !(file.bytes > 0) || !/^[0-9a-f]{64}$/.test(file.sha256 ?? '')) throw new Error(`${file.from}: a download without its address, size or SHA-256 (${file.url})`);
  }
  return list;
}

/** What is wrong with one download, in words; null when it is the file the app expects. */
export async function wrongWith({ url, bytes, sha256 }, get = fetch) {
  if (!/^https:\/\/huggingface\.co\/[\w.-]+\/[\w.-]+\/resolve\/[0-9a-f]{40}\/\S+$/.test(url)) return 'the address does not name one fixed version (/resolve/<commit>/), so its file can be replaced';
  // Not followed: these two headers are on the first answer.
  const head = await get(url, { method: 'HEAD', redirect: 'manual' });
  let size = Number(head.headers.get('x-linked-size') ?? Number.NaN);
  let digest = (head.headers.get('x-linked-etag') ?? '').replaceAll('"', '');
  if (head.status >= 400) return `the server answers ${head.status}`;
  if (!/^[0-9a-f]{64}$/.test(digest)) {
    if (bytes > MAX_READ) return 'the server names no SHA-256 for it';
    const answer = await get(url);
    if (!answer.ok) return `the server answers ${answer.status}`;
    const body = Buffer.from(await answer.arrayBuffer());
    size = body.length;
    digest = createHash('sha256').update(body).digest('hex');
  }
  if (size !== bytes) return `${size} bytes, the app expects ${bytes}`;
  if (digest !== sha256) return `SHA-256 ${digest}, the app expects ${sha256}`;
  return null;
}

async function main() {
  const list = downloads();
  let bad = 0;
  for (const file of list) {
    let wrong = null;
    for (let attempt = 1; attempt <= TRIES; attempt += 1) {
      wrong = await wrongWith(file).catch((error) => `not reached: ${error.cause?.message ?? error.message}`);
      if (wrong === null || wrong.startsWith('the address')) break;
      if (attempt < TRIES) await new Promise((next) => setTimeout(next, attempt * 2000));
    }
    console.log(`${wrong === null ? 'ok   ' : 'WRONG'} ${file.url}${wrong === null ? '' : `\n      ${wrong} (${file.from})`}`);
    if (wrong !== null) bad += 1;
  }
  if (bad > 0) {
    console.log(`::error::${bad} of ${list.length} files the app downloads are not what it expects: people who set up voice or the AI would be refused (scripts/pin-ask-models.mjs)`);
    process.exit(1);
  }
  console.log(`all ${list.length} downloads are the files the app expects`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
