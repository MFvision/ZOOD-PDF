"""Temporary: every reading of a page's lines said in the log."""
p = 'packages/ui/src/ocr/engine.ts'
s = open(p).read()
a = "      words = checked.map(({ word }) => word);\n"
assert s.count(a) == 1
s = s.replace(a, """      const zz = (lines: readonly (readonly LineWord[])[]) => lines.map((l) => l.map((w) => `${w.text}@${Math.round(w.confidence)}`).join(' '));
      console.log('ZZ ' + JSON.stringify({ numbers: numbers.unclear, codes: codes.unclear, lines: boxes.length, said: zz(byLine).map((t, k) => [t, zz(numbers.byLine)[k], zz(codes.byLine)[k], checked.filter((c) => c.word.line === k).map((c) => c.word.text + (c.unclear ? '?' : '')).join(' ')].filter((u, i, all) => i === 0 || u !== all[i - 1]).join(' > ')).filter((t) => /\\d|[A-Za-z]/.test(t)) }));
""" + a)
open(p, 'w').write(s)
