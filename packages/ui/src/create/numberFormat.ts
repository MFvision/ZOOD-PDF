/**
 * Excel's number formats: a format code read once into its sections, then
 * each value written as Excel shows it.
 *
 * Read: the four sections (positive, negative, zero, text) and conditions
 * (`[>=1000]`); `0`, `#` and `?`; grouping and scaling commas; percent;
 * exponents, engineering ones too; fractions; literals in quotes, after a
 * backslash or bare; `_x` and `*x`; currency and locale brackets
 * (`[$SAR-401]`, `[$-2000401]`: Arabic-Indic digits); colours; dates, times,
 * elapsed `[h]`, `[m]`, `[s]`, fractions of a second, AM/PM; `General`; `@`.
 *
 * Not as Excel: `*x` does not fill the column (a repeated space is one
 * space, any other repeated character is left out) and `_x` is a plain
 * space, trimmed at the ends; a Hijri date is written `1448-05-19` whatever
 * order its code asks for.
 */

type Token =
  | { t: 'literal'; v: string }
  | { t: 'digit'; v: '0' | '#' | '?' }
  | { t: 'point' | 'comma' | 'percent' | 'slash' | 'text' | 'general' }
  | { t: 'exponent'; plus: boolean }
  /** `y`, `m`, `d`, `h`, `s`, `b` (Buddhist year) or `n` (minutes: an `m` beside hours or seconds), and how many letters. */
  | { t: 'date'; v: string; n: number }
  | { t: 'elapsed'; v: 'h' | 'm' | 's'; n: number }
  /** `.000` after seconds: how many digits. */
  | { t: 'fraction'; n: number }
  | { t: 'half'; short: boolean; lower: boolean };

interface Section {
  kind: 'number' | 'date' | 'text' | 'general' | 'fraction';
  tokens: Token[];
  condition?: { op: string; limit: number };
  /** An index into Excel's 64 old colours. */
  colour?: number;
  /** A language tag from `[$-401]` or `[$-ar-SA]`: names of months and days. */
  language?: string;
  /** The code point of the digit zero, when not a Western one. */
  zero?: number;
  hijri?: boolean;
  /**
   * Written without a minus sign: the section is for every negative number
   * and no other, or for some of them and has a sign or `(` of its own.
   */
  unsigned?: boolean;
  /** Names of months and days, once asked for. */
  names?: Map<string, string>;
}

/** A format code, read. */
export interface NumberShape {
  /** What its first section shows. */
  kind: 'general' | 'number' | 'percent' | 'date' | 'text';
  /** Dates in the Hijri calendar: Excel's `B2` prefix, or a `[$-…]` locale whose calendar is 06. */
  hijri?: boolean;
  /** The sections numbers are shown by, at most three. */
  numbers: Section[];
  /** The section text is shown by; without one, text is shown as it is. */
  text?: Section;
}

export interface Shown {
  text: string;
  /** The section's colour, `[Red]`, as an index into Excel's 64 old colours. */
  colour?: number;
}

/** The longest code Excel allows; a longer one is not one of its own. */
const MAX_CODE = 255;
/** The most letters a format may make of one cell: as many as Excel shows in one. */
const MAX_SHOWN = 1_024;
/** What Excel fills a cell with when it holds a date it cannot show. */
const HASHES = '########';
/** 31 December 9999. */
const LAST_DAY = 2_958_466;

const COLOURS: Record<string, number> = { black: 0, white: 1, red: 2, green: 3, blue: 4, yellow: 5, magenta: 6, cyan: 7 };

/** The languages of Excel's locale numbers that name months differently, by their low two bytes. */
const LANGUAGES: Record<number, string> = {
  0x0401: 'ar-SA', 0x0801: 'ar-IQ', 0x0c01: 'ar-EG', 0x1001: 'ar-LY', 0x1401: 'ar-DZ', 0x1801: 'ar-MA', 0x1c01: 'ar-TN', 0x2001: 'ar-OM',
  0x2401: 'ar-YE', 0x2801: 'ar-SY', 0x2c01: 'ar-JO', 0x3001: 'ar-LB', 0x3401: 'ar-KW', 0x3801: 'ar-AE', 0x3c01: 'ar-BH', 0x4001: 'ar-QA',
  0x0404: 'zh-TW', 0x0804: 'zh-CN', 0x0407: 'de-DE', 0x040a: 'es-ES', 0x0c0a: 'es-ES', 0x080a: 'es-MX', 0x040c: 'fr-FR', 0x0c0c: 'fr-CA',
  0x0410: 'it-IT', 0x0411: 'ja-JP', 0x0412: 'ko-KR', 0x0413: 'nl-NL', 0x0415: 'pl-PL', 0x0416: 'pt-BR', 0x0816: 'pt-PT', 0x0419: 'ru-RU',
  0x041e: 'th-TH', 0x041f: 'tr-TR', 0x0420: 'ur-PK', 0x0421: 'id-ID', 0x0422: 'uk-UA', 0x0429: 'fa-IR', 0x042a: 'vi-VN', 0x0439: 'hi-IN',
};

/** A code cut at its semicolons, those in quotes, brackets and after `\`, `_` or `*` left alone. */
function sectionsOf(code: string): string[] {
  const out: string[] = [];
  let from = 0;
  for (let k = 0; k < code.length; k += 1) {
    const c = code[k]!;
    if (c === '\\' || c === '_' || c === '*') k += 1;
    else if (c === '"' || c === '[') {
      const end = code.indexOf(c === '"' ? '"' : ']', k + 1);
      if (end < 0) break;
      k = end;
    } else if (c === ';') {
      out.push(code.slice(from, k));
      from = k + 1;
    }
  }
  out.push(code.slice(from));
  return out;
}

/** What `[…]` says, put on the section; the text it shows, if it is a currency. */
function readBracket(inner: string, section: Section): string {
  if (inner.startsWith('$')) {
    const cut = inner.indexOf('-');
    const locale = cut < 0 ? '' : inner.slice(cut + 1);
    const number = /^(?:.*,)?([0-9a-f]{3,8})$/i.exec(locale)?.[1];
    if (number) {
      const value = parseInt(number, 16);
      section.language = LANGUAGES[value & 0xffff];
      const digits = value >>> 24;
      if (digits === 2) section.zero = 0x0660;
      else if (digits === 3) section.zero = 0x06f0;
      if (((value >>> 16) & 0xff) === 6) section.hijri = true;
    }
    const tag = locale.split(',')[0]!;
    if (/^[a-z]{2,3}(-[a-z]{4})?-[a-z]{2}$/i.test(tag)) section.language = tag;
    return inner.slice(1, cut < 0 ? undefined : cut);
  }
  const condition = /^(<=|>=|<>|<|>|=)\s*(-?\d{1,30}(?:\.\d{1,30})?(?:e[+-]?\d{1,3})?)$/i.exec(inner.trim());
  if (condition) section.condition = { op: condition[1]!, limit: Number(condition[2]) };
  const colour = /^colou?r\s*(\d{1,2})$/i.exec(inner.trim());
  if (colour && Number(colour[1]) >= 1 && Number(colour[1]) <= 56) section.colour = Number(colour[1]) + 7;
  else if (Object.hasOwn(COLOURS, inner.trim().toLowerCase())) section.colour = COLOURS[inner.trim().toLowerCase()];
  return '';
}

function readSection(code: string): Section {
  const section: Section = { kind: 'number', tokens: [] };
  // First what is quoted, escaped or in brackets; the rest letter by letter.
  const parts: (Token | string)[] = [];
  for (let k = 0; k < code.length; k += 1) {
    const c = code[k]!;
    if (c === '"') {
      const end = code.indexOf('"', k + 1);
      parts.push({ t: 'literal', v: code.slice(k + 1, end < 0 ? undefined : end) });
      k = end < 0 ? code.length : end;
    } else if (c === '\\') {
      parts.push({ t: 'literal', v: code[k + 1] ?? '' });
      k += 1;
    } else if (c === '_' || c === '*') {
      // A minus sign stays by its number: `-* 0.00` is -5.00, not - 5.00.
      const before = parts.at(-1);
      const joined = c === '*' && (typeof before === 'string' ? before : before?.t === 'literal' ? before.v : '').endsWith('-');
      if (c === '_' || (code[k + 1] === ' ' && !joined)) parts.push({ t: 'literal', v: ' ' });
      k += 1;
    } else if (c === '[') {
      const end = code.indexOf(']', k + 1);
      const inner = code.slice(k + 1, end < 0 ? undefined : end);
      const elapsed = /^(h+|m+|s+)$/i.exec(inner);
      if (elapsed) parts.push({ t: 'elapsed', v: inner[0]!.toLowerCase() as 'h', n: inner.length });
      else {
        const symbol = readBracket(inner, section);
        if (symbol) parts.push({ t: 'literal', v: symbol });
      }
      k = end < 0 ? code.length : end;
    } else parts.push(c);
  }
  // Letters of a date count as such only where no digit is asked for, save after a second's point.
  const bare = parts.map((p) => (typeof p === 'string' ? p : p.t === 'elapsed' ? '\uE000' : '\uE001')).join('');
  const plain = bare.replace(/general/gi, '');
  const isDate = /[ymdhs\uE000]/i.test(plain) && !/[0#?]/.test(plain.replace(/([s\uE000])\.0+/gi, '$1'));
  const at = bare.toLowerCase();
  const { tokens } = section;
  for (let k = 0; k < parts.length; k += 1) {
    const p = parts[k]!;
    if (typeof p !== 'string') {
      tokens.push(p);
      continue;
    }
    const c = at[k]!;
    if (at.startsWith('general', k)) {
      tokens.push({ t: 'general' });
      k += 6;
    } else if (p === '@') tokens.push({ t: 'text' });
    else if (isDate) {
      const half = /^(am\/pm|a\/p)/.exec(at.slice(k, k + 5))?.[0];
      const last = tokens.at(-1);
      let n = 1;
      while (at[k + n] === c) n += 1;
      if (half) {
        tokens.push({ t: 'half', short: half === 'a/p', lower: half === 'a/p' && p === 'a' });
        k += half.length - 1;
      } else if (c === 'b' && n === 1 && (at[k + 1] === '1' || at[k + 1] === '2')) {
        // B1: Gregorian; B2: Hijri.
        if (at[k + 1] === '2') section.hijri = true;
        k += 1;
      } else if ('ymdhsb'.includes(c)) {
        tokens.push({ t: 'date', v: c, n });
        k += n - 1;
      } else if (c === 'e') {
        // The year of an East Asian era, as the common one.
        tokens.push({ t: 'date', v: 'y', n: 4 });
        k += n - 1;
      } else if (c === 'g') k += n - 1;
      else if (c === '.' && at[k + 1] === '0' && ((last?.t === 'date' && last.v === 's') || last?.t === 'elapsed')) {
        const zeros = /^0+/.exec(at.slice(k + 1))![0].length;
        tokens.push({ t: 'fraction', n: zeros });
        k += zeros;
      } else tokens.push({ t: 'literal', v: p });
    } else if (c === '0' || c === '#' || c === '?') tokens.push({ t: 'digit', v: c });
    else if (c === '.' && !tokens.some((x) => x.t === 'point' || x.t === 'exponent')) tokens.push({ t: 'point' });
    else if (c === ',') tokens.push({ t: 'comma' });
    else if (c === '%') tokens.push({ t: 'percent' });
    else if (c === '/') tokens.push({ t: 'slash' });
    else if (c === 'e' && (at[k + 1] === '+' || at[k + 1] === '-') && !tokens.some((x) => x.t === 'exponent')) {
      tokens.push({ t: 'exponent', plus: at[k + 1] === '+' });
      k += 1;
    } else tokens.push({ t: 'literal', v: p });
  }
  if (isDate) {
    section.kind = 'date';
    minutes(tokens);
  } else if (tokens.some((x) => x.t === 'general')) section.kind = 'general';
  else if (tokens.some((x) => x.t === 'text')) section.kind = 'text';
  else if (fractionAt(tokens)) section.kind = 'fraction';
  return section;
}

/** An `m` or `mm` after hours or before seconds is minutes. */
function minutes(tokens: Token[]): void {
  const times = tokens.filter((x): x is Extract<Token, { t: 'date' | 'elapsed' }> => x.t === 'date' || x.t === 'elapsed');
  times.forEach((x, k) => {
    if (x.t === 'date' && x.v === 'm' && x.n <= 2 && (times[k - 1]?.v === 'h' || times[k + 1]?.v === 's')) x.v = 'n';
  });
}

/** A format code, read into its sections. */
export function readFormat(code: string | undefined): NumberShape {
  const general: Section = { kind: 'general', tokens: [{ t: 'general' }] };
  if (!code || code.length > MAX_CODE || /^general$/i.test(code)) return { kind: 'general', numbers: [general] };
  const all = sectionsOf(code).slice(0, 4).map(readSection);
  let text: Section | undefined;
  if (all.length === 4) text = all.pop();
  else if (all.at(-1)!.kind === 'text') text = all.pop();
  const numbers = all.length > 0 ? all : [general];
  const shape: NumberShape = { kind: 'number', numbers, ...(text ? { text } : {}) };
  // Numbers either side of each condition's limit, of both signs: enough to tell which ones a section is for.
  const sizes = [1e-300, 1e300, ...numbers.flatMap((s) => (s.condition?.limit ? [1 - 1e-9, 1, 1 + 1e-9].map((k) => Math.abs(s.condition!.limit) * k) : []))];
  const positive = new Set(sizes.map((v) => sectionFor(v, numbers)));
  const negative = new Set(sizes.map((v) => sectionFor(-v, numbers)));
  for (const s of numbers) {
    const written = s.tokens.some((x) => x.t === 'literal' && /[-(]/.test(x.v));
    s.unsigned = !positive.has(s) && (negative.size === 1 || written);
  }
  const first = numbers[0]!;
  if (all.length === 0) shape.kind = 'text';
  else if (first.kind === 'date' || first.kind === 'general') shape.kind = first.kind;
  else if (first.tokens.some((x) => x.t === 'percent')) shape.kind = 'percent';
  if (first.kind === 'date' && first.hijri && first.tokens.some((x) => x.t === 'date' && 'ymdb'.includes(x.v))) shape.hijri = true;
  return shape;
}

function meets(value: number, { op, limit }: { op: string; limit: number }): boolean {
  if (op === '<') return value < limit;
  if (op === '<=') return value <= limit;
  if (op === '>') return value > limit;
  if (op === '>=') return value >= limit;
  return op === '=' ? value === limit : value !== limit;
}

/** The section a number is shown by; undefined where each has a condition and it meets none. */
function sectionFor(value: number, sections: readonly Section[]): Section | undefined {
  const [first, second, third] = sections as [Section, Section?, Section?];
  if (!first.condition && !second?.condition) {
    if (!second) return first;
    if (value < 0) return second;
    return value > 0 || !third ? first : third;
  }
  if (meets(value, first.condition ?? { op: third ? '>' : '>=', limit: 0 })) return first;
  if (!second) return undefined;
  // The second has all the rest when it is the last, else the negative ones.
  if (meets(value, second.condition ?? (third ? { op: '<', limit: 0 } : { op: '<', limit: Infinity }))) return second;
  return third;
}

/** A number of 15 digits, as Excel keeps them: `digits` with the decimal point after the first `point` of them. */
interface Decimal {
  digits: string;
  point: number;
}

function decimalOf(value: number): Decimal {
  if (value === 0) return { digits: '0', point: 1 };
  const [mantissa, exponent] = value.toExponential(14).split('e') as [string, string];
  return { digits: mantissa.replace('.', ''), point: Number(exponent) + 1 };
}

/** Rounded half up to `places` decimals: its whole part (empty for 0) and its decimals. */
function rounded(value: Decimal, places: number): { whole: string; decimals: string } {
  // A zero in front, so rounding up always has where to carry to.
  const lead = Math.max(0, 1 - value.point);
  const digits = `0${'0'.repeat(lead)}${value.digits}`;
  const point = value.point + lead + 1;
  const keep = point + places;
  const kept = [...digits.slice(0, keep).padEnd(keep, '0')];
  if ((digits[keep] ?? '0') >= '5') {
    let k = keep - 1;
    while (kept[k] === '9') {
      kept[k] = '0';
      k -= 1;
    }
    kept[k] = String(Number(kept[k]) + 1);
  }
  const text = kept.join('');
  return { whole: text.slice(0, point).replace(/^0+/, ''), decimals: text.slice(point) };
}

type Digit = '0' | '#' | '?';

/** Each placeholder's digits for a whole number, right to left; the first takes what is left over. */
function placeWhole(whole: string, places: readonly Digit[], grouped = false): string[] {
  const firstZero = places.indexOf('0');
  return places.map((place, i) => {
    const from = places.length - 1 - i;
    let out = '';
    for (let k = i === 0 ? Math.max(from, whole.length - 1) : from; k >= from; k -= 1) {
      const digit = whole[whole.length - 1 - k];
      if (digit === undefined && !(firstZero >= 0 && i >= firstZero)) {
        if (place === '?') out += ' ';
        continue;
      }
      out += digit ?? '0';
      if (grouped && k > 0 && k % 3 === 0) out += ',';
    }
    return out;
  });
}

function placeDecimals(decimals: string, places: readonly Digit[]): string[] {
  let last = places.lastIndexOf('0');
  for (let k = 0; k < decimals.length; k += 1) if (decimals[k] !== '0') last = Math.max(last, k);
  return places.map((place, k) => (k <= last ? decimals[k]! : place === '?' ? ' ' : ''));
}

const placesOf = (tokens: readonly Token[]) => tokens.flatMap((x) => (x.t === 'digit' ? [x.v] : []));

function writeNumber(value: number, tokens: readonly Token[]): string {
  const exponentAt = tokens.findIndex((x) => x.t === 'exponent');
  const end = exponentAt < 0 ? tokens.length : exponentAt;
  const pointAt = tokens.findIndex((x) => x.t === 'point');
  const wholeEnd = pointAt < 0 ? end : pointAt;
  const wholePlaces = placesOf(tokens.slice(0, wholeEnd));
  const decimalPlaces = pointAt < 0 ? [] : placesOf(tokens.slice(pointAt, end));
  // A comma between digits groups them; one after the last divides by a thousand.
  const kinds = tokens.map((x) => x.t);
  const lastWhole = kinds.slice(0, wholeEnd).lastIndexOf('digit');
  const lastDigit = kinds.slice(0, end).lastIndexOf('digit');
  let grouped = false;
  let shift = 0;
  let seen = false;
  tokens.forEach((x, k) => {
    if (x.t === 'digit') seen = true;
    else if (x.t === 'percent') shift += 2;
    else if (x.t === 'comma' && seen && k < end) {
      if (k < lastWhole) grouped = true;
      else if (k < wholeEnd || k > lastDigit) shift -= 3;
    }
  });
  const decimal = decimalOf(value);
  if (value !== 0) decimal.point += shift;
  let exponent = 0;
  let parts: { whole: string; decimals: string };
  if (exponentAt < 0) parts = rounded(decimal, decimalPlaces.length);
  else {
    // `##0.0E+0` goes up by threes: as many as it has places before the point.
    const step = Math.max(1, wholePlaces.length);
    const scale = () => {
      const power = value === 0 ? 0 : decimal.point - 1;
      const over = ((power % step) + step) % step;
      exponent = power - over;
      return rounded({ digits: decimal.digits, point: over + 1 }, decimalPlaces.length);
    };
    parts = scale();
    if (parts.whole.length > step) {
      // 9.99 rounded to 10.0: one more of the exponent.
      decimal.digits = '1';
      decimal.point += 1;
      parts = scale();
    }
  }
  const wholes = placeWhole(parts.whole, wholePlaces, grouped);
  const decimals = placeDecimals(parts.decimals, decimalPlaces);
  const powers = exponentAt < 0 ? [] : placeWhole(String(Math.abs(exponent)), placesOf(tokens.slice(exponentAt)));
  let out = '';
  tokens.forEach((x, k) => {
    if (x.t === 'literal') out += x.v;
    else if (x.t === 'digit') out += (k < wholeEnd ? wholes : k < end ? decimals : powers).shift() ?? '';
    else if (x.t === 'point') out += `${wholePlaces.length === 0 ? parts.whole : ''}.`;
    else if (x.t === 'percent') out += '%';
    else if (x.t === 'slash') out += '/';
    else if (x.t === 'exponent') out += `E${exponent < 0 ? '-' : x.plus ? '+' : ''}`;
  });
  return out;
}

/** Where a fraction is in a section: its numerator's places, its `/`, and where its denominator ends. */
function fractionAt(tokens: readonly Token[]): { from: number; slash: number; to: number; fixed: number } | null {
  const slash = tokens.findIndex((x) => x.t === 'slash');
  if (slash < 1 || tokens.some((x) => x.t === 'point' || x.t === 'exponent')) return null;
  let from = slash;
  while (from > 0 && tokens[from - 1]!.t === 'digit') from -= 1;
  let to = slash + 1;
  let fixed = '';
  const next = tokens[to];
  if (next?.t === 'literal' && /^[1-9]$/.test(next.v)) {
    // `?/16`, `?/100`: that denominator and no other.
    for (; to < tokens.length; to += 1) {
      const x = tokens[to]!;
      if (x.t !== 'literal' && x.t !== 'digit') break;
      if (!/^\d$/.test(x.v)) break;
      fixed += x.v;
    }
  } else while (tokens[to]?.t === 'digit') to += 1;
  if (from === slash || to === slash + 1 || fixed.length > 7) return null;
  return { from, slash, to, fixed: Number(fixed) };
}

/** The fraction nearest `value` (0 to 1) with a denominator of at most `max`. */
function nearest(value: number, max: number): [number, number] {
  let [p0, q0, p1, q1] = [0, 1, 1, 0];
  let rest = value;
  for (let k = 0; k < 40; k += 1) {
    const whole = Math.floor(rest);
    if (whole * q1 + q0 > max) {
      // The next step is too fine: as far towards it as fits, if that is nearer.
      const part = Math.floor((max - q0) / q1);
      const [p, q] = [part * p1 + p0, part * q1 + q0];
      return Math.abs(value - p / q) < Math.abs(value - p1 / q1) ? [p, q] : [p1, q1];
    }
    [p0, q0, p1, q1] = [p1, q1, whole * p1 + p0, whole * q1 + q0];
    if (rest - whole < 1e-9 || Math.abs(value - p1 / q1) < 1e-13) break;
    rest = 1 / (rest - whole);
  }
  return [p1, q1];
}

function writeFraction(value: number, tokens: readonly Token[]): string {
  const { from, slash, to, fixed } = fractionAt(tokens)!;
  const wholePlaces = placesOf(tokens.slice(0, from));
  const over = placesOf(tokens.slice(from, slash));
  const under = placesOf(tokens.slice(slash, to));
  let whole = Math.floor(value);
  const rest = value - whole;
  const [part, q] = fixed ? [Math.floor(rest * fixed + 0.5), fixed] : nearest(rest, 10 ** Math.min(7, under.length) - 1);
  let p = part;
  if (wholePlaces.length === 0) {
    p += whole * q;
    whole = 0;
  } else if (p >= q) {
    whole += 1;
    p = 0;
  }
  const digits = (n: number) => (n === 0 ? '' : n.toFixed(0));
  const bare = wholePlaces.length > 0 && p === 0 && !over.includes('0');
  const wholes = placeWhole(whole === 0 && bare ? '0' : digits(whole), wholePlaces);
  const show = (n: number, places: readonly Digit[]) => placeWhole(n.toFixed(0), places).join('').trim();
  let out = '';
  tokens.forEach((x, k) => {
    if (k >= from && k < to) {
      if (k === from && !bare) out += `${show(p, over)}/${fixed || show(q, under)}`;
    } else if (x.t === 'literal') out += x.v;
    else if (x.t === 'digit') out += wholes.shift() ?? '';
    else if (x.t === 'percent') out += '%';
  });
  return out;
}

/** General: at most eleven significant digits, as Excel shows in a cell. */
export function writeGeneral(value: number): string {
  const size = Math.abs(value);
  const text = Number(value.toPrecision(11)).toString();
  // A whole number of twelve digits or more has an exponent: its last digits are never shown as noughts.
  if (size < 99_999_999_999.5 && !text.includes('e')) return text;
  const [mantissa, power] = value.toExponential(5).split('e') as [string, string];
  const exponent = Number(power);
  return `${mantissa.replace(/\.?0+$/, '')}E${exponent < 0 ? '-' : '+'}${String(Math.abs(exponent)).padStart(2, '0')}`;
}

/** The name of a month (its first day given) or a day of the week, in the section's language. */
function nameOf(section: Section, date: number, part: 'month' | 'weekday', long: boolean): string {
  section.names ??= new Map();
  const day = new Date(date);
  const key = `${part}${long}${part === 'month' ? day.getUTCMonth() : day.getUTCDay()}`;
  let name = section.names.get(key);
  if (name === undefined) {
    const options: Intl.DateTimeFormatOptions = { [part]: long ? 'long' : 'short', timeZone: 'UTC' };
    try {
      name = new Intl.DateTimeFormat(`${section.language ?? 'en-US'}-u-ca-gregory-nu-latn`, options).format(day);
    } catch {
      name = new Intl.DateTimeFormat('en-US', options).format(day);
    }
    section.names.set(key, name);
  }
  return name;
}

const DAY = 86_400_000;
const pad = (n: number, width: number) => String(n).padStart(width, '0');

function writeDate(value: number, section: Section, from1904: boolean): string {
  // Excel shows no date before its first (it does count back from 1904), nor any past the year 9999.
  const size = Math.abs(value);
  if ((value < 0 && !from1904) || size + (from1904 ? 1462 : 0) >= LAST_DAY) return HASHES;
  const { tokens } = section;
  const places = Math.min(9, Math.max(0, ...tokens.map((x) => (x.t === 'fraction' ? x.n : 0))));
  // Seconds are rounded to what is shown of them; without them the minute, hour or day is the one it is still in
  // (a thousandth of a second short of the next is only how the number is kept).
  const unit = 10 ** places;
  const seconds = Number((size * 86_400).toPrecision(15));
  const ticks = tokens.some((x) => (x.t === 'date' || x.t === 'elapsed') && x.v === 's') ? Math.round(seconds * unit) : Math.floor(seconds + 0.0005);
  const whole = Math.floor(ticks / unit);
  const days = Math.floor(whole / 86_400);
  const clock = { h: Math.floor(whole / 3600) % 24, m: Math.floor(whole / 60) % 60, s: whole % 60 };
  const total = { h: Math.floor(whole / 3600), m: Math.floor(whole / 60), s: whole };
  // 1900's day 60 is Excel's own 29 February 1900, which never was, and its day 0 the "0 January".
  const real = from1904 ? days + 1462 : days < 60 ? days + 1 : days;
  const date = new Date((real - 25_569) * DAY);
  let [year, month, day] = [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()];
  if (!from1904 && days === 60) [month, day] = [2, 29];
  if (!from1904 && days === 0) [year, month, day] = [1900, 1, 0];
  // The day of the week goes by Excel's count, those two days in it.
  const weekday = Date.UTC(2023, 0, 1 + (((from1904 ? days + 1462 : days) + 6) % 7));
  const monthStart = Date.UTC(2023, month - 1, 1);
  const half = tokens.some((x) => x.t === 'half');
  const hour = half ? clock.h % 12 || 12 : clock.h;
  const digits = (text: string) => localDigits(text, section.zero);
  let out = value < 0 ? '-' : '';
  for (const x of tokens) {
    if (x.t === 'literal') out += x.v;
    else if (x.t === 'slash') out += '/';
    else if (x.t === 'elapsed') out += digits(pad(total[x.v], x.n));
    else if (x.t === 'fraction') out += `.${digits(pad(ticks % unit, places).padEnd(x.n, '0').slice(0, x.n))}`;
    else if (x.t === 'half') {
      if (section.language?.startsWith('ar') && !x.short) out += clock.h < 12 ? 'ص' : 'م';
      else {
        const name = clock.h < 12 ? 'A' : 'P';
        out += x.short ? (x.lower ? name.toLowerCase() : name) : `${name}M`;
      }
    } else if (x.t === 'date') {
      const two = x.n > 1 ? 2 : 1;
      if (x.v === 'y') out += digits(x.n > 2 ? pad(year, 4) : pad(year % 100, 2));
      else if (x.v === 'b') out += digits(x.n > 2 ? pad(year + 543, 4) : pad((year + 543) % 100, 2));
      else if (x.v === 'h') out += digits(pad(hour, two));
      else if (x.v === 'n') out += digits(pad(clock.m, two));
      else if (x.v === 's') out += digits(pad(clock.s, two));
      else if (x.n <= 2) out += digits(pad(x.v === 'm' ? month : day, two));
      else if (x.v === 'd') out += nameOf(section, weekday, 'weekday', x.n > 3);
      else if (x.n === 5) out += [...nameOf(section, monthStart, 'month', true)][0] ?? '';
      else out += nameOf(section, monthStart, 'month', x.n > 3);
    }
  }
  return out;
}

/** `text` with its Western digits as those that start at `zero`. */
export function localDigits(text: string, zero: number | undefined): string {
  return zero === undefined ? text : text.replace(/\d/g, (d) => String.fromCharCode(zero + Number(d)));
}

/** `text` behind a minus sign, after any space it starts with. */
const minus = (text: string) => text.replace(/^\s*/, '$&-');

/** A number as its format shows it. `hijri` writes a date in that calendar. */
export function writeValue(value: number, shape: NumberShape, from1904: boolean, hijri: (value: number, time: boolean) => string): Shown {
  if (!Number.isFinite(value)) return { text: String(value) };
  const section = sectionFor(value, shape.numbers);
  if (!section) return { text: writeGeneral(value) };
  let text: string;
  if (section.kind === 'date') {
    const dated = section.hijri && section.tokens.some((x) => x.t === 'date' && 'ymdb'.includes(x.v));
    const timed = section.tokens.some((x) => x.t === 'date' && 'hs'.includes(x.v));
    text = dated ? localDigits(hijri(value, timed), section.zero) : writeDate(value, section, from1904);
  } else {
    const size = Math.abs(value);
    if (section.kind === 'general') {
      const shown = localDigits(writeGeneral(size), section.zero);
      text = section.tokens.map((x) => (x.t === 'literal' ? x.v : x.t === 'general' ? shown : x.t === 'percent' ? '%' : '')).join('');
    } else {
      text = section.kind === 'fraction' ? writeFraction(size, section.tokens) : writeNumber(size, section.tokens);
      text = localDigits(text, section.zero);
    }
    if (value < 0 && !section.unsigned && section.tokens.length > 0) text = minus(text);
  }
  return { text: text.trim(), ...(section.colour !== undefined ? { colour: section.colour } : {}) };
}

/** Text as its cell's format shows it: `@" kg"` adds to it, `;;;` hides it. */
export function writeText(text: string, shape: NumberShape): Shown {
  const section = shape.text;
  if (!section) return { text };
  const places = section.tokens.filter((x) => x.t === 'text' || x.t === 'general').length;
  // A long text is shown as it is: a code of many `@` would copy it into every one.
  const asIs = section.tokens.length === 1 ? places === 1 : places > 0 && text.length > MAX_SHOWN;
  let shown = '';
  if (!asIs) {
    for (const x of section.tokens) {
      if (shown.length >= MAX_SHOWN) break;
      shown += x.t === 'literal' ? x.v : x.t === 'text' || x.t === 'general' ? text : '';
    }
  }
  return { text: asIs ? text : shown.slice(0, MAX_SHOWN).trim(), ...(section.colour !== undefined ? { colour: section.colour } : {}) };
}
