/**
 * The faces an edit can be shaped with.
 *
 * A PDF embeds only a subset of its own fonts, so text that did not exist when
 * the file was made generally cannot reuse them: new characters have no glyphs
 * to borrow. These three ship with the app instead, each under SIL OFL 1.1
 * with its licence beside it in `public/fonts`.
 *
 * Amiri is a Naskh book face, so replaced Arabic keeps the shape of a book
 * rather than turning into a UI sans; Cairo is the sans when that is what the
 * page wants; Inter covers Latin. `packages/core` proves all three survive
 * shaping, subsetting and embedding — including the two variable ones — and
 * the panel may only offer what that test covers.
 *
 * `new URL(..., import.meta.url)` is the Vite asset form: the bytes come from
 * the app's own origin, which keeps the strict CSP and the "nothing leaves the
 * device without a click" rule intact.
 */

import { onlyLogged } from '../core/failures';

export type EditFontId = 'amiri' | 'cairo' | 'inter';

export interface EditFont {
  id: EditFontId;
  /** Shown in the panel; a font's name is not translated. */
  name: string;
  url: string;
}

export const EDIT_FONTS: readonly EditFont[] = [
  {
    id: 'amiri',
    name: 'Amiri',
    url: new URL('../../public/fonts/Amiri-Regular.ttf', import.meta.url).href,
  },
  {
    id: 'cairo',
    name: 'Cairo',
    url: new URL('../../public/fonts/Cairo-Variable.ttf', import.meta.url).href,
  },
  {
    id: 'inter',
    name: 'Inter',
    url: new URL('../../public/fonts/Inter-Variable.ttf', import.meta.url).href,
  },
];

export const DEFAULT_EDIT_FONT: EditFontId = 'amiri';

export function editFontName(id: EditFontId): string {
  return EDIT_FONTS.find((font) => font.id === id)?.name ?? 'Amiri';
}

/**
 * The CSS family the in-place editor previews a face with. The UI's `Cairo`
 * covers Arabic only (Latin goes to Inter), so the editor uses a full copy of
 * it; otherwise Latin typed into a Cairo paragraph would preview in Amiri.
 */
export function editPreviewFamily(id: EditFontId): string {
  return id === 'cairo' ? '"ZOOD Edit Cairo"' : editFontName(id);
}

/**
 * The editor's whole font stack. A paragraph whose own family is one of the
 * bundled faces is previewed with the bundled preview family, for the same
 * reason as above.
 */
export function editPreviewStack(primary: EditFontId, own?: string): string {
  const bundled = EDIT_FONTS.find((font) => font.name.toLowerCase() === own?.toLowerCase());
  const first = own && !bundled ? `"${own}", ` : '';
  const main = editPreviewFamily(bundled ? bundled.id : primary);
  return `${first}${main}, Amiri, "ZOOD Edit Cairo", Inter, serif`;
}

const cache = new Map<EditFontId, Promise<Uint8Array>>();

/**
 * Loads a face once and reuses the bytes for every edit that asks for it.
 * A failed load is not kept, so a later edit can try again.
 */
export function loadEditFont(id: EditFontId = DEFAULT_EDIT_FONT): Promise<Uint8Array> {
  const existing = cache.get(id);
  if (existing) return existing;
  const font = EDIT_FONTS.find((f) => f.id === id) ?? EDIT_FONTS[0];
  if (!font) return Promise.reject(new Error('E_NOT_FOUND: no editing font'));
  const pending = fetch(font.url)
    .then((response) => {
      if (!response.ok) throw new Error(`E_NOT_FOUND: ${font.name} (${response.status})`);
      return response.arrayBuffer();
    })
    .then((buffer) => new Uint8Array(buffer))
    .catch((err: unknown) => {
      cache.delete(id);
      throw err;
    });
  cache.set(id, pending);
  return pending;
}

/** Signs no text face has (☐ ☑ ✓ ➢ ✉), from Noto Sans Symbols 2 (OFL), cut to those blocks. */
const SIGNS_URL = new URL('../../public/fonts/NotoSansSymbols2-Subset.ttf', import.meta.url).href;
let signs: Promise<Uint8Array> | null = null;

export function loadSignsFont(): Promise<Uint8Array> {
  signs ??= fetch(SIGNS_URL)
    .then((response) => {
      if (!response.ok) throw new Error(`E_NOT_FOUND: symbols (${response.status})`);
      return response.arrayBuffer();
    })
    .then((buffer) => new Uint8Array(buffer))
    .catch((err: unknown) => {
      signs = null;
      throw err;
    });
  return signs;
}

/**
 * The faces `forms.fix_appearances` draws with, each a copy to hand over:
 * Amiri for Arabic, then the ones for what it and PDFium's field fonts lack.
 * Without those a ✓, a Turkish ş or a Cyrillic name typed in a form was
 * stored and drawn as nothing in the saved file (break-test, 2026-12-31).
 * One of them missing never costs the Arabic.
 */
export async function loadFieldFaces(): Promise<{ arabic: ArrayBuffer; more: ArrayBuffer[] }> {
  const [arabic, ...more] = await Promise.all([
    loadEditFont('amiri'),
    loadEditFont('inter').catch(onlyLogged('the face for other letters in a field')),
    loadSignsFont().catch(onlyLogged('the face for signs in a field')),
  ]);
  const copy = (bytes: Uint8Array) => bytes.slice().buffer as ArrayBuffer;
  return { arabic: copy(arabic), more: more.filter((bytes) => bytes !== undefined).map(copy) };
}
