/**
 * `TextDecoder` and `atob` for the iPhone's JavaScript engine, which has only
 * the language: the encodings Create reads (`create/text.ts`,
 * `create/html.ts`), decoded as a browser does (WHATWG Encoding).
 */

/** Bytes 128 to 255 of Windows-1256, the code page of older Arabic files. */
const WINDOWS_1256 =
  '\u20ac\u067e\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0679\u2039\u0152\u0686\u0698\u0688' +
  '\u06af\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u06a9\u2122\u0691\u203a\u0153\u200c\u200d\u06ba' +
  '\u00a0\u060c\u00a2\u00a3\u00a4\u00a5\u00a6\u00a7\u00a8\u00a9\u06be\u00ab\u00ac\u00ad\u00ae\u00af' +
  '\u00b0\u00b1\u00b2\u00b3\u00b4\u00b5\u00b6\u00b7\u00b8\u00b9\u061b\u00bb\u00bc\u00bd\u00be\u061f' +
  '\u06c1\u0621\u0622\u0623\u0624\u0625\u0626\u0627\u0628\u0629\u062a\u062b\u062c\u062d\u062e\u062f' +
  '\u0630\u0631\u0632\u0633\u0634\u0635\u0636\u00d7\u0637\u0638\u0639\u063a\u0640\u0641\u0642\u0643' +
  '\u00e0\u0644\u00e2\u0645\u0646\u0647\u0648\u00e7\u00e8\u00e9\u00ea\u00eb\u0649\u064a\u00ee\u00ef' +
  '\u064b\u064c\u064d\u064e\u00f4\u064f\u0650\u00f7\u0651\u00f9\u0652\u00fb\u00fc\u200e\u200f\u06d2';

/** The same of Windows-1252, which the web also means by latin1. */
const WINDOWS_1252 =
  '\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f' +
  '\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178' +
  '\u00a0\u00a1\u00a2\u00a3\u00a4\u00a5\u00a6\u00a7\u00a8\u00a9\u00aa\u00ab\u00ac\u00ad\u00ae\u00af' +
  '\u00b0\u00b1\u00b2\u00b3\u00b4\u00b5\u00b6\u00b7\u00b8\u00b9\u00ba\u00bb\u00bc\u00bd\u00be\u00bf' +
  '\u00c0\u00c1\u00c2\u00c3\u00c4\u00c5\u00c6\u00c7\u00c8\u00c9\u00ca\u00cb\u00cc\u00cd\u00ce\u00cf' +
  '\u00d0\u00d1\u00d2\u00d3\u00d4\u00d5\u00d6\u00d7\u00d8\u00d9\u00da\u00db\u00dc\u00dd\u00de\u00df' +
  '\u00e0\u00e1\u00e2\u00e3\u00e4\u00e5\u00e6\u00e7\u00e8\u00e9\u00ea\u00eb\u00ec\u00ed\u00ee\u00ef' +
  '\u00f0\u00f1\u00f2\u00f3\u00f4\u00f5\u00f6\u00f7\u00f8\u00f9\u00fa\u00fb\u00fc\u00fd\u00fe\u00ff';

const single = (upper: (byte: number) => number) => (bytes: Uint8Array) => {
  const units = new Uint16Array(bytes.length);
  for (let k = 0; k < bytes.length; k += 1) units[k] = bytes[k]! < 128 ? bytes[k]! : upper(bytes[k]!);
  return fromUnits(units);
};

function fromUnits(units: Uint16Array): string {
  let out = '';
  for (let k = 0; k < units.length; k += 8192) out += String.fromCharCode(...units.subarray(k, k + 8192));
  return out;
}

const utf16 = (big: boolean) => (bytes: Uint8Array) => {
  const units = new Uint16Array(Math.ceil(bytes.length / 2));
  for (let k = 0; k < units.length; k += 1) {
    const [a, b] = [bytes[2 * k]!, bytes[2 * k + 1]];
    units[k] = b === undefined ? 0xfffd : big ? (a << 8) | b : (b << 8) | a;
  }
  return fromUnits(units[0] === 0xfeff ? units.subarray(1) : units);
};

/** UTF-8; what is not is U+FFFD, or an error when `fatal`. */
function utf8(bytes: Uint8Array, fatal: boolean): string {
  let k = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  // Never more units than bytes.
  const units = new Uint16Array(bytes.length);
  let n = 0;
  while (k < bytes.length) {
    const lead = bytes[k]!;
    k += 1;
    if (lead < 0x80) {
      units[n] = lead;
      n += 1;
      continue;
    }
    let need = lead >= 0xc2 && lead <= 0xdf ? 1 : lead >= 0xe0 && lead <= 0xef ? 2 : lead >= 0xf0 && lead <= 0xf4 ? 3 : 0;
    let code = need === 1 ? lead & 0x1f : need === 2 ? lead & 0x0f : lead & 0x07;
    let whole = need > 0;
    // The second byte's range keeps out overlong forms, surrogates and what is past U+10FFFF.
    let [low, high] = [lead === 0xe0 ? 0xa0 : lead === 0xf0 ? 0x90 : 0x80, lead === 0xed ? 0x9f : lead === 0xf4 ? 0x8f : 0xbf];
    for (; need > 0; need -= 1) {
      const next = bytes[k];
      if (next === undefined || next < low || next > high) {
        whole = false;
        break;
      }
      code = (code << 6) | (next & 0x3f);
      k += 1;
      [low, high] = [0x80, 0xbf];
    }
    if (!whole) {
      if (fatal) throw new TypeError('not UTF-8');
      code = 0xfffd;
    }
    if (code > 0xffff) {
      units[n] = 0xd800 + ((code - 0x10000) >> 10);
      units[n + 1] = 0xdc00 + ((code - 0x10000) & 0x3ff);
      n += 2;
    } else {
      units[n] = code;
      n += 1;
    }
  }
  return fromUnits(units.subarray(0, n));
}

const arabic1256 = single((byte) => WINDOWS_1256.charCodeAt(byte - 128));
const latin = single((byte) => WINDOWS_1252.charCodeAt(byte - 128));
/** ISO-8859-6: Arabic letters in Unicode's own order. */
const iso6 = single((byte) => (byte === 0xa0 || byte === 0xa4 || byte === 0xad ? byte : byte > 0xa0 ? 0x0560 + byte : byte));

const DECODERS: Record<string, (bytes: Uint8Array, fatal: boolean) => string> = {
  'utf-8': utf8,
  utf8,
  'utf-16': utf16(false),
  'utf-16le': utf16(false),
  'utf-16be': utf16(true),
  'windows-1256': arabic1256,
  'cp1256': arabic1256,
  'x-cp1256': arabic1256,
  'iso-8859-6': iso6,
  'arabic': iso6,
  'windows-1252': latin,
  'cp1252': latin,
  'iso-8859-1': latin,
  'latin1': latin,
  'us-ascii': latin,
  'ascii': latin,
};

export class PhoneTextDecoder {
  readonly encoding: string;
  readonly fatal: boolean;
  constructor(label = 'utf-8', { fatal = false }: { fatal?: boolean } = {}) {
    this.encoding = label.trim().toLowerCase();
    this.fatal = fatal;
    if (!Object.hasOwn(DECODERS, this.encoding)) throw new RangeError(`no decoder for ${label}`);
  }
  decode(bytes: Uint8Array = new Uint8Array(0)): string {
    return DECODERS[this.encoding]!(bytes, this.fatal);
  }
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function phoneAtob(text: string): string {
  const clean = text.replace(/[\t\n\f\r ]/g, '').replace(/={1,2}$/, '');
  if (clean.length % 4 === 1 || /[^A-Za-z0-9+/]/.test(clean)) throw new Error('not base64');
  const out = new Uint16Array(Math.floor((clean.length * 3) / 4));
  let [bits, held, n] = [0, 0, 0];
  for (let k = 0; k < clean.length; k += 1) {
    held = ((held << 6) | BASE64.indexOf(clean[k]!)) & 0xffffff;
    bits += 6;
    if (bits < 8) continue;
    bits -= 8;
    out[n] = (held >> bits) & 0xff;
    n += 1;
  }
  return fromUnits(out);
}

/** Gives the engine what it lacks; a browser, or Node, keeps its own. */
export function fillIn(global: { TextDecoder?: unknown; atob?: unknown }): void {
  global.TextDecoder ??= PhoneTextDecoder;
  global.atob ??= phoneAtob;
}
