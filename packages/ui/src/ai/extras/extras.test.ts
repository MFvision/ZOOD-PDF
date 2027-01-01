import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import type { TextLineData } from '../../core/types';
import type { FormModel } from '../../forms/formTypes';
import type { LayerWord } from '../../ocr/layer';
import { preflightFor } from '../preflight';
import { claudeRequest, localRequest } from '../providers';
import { fillPrompt, fillableFields, labelFor, parseFill } from './formFill';
import { jsonIn } from './json';
import { applyChanges, changesOf, pageText, parseFix } from './ocrFix';
import { parsePii } from './pii';
import { PACKAGE, SPREADSHEET, validate } from '../../export/ooxml.testing';
import type { TableItem } from '../../export/tables';
import { parseTables, tableOf, toCsv, toXlsx } from './tables';
import type { Table } from './tables';

const word = (text: string, x: number): LayerWord => ({ text, bbox: [x, 100, x + 40, 120] });

describe('an answer that should be data', () => {
  it('is read from bare JSON, a code fence, or after a local model thinks aloud', () => {
    expect(jsonIn('{"a":1}')).toEqual({ a: 1 });
    expect(jsonIn('Here it is:\n```json\n{"a": [1, 2]}\n```')).toEqual({ a: [1, 2] });
    expect(jsonIn('<think>{"no": 1}</think>{"yes": 2}')).toEqual({ yes: 2 });
    expect(jsonIn('no JSON at all')).toBeNull();
  });
});

describe('OCR post-correction', () => {
  const words = [word('وراق ', 400), word('محزر ', 340), word('ملفات', 280), word('PDF ', 220), word('مفتوح', 160)];

  it("sends the page's text as it was read, lines kept", () => {
    expect(pageText(words)).toBe('وراق محزر ملفات\nPDF مفتوح');
  });

  it('finds each corrected word, and writes it back over the box it was read from', () => {
    const corrected = parseFix('{"pages":[{"page":1,"text":"وراق محرّر ملفات\\nPDF مفتوح"},{"page":9,"text":"x"}]}', [1]);
    expect([...(corrected ?? new Map()).keys()]).toEqual([1]);
    const changes = changesOf(1, words, corrected!.get(1)!);
    expect(changes).toEqual([{ page: 1, start: 1, end: 2, before: 'محزر', after: 'محرّر' }]);
    const fixed = applyChanges(words, changes);
    expect(fixed[1]).toEqual({ text: 'محرّر ', bbox: [340, 100, 380, 120] });
    expect(fixed.map((w) => w.text.trim())).toEqual(['وراق', 'محرّر', 'ملفات', 'PDF', 'مفتوح']);
  });

  it('joins split words over their boxes, dropping what the correction drops', () => {
    const split = [word('مست ', 300), word('ندات ', 250), word('x ', 200), word('هنا', 150)];
    const changes = changesOf(1, split, 'مستندات هنا');
    const fixed = applyChanges(split, changes);
    expect(fixed.map((w) => w.text.trim())).toEqual(['مستندات', 'هنا']);
    // The joined word lies over every box it replaces.
    expect(fixed[0]?.bbox).toEqual([200, 100, 340, 120]);
    // Nothing chosen: the words as they were.
    expect(applyChanges(split, [])).toEqual(split);
  });

  it('refuses an answer that is not corrected pages', () => {
    expect(parseFix('I cannot help with that.', [1])).toBeNull();
    expect(parseFix('{"pages":[{"page":"one","text":1}]}', [1])).toBeNull();
  });
});

describe('smart form fill', () => {
  const lines: TextLineData[] = [
    { text: 'الجنسية:', x: 495, y: 228, width: 52, height: 17, direction: 'rtl' },
    { text: 'البريد الإلكتروني:', x: 455, y: 264, width: 92, height: 17, direction: 'rtl' },
    { text: 'Far away on the page', x: 60, y: 700, width: 200, height: 17, direction: 'ltr' },
  ];

  it("finds a field's label where an Arabic reader looks for it: to its right on the same line", () => {
    expect(labelFor([44, 224, 397, 253], lines)).toBe('الجنسية:');
    expect(labelFor([44, 263, 397, 292], lines)).toBe('البريد الإلكتروني:');
    expect(labelFor([44, 500, 397, 520], lines)).toBe('');
  });

  /** A line as drawn: each run at its x, 6 points a char, the gaps between them read as one space. */
  const drawn = (runs: [string, number][], direction: 'ltr' | 'rtl' = 'ltr', y = 100) => {
    const text = runs.map(([words]) => words).join(' ');
    const spans = runs.flatMap(([words, x], i): [number, number][] => {
      const chars = [...words].map((_, n): [number, number] =>
        direction === 'ltr' ? [x + n * 6, x + n * 6 + 6] : [x - n * 6 - 6, x - n * 6],
      );
      return i < runs.length - 1 ? [...chars, [chars.at(-1)![1], chars.at(-1)![1]]] : chars;
    });
    const xs = spans.flat();
    return { text, x: Math.min(...xs), y, width: Math.max(...xs) - Math.min(...xs), height: 14, direction, spans };
  };
  const field = (name: string, rect: [number, number, number, number], value = '') =>
    ({ name, type: 'text', value, tooltip: null, readOnly: false, widgets: [{ page: 0, rect }] }) as unknown as FormModel['fields'][number];
  const labels = (fields: FormModel['fields'], ...on: ReturnType<typeof drawn>[]) =>
    fillableFields({ fields } as FormModel, () => on).map((one) => one.label);

  it('gives each field of a line its own words, in both directions (A8)', () => {
    const line = drawn([['Date of birth:', 20], ['Phone:', 230], ['Email:', 400]]);
    const boxes = [field('a', [110, 98, 220, 116]), field('b', [270, 98, 380, 116]), field('c', [440, 98, 560, 116])];
    expect(labels(boxes, line)).toEqual(['Date of birth:', 'Phone:', 'Email:']);
    // The blanks to write on are part of the line, and what one field holds is no label of the next.
    const filled = drawn([['Date of birth:', 20], ['Riyadh', 120], ['Phone:', 230], ['________', 280]]);
    expect(labels([field('a', [110, 98, 220, 116], 'Riyadh'), boxes[1]!], filled)).toEqual(['Date of birth:', 'Phone:']);
    const arabic = drawn([['الاسم', 560], ['الجوال', 300]], 'rtl');
    expect(labels([field('a', [340, 98, 520, 116]), field('b', [80, 98, 255, 116])], arabic)).toEqual(['الاسم', 'الجوال']);
  });

  it('does not take the label of the line above for its own (A8: E-mail was filled with the phone)', () => {
    const above = drawn([['Phone:', 200]], 'ltr', 134);
    const own = drawn([['Email', 49]], 'ltr', 175);
    expect(labels([field('phone', [242, 133, 346, 149]), field('email', [198, 168, 551, 198])], above, own)).toEqual(['Phone:', 'Email']);
  });

  it('is not put off by a tick box standing in the line', () => {
    const line = drawn([['الجنسية:', 547]], 'rtl');
    const tick = { ...field('male', [480, 98, 495, 112]), type: 'checkbox' } as FormModel['fields'][number];
    expect(labels([field('a', [44, 96, 397, 120]), tick], line)).toEqual(['الجنسية:']);
  });

  it('prefers the label across a wide column to a title, or another field’s words, just above', () => {
    const title = drawn([['نموذج طلب', 420]], 'rtl', 73);
    const name = drawn([['الاسم:', 547], ['محمد', 390]], 'rtl', 100);
    const id = drawn([['الهوية:', 547], ['1098', 390]], 'rtl', 135);
    const boxes = [field('a', [44, 96, 397, 124], 'محمد'), field('b', [44, 131, 397, 159], '1098')];
    expect(labels(boxes, title, name, id)).toEqual(['الاسم:', 'الهوية:']);
  });

  it('leaves a second box after one label without it, and reads headings column by column', () => {
    const line = drawn([['Phone:', 20]]);
    expect(labels([field('code', [60, 98, 90, 116]), field('rest', [95, 98, 200, 116])], line)).toEqual(['Phone:', '']);
    const heads = drawn([['Phone', 20], ['Email', 220]]);
    expect(labels([field('a', [20, 120, 180, 138]), field('b', [220, 120, 380, 138])], heads)).toEqual(['Phone', 'Email']);
  });

  it("marks the fields under a heading about somebody else, or on a line after their name: asked, never ticked (A33)", () => {
    const at = (words: string, y: number) => ({ text: words, x: 20, y, width: words.length * 6, height: 14, direction: 'ltr' as const });
    const on = [at('Full name:', 60), at('Mobile:', 90), at('Guarantor details', 130), at('Name:', 160), at('Mobile:', 190), at('Employment details', 230), at('Email:', 260)];
    const fields = [60, 90, 160, 190, 260].map((y, i) => field(`f${i}`, [110, y - 2, 300, y + 16]));
    expect(fillableFields({ fields } as FormModel, () => on).map((one) => one.asked ?? false)).toEqual([false, false, true, true, false]);
  });

  // The owner's page is filled in by the owner, unless the form has a tenant's page too (A35).
  it('under a heading ZOOD does not know the boxes are asked, and so are two sides of one agreement on two pages', () => {
    const at = (words: string, y: number) => ({ text: words, x: 20, y, width: words.length * 6, height: 14, direction: 'ltr' as const });
    const asked = (...headings: string[]) => {
      const fields = headings.map((_, page) => {
        const one = field(`f${page}`, [110, 88, 300, 106]);
        return { ...one, widgets: one.widgets.map((widget) => ({ ...widget, page })) };
      });
      return fillableFields({ fields } as FormModel, (page) => [at(headings[page]!, 60), at('Mobile:', 90)]).map((one) => one.asked ?? false);
    };
    expect(asked('Notary')).toEqual([true]);
    expect(asked('Owner')).toEqual([false]);
    expect(asked('Owner', 'Tenant')).toEqual([true, true]);
  });

  // A37: each of these is what a form calls the person who fills it in, and both had their details ticked (2026-12-31).
  describe('two parts of one form that each ask for the same detail', () => {
    /** Each part is a heading and its labels, one under another; "[]" before a line is a tick box with those words. Which boxes are asked, part by part. */
    const asked = (...parts: [heading: string, ...labels: string[]][]) => {
      const on: ReturnType<typeof at>[] = [];
      const fields: FormModel['fields'] = [];
      const at = (words: string, y: number) => {
        const rtl = /[؀-ۿ]/.test(words);
        return { text: words, x: rtl ? 480 - words.length * 6 : 20, y, width: words.length * 6, height: 14, direction: rtl ? ('rtl' as const) : ('ltr' as const) };
      };
      let y = 30;
      const own = parts.map(([heading, ...labels]) => {
        if (heading) on.push(at(heading, (y += 50)));
        return labels.map((label) => {
          y += 30;
          if (label.startsWith('[]')) {
            on.push({ ...at(label.slice(2), y), x: 40 });
            fields.push({ ...field(`tick${y}`, [20, y, 32, y + 12]), type: 'checkbox' });
            return null;
          }
          const line = at(label, y);
          on.push(line);
          fields.push(field(`f${y}`, line.direction === 'rtl' ? [160, y - 2, 380, y + 16] : [150, y - 2, 370, y + 16]));
          return `f${y}`;
        });
      });
      const got = new Map(fillableFields({ fields } as FormModel, () => on).map((one) => [one.name, one.asked ?? false]));
      return own.map((names) => names.filter((name) => name !== null).map((name) => got.get(name)));
    };
    const both = ['Name:', 'Mobile:'];
    const all = ['الاسم:', 'رقم الجوال:'];

    it.each([['Policy holder', 'Insured'], ['Patient', 'Insured'], ['Student', 'Employee'], ['Card holder', 'Passenger']])('under "%s" and "%s" neither is ticked', (first, second) =>
      expect(asked([first, ...both], [second, ...both])).toEqual([[true, true], [true, true]]),
    );
    it.each([['المريض', 'المؤمن له'], ['المريض', 'الموظف'], ['صاحب الوثيقة', 'المؤمن له']])('under «%s» and «%s» neither is ticked', (first, second) =>
      expect(asked([first, ...all], [second, ...all])).toEqual([[true, true], [true, true]]),
    );
    it('the owner is asked where somebody is insured, or holds the account', () => {
      for (const other of ['المؤمن له', 'صاحب الحساب', 'صاحب الوثيقة']) {
        expect([other, asked(['المالك', ...all], [other, ...all])[0]]).toEqual([other, [true, true]]);
        expect([other, asked([other, ...all], ['المالك', ...all])[1]]).toEqual([other, [true, true]]);
      }
    });
    it('under "Your details" or "Applicant" the person\'s own stay ticked, and the other part is asked', () => {
      expect(asked(['Your details', ...both], ['Patient', ...both])).toEqual([[false, false], [true, true]]);
      expect(asked(['المستفيد من الخدمة'], ['بيانات المريض', ...all], ['مقدم الطلب', ...all])).toEqual([[], [true, true], [false, false]]);
    });
    // A38: in English "Co-applicant" was known; «المشارك» alone is a participant, who is the person.
    it.each(['مقدم الطلب المشارك', 'بيانات مقدم الطلب المشارك', 'مقدمة الطلب المشاركة', 'المتقدم المشارك', 'مقدم الطلب الثاني', 'مقدم الطلب الإضافي', 'مقدم طلب ثان', 'مقدم الطلب 2', 'مقدم الطلب (ب)', 'صاحب الطلب الثاني', 'صاحب الحساب المشارك', 'المؤمن له المشارك', 'الموظف الثاني'])(
      'under «مقدم الطلب» the person\'s own are ticked, and under «%s» asked',
      (second) => expect(asked(['مقدم الطلب', ...all], [second, ...all])).toEqual([[false, false], [true, true]]),
    );
    it('a participant, and the first of two who apply, are the person', () => {
      for (const heading of ['المشارك', 'بيانات المشارك', 'الموظف المشارك', 'الطالب المشارك', 'مقدم الطلب الأول', 'مقدم الطلب الرئيسي', 'مقدم الطلب', 'صاحب الطلب']) expect([heading, asked([heading, ...all])]).toEqual([heading, [[false, false]]]);
    });
    // A39: «المشترك» is "joint" too, and a subscriber by itself, who is the person.
    it.each([
      ['مقدم الطلب', 'مقدم الطلب المشترك'], ['مقدم الطلب', 'مقدمة الطلب المشتركة'], ['المتقدم', 'المتقدم المشترك'], ['العميل', 'العميل المشترك'], ['العميل', 'العميل المشارك'],
      ['صاحب الحساب', 'صاحب الحساب المشترك'], ['صاحب الحساب', 'صاحب الحساب المشارك'], ['المؤمن له', 'المؤمن له المشترك'],
    ])('under «%s» the person\'s own are ticked, and under «%s» asked, in either order', (first, second) => {
      expect(asked([first, ...all], [second, ...all])).toEqual([[false, false], [true, true]]);
      expect(asked([second, ...all], [first, ...all])).toEqual([[true, true], [false, false]]);
    });
    it('a subscriber, and who takes part in something, are the person; the thing itself is not', () => {
      const own = ['المشترك', 'بيانات المشترك', 'صاحب الحساب المشترك', 'المتدرب المشارك في البرنامج', 'المشارك في الفعالية', 'المشاركة في الورشة', 'الموظف المشارك في المسابقة'];
      for (const heading of own) expect([heading, asked([heading, ...all])]).toEqual([heading, [[false, false]]]);
      for (const heading of ['Program participant', 'Event attendee', 'Participant in the workshop', 'Course participants']) expect([heading, asked([heading, ...both])]).toEqual([heading, [[false, false]]]);
      for (const heading of ['Program', 'Event', 'Course', 'Program coordinator', 'Event host']) expect([heading, asked([heading, ...both])]).toEqual([heading, [[true, true]]]);
      for (const heading of ['البرنامج', 'الفعالية', 'منسق البرنامج', 'المتحدث في الفعالية']) expect([heading, asked([heading, ...all])]).toEqual([heading, [[true, true]]]);
    });
    // A40: what has a name of its own. A form for one of them is still the person's.
    it('under a course or a hospital the name is the course\'s or the hospital\'s', () => {
      for (const heading of ['الدورة', 'بيانات الدورة', 'الدورة التدريبية', 'معلومات الدورة المطلوبة', 'الدورة الأولى', 'الدورات التدريبية', 'تاريخ الدورة', 'بيانات المستشفى', 'معلومات العيادة', 'بيانات المركز', 'بيانات المبنى']) expect([heading, asked([heading, ...all])]).toEqual([heading, [[true, true]]]);
      for (const heading of ['Course details', 'Hospital details', 'Clinic information', 'Centre details', 'Building details']) expect([heading, asked([heading, ...both])]).toEqual([heading, [[true, true]]]);
      for (const heading of ['طلب دورة تدريبية', 'تسجيل في دورة', 'نموذج الدورة', 'بيانات المسجل في الدورة', 'بيانات المتدرب والدورة', 'تقييم الدورة', 'بيانات البنك', 'زيارة المستشفى', 'مريض المستشفى']) expect([heading, asked([heading, ...all])]).toEqual([heading, [[false, false]]]);
      for (const heading of ['Course registration', 'Hospital visit', 'Clinic patient', 'Hospital admission form']) expect([heading, asked([heading, ...both])]).toEqual([heading, [[false, false]]]);
    });
    it('who subscribes to something is the person, and the thing itself is not', () => {
      for (const heading of ['المشترك في الخدمة', 'بيانات المشتركة في الخدمة', 'الموظف المشترك في التأمين', 'المشترك في التأمين الطبي', 'المشارك في التأمين', 'المشترك في النادي', 'المشترك في البرنامج']) expect([heading, asked([heading, ...all])]).toEqual([heading, [[false, false]]]);
      for (const heading of ['Service subscriber', 'Subscriber to the service', 'Insurance subscriber', 'Insurance member']) expect([heading, asked([heading, ...both])]).toEqual([heading, [[false, false]]]);
      for (const heading of ['الخدمة', 'مقدم الخدمة', 'التأمين', 'شركة التأمين', 'النادي', 'موظف التأمين', 'المشرف على الخدمة']) expect([heading, asked([heading, ...all])]).toEqual([heading, [[true, true]]]);
      for (const heading of ['Service', 'Service provider', 'Insurance']) expect([heading, asked([heading, ...both])]).toEqual([heading, [[true, true]]]);
    });
    it('only what both ask for is asked', () => {
      expect(asked(['Patient', 'Name:', 'Email:'], ['Insured', 'Name:', 'Mobile:'])).toEqual([[true, false], [true, false]]);
    });
    it('the labels say it as headings do', () => {
      expect(asked(['', 'Patient name:', 'Mobile:', 'Employee name:', 'Mobile:', 'Email:'])).toEqual([[true, true, true, true, false]]);
      expect(asked(['', 'اسم المريض:', 'اسم الموظف:'])).toEqual([[true, true]]);
    });
    it('the same person named twice, or signing at the end, stays ticked', () => {
      expect(asked(['Employee details', ...both], ['Employee contact information', ...both])).toEqual([[false, false], [false, false]]);
      expect(asked(['Personal details', ...both], ['Employee declaration', 'Name:'])).toEqual([[false, false], [false]]);
      expect(asked(['Patient', ...both], ['Contact details', ...both])).toEqual([[false, false], [false, false]]);
      expect(asked(['الموظف', ...all], ['بيانات الموظفة', ...all])).toEqual([[false, false], [false, false]]);
    });
    it('the words beside a tick box are no heading', () => {
      expect(asked(['', '[]Interview', ...both])).toEqual([[false, false]]);
      expect(asked(['Notary', ...both])).toEqual([[true, true]]);
    });
  });

  it('a form named after a doctor or a manager is still the person\'s to fill in', () => {
    const at = (words: string, y: number) => ({ text: words, x: 20, y, width: words.length * 6, height: 14, direction: 'ltr' as const });
    for (const title of ['Doctor visit form', 'Manager training registration']) {
      const on = [at(title, 20), at('Full name:', 60), at('Mobile:', 90)];
      const fields = [60, 90].map((y, i) => field(`f${i}`, [110, y - 2, 300, y + 16]));
      expect([title, fillableFields({ fields } as FormModel, () => on).map((one) => one.asked ?? false)]).toEqual([title, [false, false]]);
    }
  });

  it('sends only the fields a person can type into, and the details', () => {
    const model = {
      xfa: 'none',
      order: [],
      notRun: [],
      fields: [
        { name: 'nationality', type: 'text', value: '', tooltip: null, readOnly: false, widgets: [{ page: 0, rect: [44, 224, 397, 253] }] },
        { name: 'locked', type: 'text', value: 'x', tooltip: null, readOnly: true, widgets: [{ page: 0, rect: [0, 0, 1, 1] }] },
        { name: 'agree', type: 'checkbox', value: '', tooltip: null, readOnly: false, widgets: [{ page: 0, rect: [0, 0, 1, 1] }] },
      ],
    } as unknown as FormModel;
    const fields = fillableFields(model, () => lines);
    expect(fields).toEqual([{ name: 'nationality', label: 'الجنسية:', current: '', page: 1 }]);
    const prompt = fillPrompt(fields, '  جنسيتي سعودية  ');
    expect(prompt.user).toContain('- name: "nationality" | label: "الجنسية:" | now: "" | page 1');
    expect(prompt.user).toContain('<details>\nجنسيتي سعودية\n</details>');
    expect(prompt.schema).toBeDefined();
    // The preflight counts what goes: the fields and the details, from the page they are on.
    const preflight = preflightFor(
      { provider: 'claude', model: 'claude-sonnet-5' },
      { kind: 'fill', fields, details: 'جنسيتي سعودية' },
      { sent: [], left: [], characters: 0 },
      { lang: 'ar', pageCount: 3, budget: 150_000 },
    );
    expect(preflight.pages).toEqual([1]);
    expect(preflight.characters).toBe(preflight.prompt.user.length);
    expect(preflight.empty).toBe(false);
  });

  it('keeps only values for fields that exist, each once', () => {
    const fields = [{ name: 'nationality', label: '', current: '', page: 1 }];
    expect(parseFill('{"values":[{"field":"nationality","value":" سعودي "},{"field":"nationality","value":"x"},{"field":"password","value":"y"}]}', fields)).toEqual([
      { field: 'nationality', value: 'سعودي' },
    ]);
    expect(parseFill('nope', fields)).toBeNull();
  });
});

describe('personal information', () => {
  it('keeps findings on real pages, each once, with a kind it knows', () => {
    const items = parsePii(
      '{"items":[{"page":1,"text":"محمد عبد الله","kind":"name"},{"page":1,"text":"محمد عبد الله","kind":"name"},{"page":7,"text":"x","kind":"name"},{"page":2,"text":"0501234567","kind":"weird"}]}',
      3,
    );
    expect(items).toEqual([
      { page: 1, text: 'محمد عبد الله', kind: 'name' },
      { page: 2, text: '0501234567', kind: 'other' },
    ]);
  });
});

describe('tables', () => {
  const answer = JSON.stringify({
    tables: [{ page: 1, title: 'الفاتورة', rows: [['الصنف', 'الكمية', 'السعر'], ['قلم', '٣', '١٢٫٥٠'], ['دفتر', '2'], ['رقم الحساب', 'SA0380000000608010167519', '']] }],
  });
  const named = (table: Table, k: number) => table.title || `Table ${k + 1}`;

  it('are read, rows made even', () => {
    const [table] = parseTables(answer, 2) ?? [];
    expect(table?.rows[2]).toEqual(['دفتر', '2', '']);
    expect(parseTables('{"tables":[{"page":5,"title":"","rows":[["a"]]}]}', 2)).toEqual([]);
  });

  it('become CSV a spreadsheet program reads as UTF-8', () => {
    const csv = toCsv({ page: 1, title: '', rows: [['a,b', 'قال "نعم"'], ['1', '']] });
    expect(csv).toBe('\uFEFF"a,b","قال ""نعم"""\r\n1,\r\n');
  });

  it("become a workbook through the Excel export's writer: a sheet each, right to left when Arabic, numbers as numbers", () => {
    const tables = parseTables(answer, 2)!;
    const workbook = toXlsx([...tables, { page: 2, title: '', rows: [['Item', 'Amount'], ['Pens', '4']] }], named);
    const files = unzipSync(workbook);
    // Valid SpreadsheetML, as the Excel export's own parts are checked.
    for (const [path, bytes] of Object.entries(files)) {
      if (path.endsWith('.xml') || path.endsWith('.rels')) expect(validate(strFromU8(bytes), path.endsWith('.rels') ? PACKAGE : SPREADSHEET), path).toEqual([]);
    }
    const first = strFromU8(files['xl/worksheets/sheet1.xml']!);
    expect(first).toContain('rightToLeft="1"');
    // ١٢٫٥٠ is the number 12.5, and ٣ is 3.
    expect(first).toMatch(/<c r="C2"[^>]*><v>12\.5<\/v><\/c>/);
    expect(first).toMatch(/<c r="B2"[^>]*><v>3<\/v><\/c>/);
    expect(first).toContain('الصنف');
    // An account number stays text.
    expect(first).toContain('SA0380000000608010167519');
    expect(first).not.toMatch(/<v>3800000000608010167519<\/v>/);
    expect(strFromU8(files['xl/worksheets/sheet2.xml']!)).not.toContain('rightToLeft="1"');
    const book = strFromU8(files['xl/workbook.xml']!);
    expect(book).toContain('name="الفاتورة"');
    expect(book).toContain('name="Table 2"');
  });

  it("found by the core: in reading order, and the core's own table (merged cells and all) goes to the workbook", () => {
    const item: TableItem = {
      kind: 'table',
      ruled: true,
      direction: 'rtl',
      widths: [60, 80, 120],
      rows: [
        [{ text: 'الإجمالي', rows: 1, columns: 1 }, { text: 'الكمية', rows: 1, columns: 1 }, { text: 'الوصف', rows: 1, columns: 1 }],
        [{ text: '1,200.00', rows: 1, columns: 2 }, null, { text: 'اشتراك سنوي', rows: 1, columns: 1 }],
      ],
    };
    const table = tableOf(item, 3);
    // Left to right as drawn; right to left as read: the description comes first.
    expect(table.rows).toEqual([
      ['الوصف', 'الكمية', 'الإجمالي'],
      ['اشتراك سنوي', '', '1,200.00'],
    ]);
    expect(table.page).toBe(3);
    const sheet = strFromU8(unzipSync(toXlsx([table], named))['xl/worksheets/sheet1.xml']!);
    expect(sheet).toContain('rightToLeft="1"');
    expect(sheet).toContain('<mergeCell ref="B2:C2"/>');
  });
});

describe('the shape of the answer is asked of each provider its own way', () => {
  const schema = { type: 'object', properties: {}, required: [], additionalProperties: false };
  const prompt = { system: 's', user: 'u', schema };

  it('Claude: structured outputs', () => {
    const body = JSON.parse(claudeRequest('k', 'claude-sonnet-5', prompt).body) as Record<string, unknown>;
    expect(body.output_config).toEqual({ format: { type: 'json_schema', schema } });
    const plain = JSON.parse(claudeRequest('k', 'claude-sonnet-5', { system: 's', user: 'u' }).body) as Record<string, unknown>;
    expect(plain.output_config).toBeUndefined();
  });

  it("Ollama's format, and an OpenAI-compatible server's response_format", () => {
    expect(JSON.parse(localRequest('ollama', 'http://localhost:11434', 'm', prompt).body).format).toEqual(schema);
    expect(JSON.parse(localRequest('openai', 'http://localhost:1234/v1', 'm', prompt).body).response_format).toEqual({
      type: 'json_schema',
      json_schema: { name: 'answer', strict: true, schema },
    });
  });
});
