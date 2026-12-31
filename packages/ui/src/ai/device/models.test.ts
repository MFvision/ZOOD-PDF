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
});
