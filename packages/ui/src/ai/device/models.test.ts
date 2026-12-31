import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import catalogue from './models.json';

/**
 * A model is fetched from one version of its repository, never from `main`.
 *
 * On 2026-11-21 the makers of the models that hear uploaded them again under
 * the same names. The app fetched whatever `main` held, and its check
 * rejected 2 GB of a file that was no longer the pinned one: from that day
 * nobody new could set up speaking to ZOOD, in a version already released
 * (found 2026-12-31). A commit's files never change.
 *
 * The name in the address may differ from the name kept on the device: the
 * 2B model's projector is plain `mmproj-F16.gguf` in its repository.
 */
describe('the catalogue of models', () => {
  const parts = catalogue.models.flatMap((model) => [model, ...('projector' in model && model.projector ? [model.projector] : [])]);

  it.each(parts.map((part) => [part.file, part.url]))('%s is fetched from a fixed version', (_file, url) => {
    expect(url).toMatch(/^https:\/\/huggingface\.co\/[\w.-]+\/[\w.-]+\/resolve\/[0-9a-f]{40}\/[\w.-]+\.gguf$/);
  });

  // The iPhone app keeps its own copy of one entry, in Swift. Its address was
  // once changed to a licence page's while this file looked only at the
  // catalogue (2026-12-31).
  it('gives the iPhone app the same file from the same address', () => {
    const swift = readFileSync(join(__dirname, '../../../../../apps/ios/PDFEditor/AI/ZoodModelEngine.swift'), 'utf8');
    const said = (what: RegExp) => what.exec(swift)?.[1];
    const model = catalogue.models.find((one) => one.file === said(/static let fileName = "([^"]+)"/));
    expect(model).toBeDefined();
    expect(said(/static let url = URL\(string: "([^"]+)"\)/)).toBe(model?.url);
    expect(said(/static let sha256 = "([^"]+)"/)).toBe(model?.sha256);
    expect(Number(said(/static let bytes: Int64 = ([\d_]+)/)?.replaceAll('_', ''))).toBe(model?.bytes);
  });
});
