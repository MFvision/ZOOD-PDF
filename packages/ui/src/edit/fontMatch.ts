/**
 * Which font replaced text is drawn in, when the reader has not chosen one.
 *
 * A replaced paragraph used to come back in Amiri whatever it had been set
 * in. "Automatic" now tries, in this order, and says which it used:
 *
 *   A. the paragraph's OWN font, by its own character codes — the core does
 *      this when every letter of the new text is one the document already
 *      has (left-to-right text only; Arabic is always shaped afresh);
 *   B. a font installed on this device, matched by the original's name;
 *   C. the same family from the open library, once the reader has agreed;
 *   D. the closest face the app carries.
 *
 * B and C are the host's to provide (`FontProviders`): a browser has no
 * installed fonts to read, the desktop app has. A step that finds nothing,
 * or a font without the letters the text needs, falls through to the next —
 * a paragraph is never drawn in two faces.
 *
 * A face the reader chose is used wherever it has the letters. One that has
 * not would draw them as empty boxes, on the page and in the saved file, so
 * the words go to the carried face that has most of them, and the reader is
 * told (`faceFor`; Arabic with Inter chosen, 2026-12-31).
 */
import type { ParagraphData, TextDirection } from '../core/types';
import type { EditFontId } from './editFont';
import { EDIT_FONTS, editFontName, loadEditFont } from './editFont';
import { FACE_COVERAGE } from './faceCoverage';

/** What the Edit panel's font control holds: Automatic, or a bundled face. */
export type FontChoice = 'auto' | EditFontId;

/** The face a paragraph is set in, as its file names it. */
export interface OriginalFace {
  /** Sanitised by the core: letters, digits, spaces, hyphens, ≤ 64 chars. */
  family: string;
  /** 100–900. */
  weight: number;
  italic: boolean;
  kind: 'serif' | 'sans' | 'unknown';
}

/** Where the font an edit was drawn in came from. */
export type FontSource =
  | 'own'
  | 'installed'
  | 'downloaded'
  | 'bundled'
  | 'chosen'
  /** A carried face in place of the chosen one (`wanted`), which lacks some of the letters. */
  | 'instead'
  /** New words in the face meant for them. */
  | 'new';

/** What an edit was drawn in, for the notice that tells the reader. */
export interface FontUsed {
  source: FontSource;
  /** The face drawn: a family's name, never translated. */
  name: string;
  /** The family the paragraph was set in, when the file names one. */
  wanted: string | null;
  /** Some of the letters are in no face the app carries: they show as empty boxes. */
  missing?: boolean;
}

/** A font a host found for a face. */
export interface FoundFont {
  name: string;
  bytes: Uint8Array;
}

/** The steps only a host can take; each answers `null` to fall through. */
export interface FontProviders {
  /** B: a font installed on this device. */
  installed?: (face: OriginalFace, text: string) => Promise<FoundFont | null>;
  /** C: the same family from the open library (asks the reader once). */
  library?: (face: OriginalFace, text: string) => Promise<FoundFont | null>;
}

export function faceOf(paragraph: ParagraphData | undefined): OriginalFace | null {
  if (!paragraph?.fontFamily) return null;
  return {
    family: paragraph.fontFamily,
    weight: paragraph.fontWeight ?? 400,
    italic: paragraph.fontItalic ?? false,
    kind: paragraph.fontClass ?? 'unknown',
  };
}

const ARABIC = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

/** Whether any letter of `text` is in the Arabic script. */
export function hasArabic(text: string): boolean {
  return ARABIC.test(text);
}

/** What a face is asked for besides itself, the closest in looks first. */
const AFTER: Readonly<Record<EditFontId, readonly EditFontId[]>> = {
  inter: ['cairo', 'amiri'],
  cairo: ['amiri', 'inter'],
  amiri: ['cairo', 'inter'],
};

const coverage = new Map<EditFontId, readonly (readonly [number, number])[]>();
function runsOf(face: EditFontId): readonly (readonly [number, number])[] {
  let runs = coverage.get(face);
  if (!runs) {
    runs = FACE_COVERAGE[face].split(',').map((run) => {
      const [first = '', last = first] = run.split('-');
      return [parseInt(first, 16), parseInt(last, 16)] as const;
    });
    coverage.set(face, runs);
  }
  return runs;
}

/**
 * Spaces, marks over and under a letter and signs that draw nothing: the core
 * does not ask a face for these either (`Shaper::covers`).
 */
const NOT_DRAWN = /[\s\p{Cc}\p{Cf}\p{M}\u0640]/u;

/** How many different characters of `text` a carried face does not have. */
export function lettersMissing(face: EditFontId, text: string): number {
  const runs = runsOf(face);
  let missing = 0;
  for (const char of new Set(text)) {
    const code = char.codePointAt(0) ?? 0;
    if (!NOT_DRAWN.test(char) && !runs.some(([first, last]) => code >= first && code <= last)) missing += 1;
  }
  return missing;
}

/** The face `text` is drawn in when `wanted` is asked for: that one, unless another the app carries has more of its letters. */
export function faceFor(wanted: EditFontId, text: string): EditFontId {
  let [best, fewest] = [wanted, lettersMissing(wanted, text)];
  for (const face of fewest > 0 ? AFTER[wanted] : []) {
    const missing = lettersMissing(face, text);
    if (missing < fewest) [best, fewest] = [face, missing];
  }
  return best;
}

/**
 * D: the closest face the app carries. Arabic text takes Amiri for a serif,
 * a Naskh or a face nothing is known of, and Cairo for a sans or a Kufi;
 * Latin text takes Inter for a sans or an unknown face and Amiri for a
 * serif. Amiri and Cairo both carry Latin, so mixed text follows its Arabic.
 * A paragraph set in one of the three stays in it: a 24 in Cairo made 77 in
 * Inter, whose figures are wider, came back a tenth smaller (row L82).
 */
export function closestBundled(
  face: OriginalFace | null,
  text: string,
  direction: TextDirection = 'ltr',
): EditFontId {
  const kind = face?.kind ?? 'unknown';
  // A paragraph emptied of its text keeps the script it was written in.
  const arabic = hasArabic(text) || (text.trim().length === 0 && direction === 'rtl');
  const itself = EDIT_FONTS.find((font) => font.name.toLowerCase() === face?.family.toLowerCase())?.id;
  if (itself && !(arabic && itself === 'inter')) return faceFor(itself, text);
  if (arabic) return faceFor(kind === 'sans' ? 'cairo' : 'amiri', text);
  return faceFor(kind === 'serif' ? 'amiri' : 'inter', text);
}

const WEIGHT_NAMES: Readonly<Record<number, string>> = {
  100: 'Thin',
  200: 'ExtraLight',
  300: 'Light',
  500: 'Medium',
  600: 'SemiBold',
  700: 'Bold',
  800: 'ExtraBold',
  900: 'Black',
};

/** `Montserrat SemiBold Italic`: a face as a reader would name it. */
export function faceLabel(face: OriginalFace): string {
  const weight = WEIGHT_NAMES[Math.round(face.weight / 100) * 100];
  return [face.family, weight, face.italic ? 'Italic' : null].filter(Boolean).join(' ');
}

/**
 * B → C → D for a paragraph whose own font could not be used: the bytes to
 * hand the core, and where they came from. A provider that throws is a
 * provider that found nothing — an edit is never lost to a font lookup.
 */
export async function resolveFont(
  face: OriginalFace | null,
  text: string,
  direction: TextDirection,
  providers: FontProviders = {},
): Promise<{ used: FontUsed; bytes: Uint8Array }> {
  const wanted = face?.family ?? null;
  if (face) {
    const steps: [FontSource, FontProviders['installed']][] = [
      ['installed', providers.installed],
      ['downloaded', providers.library],
    ];
    for (const [source, find] of steps) {
      if (!find) continue;
      const found = await find(face, text).catch(() => null);
      if (found && found.bytes.byteLength > 0) {
        return { used: { source, name: found.name, wanted }, bytes: found.bytes };
      }
    }
  }
  const id = closestBundled(face, text, direction);
  return {
    used: { source: 'bundled', name: editFontName(id), wanted, missing: lettersMissing(id, text) > 0 || undefined },
    bytes: await loadEditFont(id),
  };
}

/** The face new text is drawn in, where no paragraph is replaced. */
export function fontForNewText(choice: FontChoice, text: string): EditFontId {
  return choice === 'auto' ? closestBundled(null, text) : faceFor(choice, text);
}

/** What to tell the person of words drawn in `id`; `chosen` is the face they asked for, if any. */
export function fontUsedFor(chosen: FontChoice, id: EditFontId, text: string): FontUsed {
  const swapped = chosen !== 'auto' && chosen !== id;
  return {
    source: swapped ? 'instead' : 'new',
    name: editFontName(id),
    wanted: chosen === 'auto' ? null : editFontName(chosen),
    missing: lettersMissing(id, text) > 0 || undefined,
  };
}
