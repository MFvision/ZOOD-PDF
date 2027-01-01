import { describe, expect, it } from 'vitest';
import { createRuntime, handleRequest, parseReplaceResult } from '../core/handlers';
import { createMockModule } from '../core/mock';
import type { ResultMap } from '../core/protocol';
import type { CoreDocument, CoreModule, ParagraphInfo, RenderedPage, TextLine } from '../core/types';
import { applyEdit, EMPTY_EDIT_STACK, redo, undo } from './editStack';

/**
 * The edit path end to end, with the core mocked at the module boundary: no
 * WASM, no worker, just the protocol the UI actually speaks.
 */

interface ReplaceCall {
  page: number;
  para: number;
  text: string;
  fontBytes: number;
}

/** Records what the UI asked the core to do, and reports a font substitution. */
function recordingModule(substituted: boolean): { module: CoreModule; calls: ReplaceCall[] } {
  const calls: ReplaceCall[] = [];
  const paragraph = (index: number, text: string): ParagraphInfo => ({
    index,
    text,
    x: 72,
    y: 100 + index * 120,
    width: 451,
    height: 96,
    direction: 'rtl',
    alignment: 'justify',
    font_size: 13,
    line_count: 4,
    font_family: 'Noto Naskh Arabic',
    font_weight: 700,
    font_italic: false,
    font_class: 'serif',
    own_font: false,
    reach: new Float32Array([0, 9.5, 0, 1]),
    free: () => undefined,
  });
  const texts = ['الفقرة الأولى', 'الفقرة الثانية'];
  const document: CoreDocument = {
    page_count: () => 3,
    page_size: () => Float32Array.of(595, 842),
    render_page: () => ({ width: 1, height: 1, rgba: new Uint8Array(4), free: () => undefined }) as RenderedPage,
    extract_text: () => texts.join('\n'),
    text_lines: (): TextLine[] => [],
    search: () => Uint32Array.of(),
    metadata: () => '{"pages":3,"encrypted":false}',
    paragraphs: () => texts.map((text, index) => paragraph(index, text)),
    add_text: () => undefined,
    replace_paragraph: (page, para, text, font) => {
      calls.push({ page, para, text, fontBytes: font.byteLength });
      texts[para] = text;
      return JSON.stringify({ lines_drawn: 4, font_substituted: substituted });
    },
    save: () => new TextEncoder().encode(`%PDF edits:${calls.length}`),
    call: () => {
      throw new Error('E_UNKNOWN_OP: not in this test');
    },
    free: () => undefined,
  };
  const call_static = () => {
    throw new Error('E_UNKNOWN_OP: not in this test');
  };
  return { module: { version: () => 'test-0', Document: { open: () => document }, call_static }, calls };
}

function openWith(module: CoreModule) {
  const runtime = createRuntime(module, { kind: 'mock', version: 'test-0' });
  const opened = handleRequest(runtime, { id: 1, kind: 'open', bytes: new ArrayBuffer(4) })
    .result as ResultMap['open'];
  return { runtime, doc: opened.doc };
}

const FONT = new ArrayBuffer(128);

describe('paragraph editing over the worker protocol', () => {
  it('reads paragraph boxes as plain data with the core geometry intact', () => {
    const { runtime, doc } = openWith(recordingModule(false).module);
    const paragraphs = handleRequest(runtime, { id: 2, kind: 'paragraphs', doc, index: 0 })
      .result as ResultMap['paragraphs'];
    expect(paragraphs).toHaveLength(2);
    expect(paragraphs[0]).toEqual({
      index: 0,
      text: 'الفقرة الأولى',
      x: 72,
      y: 100,
      width: 451,
      height: 96,
      direction: 'rtl',
      alignment: 'justify',
      fontSize: 13,
      lineCount: 4,
      // The face the file names, for the host that must find a font.
      fontFamily: 'Noto Naskh Arabic',
      fontWeight: 700,
      fontItalic: false,
      fontClass: 'serif',
      ownFont: false,
      reach: [0, 9.5, 0, 1],
      // This core does not say, so the words can be moved and are the page's own.
      movable: true,
      added: false,
      run: null,
    });
  });

  it('passes the editing font through and reports a substitution', () => {
    const { module, calls } = recordingModule(true);
    const { runtime, doc } = openWith(module);
    const result = handleRequest(runtime, {
      id: 2,
      kind: 'replace_paragraph',
      doc,
      index: 1,
      para: 0,
      text: 'نصٌّ جديد',
      font: FONT,
    }).result as ResultMap['replace_paragraph'];
    expect(result).toEqual({ linesDrawn: 4, fontSubstituted: true, shrunk: false, overflowed: false });
    expect(calls).toEqual([{ page: 1, para: 0, text: 'نصٌّ جديد', fontBytes: 128 }]);
  });

  it('undo and redo put back copies of the file, so wrapped text is never drawn twice (D6)', () => {
    // A page as the core splits it: a paragraph that wraps (three words to a
    // line here) comes back as one paragraph per line, which is what changed the numbering in D6.
    let paragraphs = ['إقرار وتعهد', 'الفقرة التالية'];
    const save = () => new TextEncoder().encode(JSON.stringify(paragraphs));
    const open = (bytes: Uint8Array) => {
      paragraphs = JSON.parse(new TextDecoder().decode(bytes)) as string[];
    };
    const replace = (index: number, text: string) => {
      const words = text.split(' ');
      const lines: string[] = [];
      for (let at = 0; at < words.length; at += 3) lines.push(words.slice(at, at + 3).join(' '));
      paragraphs.splice(index, 1, ...lines);
    };
    const snapshots = new Map<number, Uint8Array>();

    // Commit, as `commitParagraph` does: the file as it was is kept first.
    const before = save();
    snapshots.set(1, before);
    replace(0, 'فقرة جديدة للاختبار رقم 123 مع English');
    expect(paragraphs).toHaveLength(4);
    const edited = [...paragraphs];
    let stack = applyEdit(EMPTY_EDIT_STACK, { page: 0, snapshot: 1, bytes: before.byteLength }, 50);

    // Undo and redo, as `restoreSnapshot` does: swap the file and the copy.
    const swap = (snapshot: number) => {
      const current = save();
      open(snapshots.get(snapshot)!);
      snapshots.set(snapshot, current);
    };
    const back = undo(stack)!;
    swap(back.change.snapshot);
    stack = back.stack;
    expect(paragraphs).toEqual(['إقرار وتعهد', 'الفقرة التالية']);
    const forward = redo(stack)!;
    swap(forward.change.snapshot);
    expect(paragraphs).toEqual(edited);
    expect(paragraphs.filter((line) => line === 'English')).toHaveLength(1);

    // The old way, for the record: replaying "paragraph 0" by text after the
    // wrap leaves the wrapped lines behind and draws the last one twice.
    open(new TextEncoder().encode(JSON.stringify(edited)));
    replace(0, 'إقرار وتعهد');
    replace(0, 'فقرة جديدة للاختبار رقم 123 مع English');
    expect(paragraphs.filter((line) => line === 'English')).toHaveLength(2);
  });

  it('returns save bytes that own a transferable buffer', () => {
    const { runtime, doc } = openWith(recordingModule(false).module);
    const { result, transfer } = handleRequest(runtime, { id: 3, kind: 'save', doc });
    const bytes = result as ResultMap['save'];
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(new TextDecoder().decode(bytes)).toBe('%PDF edits:0');
    expect(transfer).toEqual([bytes.buffer]);
  });

  it('the bundled mock core supports editing too, so ?core=mock stays usable', () => {
    const { runtime, doc } = openWith(createMockModule());
    const before = handleRequest(runtime, { id: 2, kind: 'paragraphs', doc, index: 0 })
      .result as ResultMap['paragraphs'];
    expect(before.length).toBeGreaterThan(0);
    handleRequest(runtime, {
      id: 3,
      kind: 'replace_paragraph',
      doc,
      index: 0,
      para: 0,
      text: 'مرحبًا',
      font: FONT,
    });
    const after = handleRequest(runtime, { id: 4, kind: 'paragraphs', doc, index: 0 })
      .result as ResultMap['paragraphs'];
    expect(after[0]?.text).toBe('مرحبًا');
  });
});

/** The operations on a block of text, as the interface asks for them (`text.*`, API.md). */
describe('text blocks over the worker protocol', () => {
  function open() {
    const { runtime, doc } = openWith(createMockModule());
    let id = 10;
    const list = (page = 0) =>
      handleRequest(runtime, { id: ++id, kind: 'paragraphs', doc, index: page }).result as ResultMap['paragraphs'];
    const call = <T,>(op: string, args: object, blobs: ArrayBuffer[] = []): T => {
      const { result } = handleRequest(runtime, { id: ++id, kind: 'call', doc, op, args: JSON.stringify(args), blobs });
      return JSON.parse((result as ResultMap['call']).json) as T;
    };
    return { runtime, doc, list, call };
  }

  it('a line added is a block of its own, moved by exactly what is asked and answering with its new place', () => {
    const { list, call } = open();
    const { para } = call<{ para: number }>('text.add', { page: 0, x: 80, y: 600, size: 14, text: 'Name' }, [FONT]);
    expect(list()[para]).toMatchObject({ text: 'Name', x: 80, y: 600, added: true, movable: true, lineCount: 1 });

    // Up past the page's own paragraphs: the list is in reading order, so its number changes.
    const moved = call<{ para: number }>('text.move', { page: 0, para, by: [12.5, -590] });
    expect(moved.para).toBe(0);
    expect(list()[0]).toMatchObject({ text: 'Name', x: 92.5, y: 10 });
    expect(list().filter((one) => one.text === 'Name')).toHaveLength(1);

    call('text.delete', { page: 0, para: moved.para });
    expect(list().some((one) => one.text === 'Name')).toBe(false);
  });

  it('Arabic starts at the point and runs to the left of it, and grows about its right edge', () => {
    const { list, call } = open();
    const { para } = call<{ para: number }>('text.add', { page: 0, x: 400, y: 600, size: 10, text: 'سلام' }, [FONT]);
    const line = list()[para]!;
    expect(line.direction).toBe('rtl');
    expect(line.x + line.width).toBe(400);
    const { para: now, fontSize } = call<{ para: number; fontSize: number }>('text.scale', { page: 0, para, factor: 1.5 });
    expect(fontSize).toBe(15);
    expect(list()[now]!.x + list()[now]!.width).toBe(400);
  });

  it('a change of words and a move are one call, and a longer line keeps its size', () => {
    const { list, call } = open();
    const { para } = call<{ para: number }>('text.add', { page: 0, x: 80, y: 600, size: 14, text: 'Name' }, [FONT]);
    const before = list()[para]!;
    const room = call<{ width: number; height: number }>('text.room', { page: 0, para });
    expect(room.width).toBeGreaterThan(before.width);
    expect(() => call('text.replace', { page: 0, para, text: 'Name and more' }, [])).toThrow(/E_OWN_FONT/);
    const done = call<{ para: number; shrunk: boolean }>('text.replace', { page: 0, para, text: 'Name and more', by: [0, -30] }, [FONT]);
    expect(done.shrunk).toBe(false);
    const after = list()[done.para]!;
    expect(after).toMatchObject({ text: 'Name and more', x: 80, y: 570, fontSize: 14, lineCount: 1 });
    expect(after.height).toBe(before.height);
  });

  it('a width the person chose is where the words wrap', () => {
    const { list, call } = open();
    const { para } = call<{ para: number }>('text.add', { page: 0, x: 80, y: 600, size: 10, text: 'one two three' }, [FONT]);
    const { para: now } = call<{ para: number }>('text.replace', { page: 0, para, text: 'one two three', width: 40 }, [FONT]);
    expect(list()[now]).toMatchObject({ lineCount: 2, run: 40 });
    expect(list()[now]!.width).toBeLessThanOrEqual(40);
    // And stay so when the words are changed again.
    const { para: again } = call<{ para: number }>('text.replace', { page: 0, para: now, text: 'one two three four' }, [FONT]);
    expect(list()[again]).toMatchObject({ lineCount: 3, run: 40 });
  });

  it('new text of several lines is one block, and wraps only where it is told to', () => {
    const { list, call } = open();
    const { para } = call<{ para: number }>('text.add', { page: 0, x: 400, y: 600, size: 10, text: 'سطر أول\nوسطر ثان' }, [FONT]);
    expect(list()[para]).toMatchObject({ text: 'سطر أول\nوسطر ثان', lineCount: 2, height: 24, run: null });
    expect(list()[para]!.x + list()[para]!.width).toBe(400);
    const wide = call<{ para: number }>('text.add', { page: 0, x: 80, y: 640, size: 10, text: 'one two three', width: 40 }, [FONT]);
    expect(list()[wide.para]).toMatchObject({ x: 80, lineCount: 2, run: 40, fontSize: 10 });
  });

  it('lines the person ended each run on into the free room', () => {
    const { list, call } = open();
    const { para } = call<{ para: number }>('text.add', { page: 0, x: 80, y: 600, size: 10, text: 'one' }, [FONT]);
    expect(list()[para]!.run).toBeNull();
    const { para: now } = call<{ para: number }>('text.replace', { page: 0, para, text: 'one\nand another line' }, [FONT]);
    expect(list()[now]).toMatchObject({ text: 'one\nand another line', lineCount: 2, run: null });
  });

  it("a scan's words cannot be moved and say so, and can be deleted", () => {
    const { list, call } = open();
    expect(list(2)[0]).toMatchObject({ movable: false });
    expect(() => call('text.move', { page: 2, para: 0, by: [5, 5] })).toThrow(/E_PICTURE/);
    const count = list(2).length;
    call('text.delete', { page: 2, para: 0 });
    expect(list(2)).toHaveLength(count - 1);
  });

  it('what a save kept is there when it is opened again, which is what Undo puts back', () => {
    const { runtime, doc, list, call } = open();
    const before = handleRequest(runtime, { id: 1, kind: 'save', doc }).result as ResultMap['save'];
    call('text.add', { page: 0, x: 80, y: 600, size: 14, text: 'Name' }, [FONT]);
    const after = handleRequest(runtime, { id: 2, kind: 'save', doc }).result as ResultMap['save'];
    const reopen = (bytes: Uint8Array) => {
      const opened = handleRequest(runtime, { id: 3, kind: 'open', bytes: bytes.slice().buffer }).result as ResultMap['open'];
      return handleRequest(runtime, { id: 4, kind: 'paragraphs', doc: opened.doc, index: 0 }).result as ResultMap['paragraphs'];
    };
    expect(reopen(before).some((one) => one.text === 'Name')).toBe(false);
    expect(reopen(after)).toEqual(list());
  });
});

describe('replace_paragraph result parsing', () => {
  it('reads the core JSON', () => {
    expect(parseReplaceResult('{"lines_drawn":3,"font_substituted":false}')).toEqual({
      linesDrawn: 3,
      shrunk: false,
      overflowed: false,
      fontSubstituted: false,
    });
  });

  it('assumes a substitution when the answer cannot be read, never the reverse', () => {
    expect(parseReplaceResult('not json').fontSubstituted).toBe(true);
    expect(parseReplaceResult('{}').fontSubstituted).toBe(false);
    expect(parseReplaceResult('{}').linesDrawn).toBe(0);
  });
});
