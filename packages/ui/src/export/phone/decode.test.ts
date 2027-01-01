import { describe, expect, it } from 'vitest';
import { PhoneTextDecoder, phoneAtob } from './decode';

/** Against this system's own, on every byte and on what is not text. */
describe('the iPhone engine’s stand-ins', () => {
  const every = Uint8Array.from({ length: 256 }, (_, k) => k);

  it('decode every byte of the one-byte encodings as a browser does', () => {
    for (const label of ['windows-1256', 'windows-1252', 'latin1']) {
      expect(new PhoneTextDecoder(label).decode(every), label).toBe(new TextDecoder(label).decode(every));
    }
    const arabic = Uint8Array.from([0xe3, 0xd1, 0xcd, 0xc8, 0xc7, 0x20, 0xac, 0xbf]);
    expect(new PhoneTextDecoder('iso-8859-6').decode(arabic)).toBe(new TextDecoder('iso-8859-6').decode(arabic));
  });

  it('decode Unicode, its marks and its mistakes as a browser does', () => {
    const texts = ['مرحبا بكم في زود 😀', '\uFEFFword', ''];
    for (const text of texts) expect(new PhoneTextDecoder().decode(new TextEncoder().encode(text))).toBe(text.replace('\uFEFF', ''));
    for (const [label, bytes] of [
      ['utf-16le', [0xff, 0xfe, 0x45, 0x06, 0x3d, 0xd8, 0x00, 0xde]],
      ['utf-16be', [0xfe, 0xff, 0x06, 0x45]],
    ] as const) {
      const data = Uint8Array.from(bytes);
      expect(new PhoneTextDecoder(label).decode(data)).toBe(new TextDecoder(label).decode(data));
    }
    const broken = [[0xc3], [0xe3, 0xd1, 0xcd], [0xc0, 0x80], [0xed, 0xa0, 0x80], [0xf4, 0x90, 0x80, 0x80], [0xe2, 0x82, 0x41], [0xff], [0xf0, 0x9f, 0x98]];
    for (const bytes of broken) {
      const data = Uint8Array.from(bytes);
      expect(new PhoneTextDecoder().decode(data), bytes.join()).toBe(new TextDecoder().decode(data));
      expect(() => new PhoneTextDecoder('utf-8', { fatal: true }).decode(data)).toThrow(TypeError);
    }
    expect(() => new PhoneTextDecoder('koi8-r')).toThrow(RangeError);
  });

  it('reads base64, and refuses what is not', () => {
    for (const text of ['', 'a', 'ab', 'abc', String.fromCharCode(...every)]) expect(phoneAtob(btoa(text))).toBe(text);
    expect(() => phoneAtob('a*b=')).toThrow();
  });
});
