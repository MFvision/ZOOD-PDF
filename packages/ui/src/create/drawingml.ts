import { attr, childElements, firstChild, parseXml } from './xml';
import type { XmlElement } from './xml';

/**
 * What Office's drawing language (DrawingML) says the same way in a slide
 * and in a chart: lengths, colours and the theme they come from, fonts.
 */

/** Points in an English metric unit, the length Office's drawings are measured in. */
export const EMU = 1 / 12_700;

export const num = (v: string | undefined): number | undefined => {
  if (v === undefined) return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};

/** RGB from `rrggbb`, and back. */
export function rgb(hex: string): [number, number, number] {
  return [0, 2, 4].map((k) => parseInt(hex.slice(k, k + 2), 16)) as [number, number, number];
}
export function hex([r, g, b]: [number, number, number]): string {
  return `#${[r, g, b].map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('')}`;
}

/** A colour's luminance changed as DrawingML's `lumMod` and `lumOff` say (per 100,000). */
export function luminance(color: [number, number, number], mod: number, off: number): [number, number, number] {
  const [r, g, b] = color.map((v) => v / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let l = (max + min) / 2;
  const d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
  }
  l = Math.min(1, Math.max(0, l * mod + off));
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs((h % 2) - 1));
  const m = l - c / 2;
  const [r1, g1, b1] = h < 1 ? [c, x, 0] : h < 2 ? [x, c, 0] : h < 3 ? [0, c, x] : h < 4 ? [0, x, c] : h < 5 ? [x, 0, c] : [c, 0, x];
  return [(r1 + m) * 255, (g1 + m) * 255, (b1 + m) * 255];
}

/** The theme's faces: for headings (major) and for everything else (minor), Latin and Arabic. */
export interface ThemeFonts {
  majorLatin?: string;
  minorLatin?: string;
  majorCs?: string;
  minorCs?: string;
}

export interface Theme {
  colors: Map<string, string>;
  fonts: ThemeFonts;
}

/**
 * A theme's fonts (`a:majorFont`, `a:minorFont`). The face for Arabic is the
 * complex-script one (`a:cs`), and where that is empty — as in Office's own
 * themes — the one the theme lists for the Arabic script.
 */
function readThemeFonts(elements: XmlElement | null): ThemeFonts {
  const scheme = firstChild(elements, 'fontScheme');
  const face = (kind: 'majorFont' | 'minorFont', which: 'latin' | 'cs'): string | undefined => {
    const font = firstChild(scheme, kind);
    const named = attr(firstChild(font, which), 'typeface')?.trim();
    if (named) return named;
    if (which === 'latin') return undefined;
    const arabic = childElements(font, 'font').find((f) => attr(f, 'script') === 'Arab');
    return attr(arabic ?? null, 'typeface')?.trim() || undefined;
  };
  return {
    majorLatin: face('majorFont', 'latin'),
    minorLatin: face('minorFont', 'latin'),
    majorCs: face('majorFont', 'cs'),
    minorCs: face('minorFont', 'cs'),
  };
}

/**
 * A typeface as a run, a list level or a table names it, the theme's
 * references resolved: `+mj-lt` and `+mn-lt` are the theme's heading and
 * body faces, `+mj-cs` and `+mn-cs` their Arabic ones (`ea`, East Asian,
 * falls back on the Latin face).
 */
export function typefaceOf(value: string | undefined, fonts: ThemeFonts): string | undefined {
  const name = value?.trim();
  if (!name) return undefined;
  const reference = /^\+(mj|mn)-(lt|cs|ea)$/.exec(name);
  if (!reference) return name;
  const major = reference[1] === 'mj';
  if (reference[2] === 'cs') return major ? fonts.majorCs : fonts.minorCs;
  return major ? fonts.majorLatin : fonts.minorLatin;
}

export const ARABIC_LETTER = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;

export function readTheme(xml: string | null): Theme {
  const colors = new Map<string, string>();
  const elements = firstChild(parseXml(xml ?? ''), 'themeElements');
  const scheme = firstChild(elements, 'clrScheme');
  for (const entry of childElements(scheme)) {
    const srgb = firstChild(entry, 'srgbClr');
    const sys = firstChild(entry, 'sysClr');
    const value = attr(srgb, 'val') ?? attr(sys, 'lastClr');
    if (value && /^[0-9a-f]{6}$/i.test(value)) colors.set(entry.local, value.toLowerCase());
  }
  return { colors, fonts: readThemeFonts(elements) };
}

/**
 * `share` of a colour and the rest white (a `tint`) or black (a `shade`),
 * mixed as light and not as the numbers that stand for it, as PowerPoint
 * does. Mixed as numbers, a table's bands came out a good deal darker than
 * PowerPoint's (#b4c7e7 where it draws #cfd5ea), and so did shaded colours.
 */
function mixed(color: [number, number, number], share: number, white: number): [number, number, number] {
  const light = (v: number) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
  const level = (l: number) => 255 * (l <= 0.0031308 ? 12.92 * l : 1.055 * l ** (1 / 2.4) - 0.055);
  const part = Math.min(1, Math.max(0, share));
  return color.map((v) => level(light(v) * part + white * (1 - part))) as [number, number, number];
}

export function tinted(color: [number, number, number], share: number): [number, number, number] {
  return mixed(color, share, 1);
}

/** The colour a fill or colour element says, as `#rrggbb`. */
export function colourOf(element: XmlElement | null, theme: Theme): string | undefined {
  if (!element) return undefined;
  const choice = childElements(element).find((c) => ['srgbClr', 'schemeClr', 'sysClr', 'prstClr'].includes(c.local));
  if (!choice) return undefined;
  let value: string | undefined;
  if (choice.local === 'srgbClr') value = attr(choice, 'val');
  else if (choice.local === 'sysClr') value = attr(choice, 'lastClr');
  else if (choice.local === 'prstClr') value = { black: '000000', white: 'ffffff', red: 'ff0000', blue: '0000ff', green: '008000' }[attr(choice, 'val') ?? ''];
  else {
    const name = attr(choice, 'val') ?? '';
    const mapped = { bg1: 'lt1', tx1: 'dk1', bg2: 'lt2', tx2: 'dk2' }[name] ?? name;
    value = theme.colors.get(mapped);
  }
  if (!value || !/^[0-9a-f]{6}$/i.test(value)) return undefined;
  let color = rgb(value.toLowerCase());
  const mod = num(attr(firstChild(choice, 'lumMod'), 'val'));
  const off = num(attr(firstChild(choice, 'lumOff'), 'val'));
  if (mod !== undefined || off !== undefined) color = luminance(color, (mod ?? 100_000) / 100_000, (off ?? 0) / 100_000);
  const shade = num(attr(firstChild(choice, 'shade'), 'val'));
  if (shade !== undefined) color = mixed(color, shade / 100_000, 0);
  const tint = num(attr(firstChild(choice, 'tint'), 'val'));
  if (tint !== undefined) color = tinted(color, tint / 100_000);
  return hex(color);
}
