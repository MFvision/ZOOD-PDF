import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { describe, expect, it } from 'vitest';
import { FIELD_OWN_GLOBAL, FIELD_SIZE_GLOBAL } from '../../vite/embedPatches';
import { FIELD_OWN_HOOK, FIELD_SIZE_HOOK, fieldTextSize, installFieldText } from './fieldText';
import type { FieldWidget } from './fieldText';

const field = (width: number, height: number, more: Partial<FieldWidget> = {}): FieldWidget => ({ rect: { size: { width, height } }, fontSize: 0, fontFamily: 4, field: {}, ...more });
/** Every letter half as wide as it is tall. */
const half = (_face: unknown, words: string) => words.length / 2;

describe('the size of the letters in a form field', () => {
  it("is the form's own where it gives one", () => {
    expect(fieldTextSize(field(100, 20, { fontSize: 9 }), 'Riyadh', half)).toBe(9);
  });

  it('fills the box with English, and goes smaller for a long answer', () => {
    expect(fieldTextSize(field(260, 20), 'Khalid', half)).toBe(14);
    expect(fieldTextSize(field(60, 20), 'Procurement department', half)).toBe(4);
  });

  it('is at most twelve for what the core draws, Arabic above all', () => {
    expect(fieldTextSize(field(260, 50), 'محمد', half)).toBe(12);
    expect(fieldTextSize(field(260, 12), 'محمد', half)).toBeCloseTo(6.9, 1);
    expect(fieldTextSize(field(260, 50, { field: { flag: 4096 } }), 'One\nTwo', half)).toBe(12);
  });

  it('fits one letter in each box of a field that has boxes', () => {
    expect(fieldTextSize(field(100, 20, { field: { flag: 1 << 24, maxLen: 10 } }), '12', half)).toBe(10);
  });

  // A browser takes no key in a box whose letters have no size.
  it('is never nothing, whatever a file says', () => {
    for (const size of [0, -3, Number.NaN, undefined]) {
      for (const [width, height] of [[0, 0], [1, 1], [Number.NaN, 20], [260, 20]] as const) {
        for (const words of ['', ' ', 'a', 'م', 'x'.repeat(100_000)]) expect(fieldTextSize(field(width, height, { fontSize: size }), words, half)).toBeGreaterThanOrEqual(4);
      }
    }
  });

  it('is asked for under the names the viewer knows, and taken away with the viewer', () => {
    expect([FIELD_SIZE_HOOK, FIELD_OWN_HOOK]).toEqual([FIELD_SIZE_GLOBAL, FIELD_OWN_GLOBAL]);
    const host = globalThis as Record<string, unknown>;
    let changed: (event: { annotationId: string; widget: FieldWidget }) => void = () => {};
    const form = { onFieldValueChange: (listener: typeof changed) => ((changed = listener), () => (changed = () => {})) };
    const remove = installFieldText({ getPlugin: () => ({ provides: () => form }) } as unknown as PluginRegistry);
    expect((host[FIELD_SIZE_GLOBAL] as (widget: FieldWidget, value: unknown) => number)(field(0, 0), null)).toBe(4);
    // Filled in, in a font of the form's own (-1) or a standard one.
    const own = host[FIELD_OWN_GLOBAL] as (id: string, widget?: FieldWidget) => boolean;
    changed({ annotationId: 'cut', widget: field(1, 1, { fontFamily: -1 }) });
    changed({ annotationId: 'helvetica', widget: field(1, 1) });
    expect(['cut', 'helvetica', 'untouched'].map((id) => own(id))).toEqual([true, false, false]);
    // Or come with the file, answered and without a picture of it.
    const came = (more: object) => own('came', field(1, 1, { fontFamily: -1, appearanceModes: 0, field: { value: 'Riyadh' }, ...more }));
    expect(came({})).toBe(true);
    expect([came({ appearanceModes: 1 }), came({ fontFamily: 4 }), came({ field: {} })]).toEqual([false, false, false]);
    remove();
    expect([host[FIELD_SIZE_GLOBAL], host[FIELD_OWN_GLOBAL]]).toEqual([undefined, undefined]);
  });
});
