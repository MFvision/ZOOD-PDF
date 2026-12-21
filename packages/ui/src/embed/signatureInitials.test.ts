import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { patchEmbed } from '../../vite/embedPatches';
import { arabicTranslations } from './locales/ar';
import { englishTranslations } from './locales/en';

/** EmbedPDF's interface bundle as installed: the one the app is built from. */
function embedBundle(): string {
  const viewer = realpathSync(createRequire(import.meta.url).resolve('@embedpdf/react-pdf-viewer'));
  // pnpm keeps the snippet beside the viewer that depends on it.
  const dist = join(dirname(viewer), '..', '..', 'snippet', 'dist');
  const file = readdirSync(dist).find((name) => /^embedpdf-[A-Za-z0-9_-]+\.js$/.test(name));
  if (!file) throw new Error(`no EmbedPDF bundle in ${dist}`);
  return readFileSync(join(dist, file), 'utf8');
}

describe('a signature without initials (sweep of 21 December, D4)', () => {
  it('Save asks only for the signature once the bundle is patched', () => {
    const original = embedBundle();
    // As shipped, Save waits for initials too: the reason for the patch.
    expect(original).toContain('K=P&&(!d||R),V=[{id:"draw"');
    const patched = patchEmbed(original);
    expect(patched).toContain('K=P,V=[{id:"draw"');
    expect(patched).not.toContain('K=P&&(!d||R)');
  });

  it('the Initials box says it is optional, in both languages', () => {
    expect(englishTranslations.signature.create.initialsLabel).toMatch(/optional/i);
    expect(arabicTranslations.signature.create.initialsLabel).toContain('اختيارية');
  });
});
