/**
 * A form as the questions a person would ask over the phone: its fields in
 * the order they are read on the page, each by the words printed beside it,
 * with what My details already knows for it.
 *
 * What it is not sure of it does not ask: a field with no words of its own,
 * a tick box whose words could be another box's, a password or a card. Nor
 * does it ever ask for what is the person's to give with their own hand: a
 * signature, or a tick that agrees to, declares or authorises something.
 * Those are named at the end, for the person to fill in (`left`).
 */
import type { CoreClient } from '../../core/client';
import { own } from '../../core/own';
import type { TextLineData } from '../../core/types';
import type { FormFieldInfo, FormModel, PageRect } from '../../forms/formTypes';
import { optionLabel } from '../../forms/formTypes';
import { fillableFields, linePieces } from '../extras/formFill';
import type { FillField, SpannedLine } from '../extras/formFill';
import { tooLong } from '../profile/fit';
import { isPrivate } from '../profile/learn';
import { fieldTarget, labelKey, nameWords, proposeFill, readLabel, titleAbout } from '../profile/wallet';
import type { Target, Wallet, WalletProfile } from '../profile/wallet';
import { choiceSaid } from './answers';
import { writtenDate } from './written';
import type { Takes, TextBox } from './written';

/** More questions than this is not a conversation; the rest of the form is left, and said to be. */
export const MAX_QUESTIONS = 200;
/** Choices offered at most: a list of every country is answered by name, not read out. */
const MAX_CHOICES = 400;

interface Asked {
  /** The fields it fills, for the outline on the page. */
  names: string[];
  /** The words the person is asked with. */
  label: string;
  /** Zero-based. */
  page: number;
  rect: PageRect;
}

export interface TextQuestion extends Asked {
  kind: 'text';
  takes: Takes;
  box: TextBox;
  /** The value My details has for it, as the box takes it, or ''. */
  known: string;
  target: Target | null;
  /** The field, for what is offered to be remembered; null for somebody else's detail. */
  lesson: { name: string; label: string; tooltip?: string } | null;
}

export interface TickQuestion extends Asked {
  kind: 'tick';
  set: Values;
}

export interface Choice {
  /** What the person reads and says. */
  label: string;
  /** What is written, as the view takes it; and the other name a file may know the same choice by. */
  set: Values;
  or?: Values;
}

export interface ChoiceQuestion extends Asked {
  kind: 'choice';
  choices: Choice[];
  /** The choice My details has for it, or null. */
  known: number | null;
  /** A drop-down that also takes other words: the field they are written in. */
  free: string | null;
}

export type Values = Readonly<Record<string, string>>;
export type Question = TextQuestion | TickQuestion | ChoiceQuestion;

/** Why a field is the person's to fill in. */
export type Why = 'sign' | 'agree' | 'private' | 'unclear' | 'many';
export interface Left extends Asked {
  why: Why;
}

export interface FormQuestions {
  questions: Question[];
  left: Left[];
}

/** Agreeing, declaring, authorising: the person's own act, like a signature. */
const AGREES = /(?:^| )(?:i )?(?:agree|agreed|consent|consents|declare|declaration|certify|confirm|acknowledge|acknowledgement|authori[sz]e|authori[sz]ation|accept|undertake|pledge|swear|terms|undersigned|اوافق|موافق|موافقه|الموافقه|اقر|اقرار|نقر|اتعهد|تعهد|اصرح|تصريح|افوض|تفويض|اوكد|اؤكد|نؤكد|اشهد|اقبل|الشروط|والشروط|الاحكام)(?: |$)/;
/** Names a form tool gives a box nobody named: no words to ask with. */
const NAMELESS = /^(?:(?:check ?box|radio ?button|tick ?box|box|radio|button|group|text ?field|text|field|combo ?box|drop ?down|list ?box|untitled|undefined|fill|topmostsubform|form\d*|page\d*)[\s\d._[\]-]*)+$/i;
const YES = /^(?:yes|y|نعم)$/;
const NO = /^(?:no|n|لا)$/;
/** What a drop-down shows before anything is chosen. */
const PLACEHOLDER = /^(?:(?:please )?(?:select|choose|pick)(?: .*)?|none selected|not selected|(?:يرجي )?(?:اختر|اختاري?|اختيار|حدد)(?: .*)?|)$/;

const TAKES: readonly [Takes, RegExp][] = [
  ['email', / (?:e ?mail|email) |ايميل|البريد الالكتروني|بريد الكتروني/],
  ['iban', / iban |ايبان/],
  ['date', / (?:date|dob|birthday|birthdate) | تاريخ | التاريخ |^ تاريخ/],
  ['phone', / (?:phone|mobile|tel|telephone|cell|fax|contact (?:no|number)) | جوال| الجوال | هاتف| الهاتف | موبايل | فاكس | الفاكس /],
  ['code', / (?:passport|serial|reference|ref|licen[cs]e|plate|policy|badge) (?:no|number) | (?:رقم )?(?:جواز السفر|الجواز|جواز) | رقم (?:المرجع|الرخصه|اللوحه|الوثيقه) /],
  ['amount', / (?:amount|total|salary|price|cost|fee|income|value in|age|quantity|qty|how many|how much) | (?:مبلغ|المبلغ|راتب|الراتب|سعر|السعر|اجمالي|الاجمالي|تكلفه|التكلفه|الدخل|العمر|عمرك|الكميه|عدد) /],
  ['digits', / (?:id|iqama|number|no|postcode|zip|postal code|zip code|cr|vat) | (?:رقم|الرقم|هويه|الهويه|اقامه|الاقامه|الرمز البريدي|السجل التجاري) /],
];
const OF_TARGET: Partial<Record<Target, Takes>> = {
  email: 'email', 'bank.iban': 'iban', birthDate: 'date', passportExpiry: 'date', phone: 'phone', phone2: 'phone', passportNo: 'code', nationalId: 'digits', crNumber: 'digits', vatNumber: 'digits',
  employeeNo: 'code', 'address.postcode': 'digits', 'address.building': 'digits', 'address.additional': 'digits', nameAr: 'text', nameEn: 'text', nationality: 'text', employer: 'text', jobTitle: 'text',
  'address.street': 'text', 'address.district': 'text', 'address.city': 'text', 'address.text': 'text', 'bank.bank': 'text', 'bank.holder': 'text',
};

/** What a text field takes: its own format first, then the detail it asks for, then its words. */
function takesOf(field: FormFieldInfo, words: string, target: Target | null): Takes {
  switch (field.format?.kind) {
    case 'date':
      return 'date';
    case 'hijri':
      return 'hijri';
    case 'number':
    case 'percent':
      return 'amount';
    default:
  }
  const key = ` ${labelKey(words)} `;
  const known = target ? OF_TARGET[target] : undefined;
  if (known) return known === 'date' && / (?:hijri|هجري|الهجري|هجريه|بالهجري) /.test(key) ? 'hijri' : known;
  const found = TAKES.find(([, test]) => test.test(key))?.[0] ?? 'text';
  return found === 'date' && / (?:hijri|هجري|الهجري|هجريه|بالهجري) /.test(key) ? 'hijri' : found;
}

const clean = (label: string): string => label.replace(/[:：*＊_.…]+\s*$/u, '').replace(/^\s*[*＊•▪]+/u, '').replace(/\s+/g, ' ').trim();
const named = (label: string): boolean => /\p{L}/u.test(label) && !NAMELESS.test(label.trim());
const middle = (rect: PageRect) => (rect[1] + rect[3]) / 2;
const sameRow = (a: PageRect, b: PageRect) => middle(a) > b[1] && middle(a) < b[3] && middle(b) > a[1] && middle(b) < a[3];

/* ------------------------------------------------------------ tick boxes */

/** One button of a tick box or radio field, with the words that are surely its own. */
interface Button {
  field: FormFieldInfo;
  at: number;
  page: number;
  rect: PageRect;
  words: string;
}

/** How far a tick box's words may be from it, in points. */
const BESIDE = 60;

/**
 * The words of each button in one row. They all stand on the same side of
 * their boxes, and that side is the one where every box has some: in
 * "☐ Single ☐ Married" only the right side does. Words on both sides of
 * every box are told apart by which stand clearly nearer, or by being the
 * same thing in Arabic and English around a single box; otherwise none is
 * sure, and the row is left to the person.
 */
function wordsOfRow(row: readonly PageRect[], pieces: readonly TextLineData[]): string[] {
  const near = (rect: PageRect, side: 'left' | 'right') => {
    let best: { line: TextLineData; gap: number } | null = null;
    for (const line of pieces) {
      const mid = line.y + line.height / 2;
      if (mid < rect[1] - 3 || mid > rect[3] + 3) continue;
      const gap = side === 'right' ? line.x - rect[2] : rect[0] - (line.x + line.width);
      if (gap < -4 || gap > BESIDE) continue;
      const between = row.some((other) => other !== rect && (side === 'right' ? other[0] >= rect[2] - 1 && other[2] <= line.x + 1 : other[2] <= rect[0] + 1 && other[0] >= line.x + line.width - 1));
      if (!between && (!best || gap < best.gap)) best = { line, gap };
    }
    return best;
  };
  const left = row.map((rect) => near(rect, 'left'));
  const right = row.map((rect) => near(rect, 'right'));
  const all = (side: typeof left) => side.every((one) => one !== null);
  const text = (side: typeof left) => side.map((one) => clean(one?.line.text ?? ''));
  if (all(right) && !all(left)) return text(right);
  if (all(left) && !all(right)) return text(left);
  if (!all(left)) return row.map(() => '');
  if (row.length === 1) {
    const [l, r] = [left[0]!, right[0]!];
    // «متزوج ☐ Married»: one box, its words in both languages.
    if (l.line.direction !== r.line.direction && Math.abs(l.gap - r.gap) < 20) return [clean(r.line.text)];
  }
  if (row.every((_, at) => right[at]!.gap * 2 + 4 < left[at]!.gap)) return text(right);
  if (row.every((_, at) => left[at]!.gap * 2 + 4 < right[at]!.gap)) return text(left);
  return row.map(() => '');
}

/** The words a row of buttons answers: "Are you married?" before "☐ Yes ☐ No", or the line just above them. */
function askedBy(row: readonly PageRect[], used: ReadonlySet<string>, pieces: readonly TextLineData[]): string {
  const [x0, top, x1, bottom] = [Math.min(...row.map((r) => r[0])), Math.min(...row.map((r) => r[1])), Math.max(...row.map((r) => r[2])), Math.max(...row.map((r) => r[3]))];
  let best: { text: string; far: number } | null = null;
  for (const line of pieces) {
    const text = clean(line.text);
    if (!named(text) || used.has(text)) continue;
    const mid = line.y + line.height / 2;
    const right = line.x + line.width;
    let far: number;
    if (mid >= top - 3 && mid <= bottom + 3) {
      const rtl = line.direction === 'rtl';
      if (rtl ? line.x < x1 : right > x0) continue;
      far = (rtl ? line.x - x1 : x0 - right) / 10;
    } else if (line.y + line.height <= top + 2 && top - (line.y + line.height) < 30 && line.x < x1 + 200 && right > x0 - 200) far = 50 + top - (line.y + line.height);
    else continue;
    if (!best || far < best.far) best = { text, far };
  }
  return best?.text ?? '';
}

const on = (value: string): boolean => value !== '' && value.toLowerCase() !== 'off';

/** Tick boxes and radio buttons as questions: one box is ticked or not; several under one name, and a "Yes" beside a "No", are one choice. */
function buttonQuestions(model: FormModel, live: Values, piecesOf: (page: number) => readonly TextLineData[]): FormQuestions {
  const questions: Question[] = [];
  const left: Left[] = [];
  const buttons: Button[] = model.fields
    .filter((field) => (field.type === 'checkbox' || field.type === 'radio') && field.widgets.length > 0)
    .flatMap((field) => field.widgets.map(({ page, rect }, at) => ({ field, at, page, rect, words: '' })));

  // The rows they stand in, each read together.
  const rows: Button[][] = [];
  for (const button of [...buttons].sort((a, b) => a.page - b.page || middle(a.rect) - middle(b.rect))) {
    const row = rows.find((one) => one[0]!.page === button.page && sameRow(one[0]!.rect, button.rect));
    if (row) row.push(button);
    else rows.push([button]);
  }
  for (const row of rows) {
    row.sort((a, b) => a.rect[0] - b.rect[0]);
    wordsOfRow(row.map((one) => one.rect), piecesOf(row[0]!.page)).forEach((words, at) => {
      row[at]!.words = words;
    });
  }
  const usedOn = (page: number) => new Set(buttons.filter((one) => one.page === page && one.words).map((one) => one.words));
  const hint = (field: FormFieldInfo) => clean(field.tooltip ?? '');

  const paired = new Set<FormFieldInfo>();
  for (const field of new Set(buttons.map((one) => one.field))) {
    if (field.readOnly || paired.has(field) || on(own(live, field.name) ?? field.value)) continue;
    const mine = buttons.filter((one) => one.field === field);
    const first = mine[0]!;
    const states = field.states ?? [];
    const place = { names: [field.name], page: first.page, rect: first.rect };

    if (mine.length > 1 && (field.type === 'radio' || states.length > 1)) {
      const rects = mine.filter((one) => one.page === first.page).map((one) => one.rect);
      const label = named(hint(field)) ? hint(field) : askedBy(rects, usedOn(first.page), piecesOf(first.page));
      const labels = mine.map((one) => one.words);
      // One state a button, in their order: otherwise which is which is not known.
      const sure = states.length === mine.length && labels.every(named) && new Set(labels.map(labelKey)).size === labels.length && named(label);
      if (!sure) left.push({ ...place, label: label || labels.find(named) || '', why: 'unclear' });
      else if (AGREES.test(labelKey(label)) || labels.some((one) => AGREES.test(labelKey(one)))) left.push({ ...place, label, why: 'agree' });
      else {
        questions.push({
          ...place,
          kind: 'choice',
          label,
          choices: labels.map((one, at) => ({ label: one, set: { [field.name]: states[at]! }, ...(field.options?.[at] && field.options[at] !== states[at] ? { or: { [field.name]: field.options[at] } } : {}) })),
          known: null,
          free: null,
        });
      }
      continue;
    }

    const words = named(hint(field)) ? hint(field) : first.words;
    const key = labelKey(first.words || words);
    if (YES.test(key) || NO.test(key)) {
      // "☐ Yes ☐ No", two boxes with names of their own: one question between them.
      const row = rows.find((one) => one.includes(first)) ?? [];
      const other = row.find(
        (one) => one.field !== field && !one.field.readOnly && one.field.type === 'checkbox' && !on(own(live, one.field.name) ?? one.field.value) && (YES.test(key) ? NO : YES).test(labelKey(one.words)) && Math.abs(row.indexOf(one) - row.indexOf(first)) === 1,
      );
      const label = other ? askedBy([first.rect, other.rect], usedOn(first.page), piecesOf(first.page)) : '';
      if (!other || !named(label)) {
        left.push({ ...place, label: label || words, why: 'unclear' });
        continue;
      }
      paired.add(other.field);
      const both = { names: [field.name, other.field.name], page: first.page, rect: first.rect };
      if (AGREES.test(labelKey(label))) {
        left.push({ ...both, label, why: 'agree' });
        continue;
      }
      const value = (one: Button) => one.field.states?.[0] ?? 'Yes';
      questions.push({
        ...both,
        kind: 'choice',
        label,
        choices: [first, other].map((one) => ({ label: one.words, set: { [one.field.name]: value(one) } })),
        known: null,
        free: null,
      });
      continue;
    }
    if (!named(words)) left.push({ ...place, label: '', why: 'unclear' });
    else if (AGREES.test(labelKey(words)) || AGREES.test(labelKey(first.words))) left.push({ ...place, label: words, why: 'agree' });
    else if (isPrivate([words])) left.push({ ...place, label: words, why: 'private' });
    else questions.push({ ...place, kind: 'tick', label: words, set: { [field.name]: states[0] ?? 'Yes' } });
  }
  return { questions, left };
}

/* ----------------------------------------------------------- text and lists */

/** The heading a field stands under: the nearest line above it with no field of its own. "Name" under "Emergency contact" is not the person's. */
function headingOf(rect: PageRect, label: string, lines: readonly TextLineData[], boxes: readonly PageRect[]): string {
  let best: TextLineData | null = null;
  for (const line of lines) {
    const bottom = line.y + line.height;
    const mid = line.y + line.height / 2;
    if (bottom > rect[1] + 2 || !/\p{L}/u.test(line.text) || clean(line.text) === label) continue;
    if (boxes.some((box) => mid >= box[1] - 2 && mid <= box[3] + 2)) continue;
    if (!best || bottom > best.y + best.height) best = line;
  }
  // The page's own title says what the form is, not whose details it asks for.
  if (best && lines.every((line) => line.y >= best.y - 1)) return '';
  return best ? clean(best.text).slice(0, 80) : '';
}

export function questionsOf(model: FormModel, linesOf: (page: number) => readonly SpannedLine[], live: Values, profile: WalletProfile | null, wallet: Pick<Wallet, 'labels'> | null): FormQuestions {
  const learned = wallet?.labels ?? {};
  const byName = new Map(model.fields.map((field) => [field.name, field] as const));
  // A list's words are found as a text field's are.
  const asText: FormModel = { ...model, fields: model.fields.map((field) => (field.type === 'choice' ? { ...field, type: 'text', value: optionLabel(field, field.value) } : field)) };
  const fields = fillableFields(asText, linesOf);
  const boxesOf = (page: number) => model.fields.flatMap((field) => field.widgets.filter((widget) => widget.page === page).map((widget) => widget.rect));
  const pieces = new Map<number, TextLineData[]>();
  const piecesOf = (page: number) => {
    let found = pieces.get(page);
    if (!found) pieces.set(page, (found = linePieces(linesOf(page), boxesOf(page))));
    return found;
  };
  const labels = fields.map((field) => labelKey(field.label));

  const { questions, left } = buttonQuestions(model, live, piecesOf);
  for (const one of fields) {
    const field = byName.get(one.name)!;
    const { page, rect } = field.widgets[0]!;
    const current = own(live, field.name) ?? field.value;
    const shown = field.type === 'choice' ? optionLabel(field, current) : current;
    // A list opened on its first line ("Select…") is not answered yet.
    if (field.type === 'choice' ? !PLACEHOLDER.test(labelKey(shown)) : current.trim() !== '') continue;
    // What the form works out itself.
    if (field.calculate || field.scripts.calculate) continue;
    const spare = nameWords(field.name).replace(/[._[\]]+/g, ' ').trim();
    const label = clean(named(one.label) ? one.label : named(spare) && field.name.length <= 40 ? spare : '');
    const place = { names: [field.name], label, page, rect };
    const words = [one.label, one.tooltip ?? '', nameWords(field.name)];
    if (!label || field.maxLength === 1) {
      left.push({ ...place, why: 'unclear' });
      continue;
    }
    if (isPrivate(words)) {
      left.push({ ...place, why: / (?:sign|signed|signature|initials|stamp|توقيع|التوقيع|الامضاء|امضاء|ختم|الختم) /.test(` ${labelKey(words.join(' '))} `) ? 'sign' : 'private' });
      continue;
    }
    const heading = headingOf(rect, label, linesOf(page), boxesOf(page));
    // `asked`: a heading further up, or the words along the line, say the box may be about somebody else.
    const others = one.asked === true || (readLabel(heading, learned) === 'other' && titleAbout(heading) === undefined);
    const repeated = labels.filter((key) => key === labelKey(one.label)).length > 1;
    // Two fields called "Name" are told apart by what they stand under.
    const asked = heading && (others || repeated) ? `${heading}: ${label}` : label;
    const target = others ? null : fieldTarget(one, learned);
    const [proposed] = others || !profile ? [] : proposeFill([{ ...one, current: '' }], profile, learned);

    if (field.type === 'choice') {
      const all = (field.options ?? []).slice(0, MAX_CHOICES).map((option) => optionLabel(field, option).trim());
      const choices = [...new Set(all)].filter((choice) => !PLACEHOLDER.test(labelKey(choice))).map((choice) => ({ label: choice, set: { [field.name]: choice } }));
      if (choices.length === 0) {
        left.push({ ...place, why: 'unclear' });
        continue;
      }
      if (AGREES.test(labelKey(label))) {
        left.push({ ...place, why: 'agree' });
        continue;
      }
      const known = proposed ? choiceSaid(proposed.value, choices.map((choice) => choice.label)) : null;
      questions.push({ ...place, label: asked, kind: 'choice', choices, known: known?.sure ? known.at : null, free: field.editable ? field.name : null });
      continue;
    }
    const takes = takesOf(field, words.join(' '), target);
    const box = boxOf(one, field);
    const value = proposed ? (takes === 'date' ? writtenDate(proposed.value, box) : proposed.value) : '';
    questions.push({
      ...place,
      label: asked,
      kind: 'text',
      takes,
      box,
      known: value && !tooLong(value, box) ? value : '',
      target,
      lesson: others ? null : { name: one.name, label: one.label, tooltip: one.tooltip },
    });
  }
  for (const field of model.fields) {
    const widget = field.type === 'signature' && !field.value ? field.widgets[0] : undefined;
    if (widget) left.push({ names: [field.name], label: clean(field.tooltip ?? ''), page: widget.page, rect: widget.rect, why: 'sign' });
  }

  const rtl = (page: number) => {
    const lines = linesOf(page);
    return lines.filter((line) => line.direction === 'rtl').length * 2 > lines.length;
  };
  const inOrder = <T extends Asked>(all: T[]): T[] => {
    const sorted = [...all].sort((a, b) => a.page - b.page || middle(a.rect) - middle(b.rect));
    // By rows, then along each row the way the page reads.
    const out: T[][] = [];
    for (const one of sorted) {
      const row = out.at(-1);
      if (row && row[0]!.page === one.page && sameRow(row[0]!.rect, one.rect)) row.push(one);
      else out.push([one]);
    }
    return out.flatMap((row) => row.sort((a, b) => (rtl(a.page) ? b.rect[2] - a.rect[2] : a.rect[0] - b.rect[0])));
  };
  const ordered = inOrder(questions);
  return { questions: ordered.slice(0, MAX_QUESTIONS), left: inOrder([...left, ...ordered.slice(MAX_QUESTIONS).map(({ names, label, page, rect }) => ({ names, label, page, rect, why: 'many' as const }))]) };
}

/** How the field's words, where its own format does not, say a date is written: "(DD/MM/YYYY)". */
function boxOf(field: FillField, info: FormFieldInfo): TextBox {
  const said = /\b(d{1,2}|m{1,2}|y{4})([/.\- ])(d{1,2}|m{1,2})\2(d{1,2}|y{4}|y{2})\b/i.exec(`${field.label} ${field.tooltip ?? ''}`)?.[0]?.toLowerCase();
  const pattern = info.format?.kind === 'date' || info.format?.kind === 'hijri' ? info.format.pattern : said;
  return { maxLength: field.maxLength, datePattern: pattern ?? null, hijri: field.hijri };
}

/** The form of `bytes` and the printed lines of its pages: what `questionsOf` reads. */
export async function readForm(client: CoreClient, bytes: ArrayBuffer, password: string | undefined): Promise<{ model: FormModel; linesOf: (page: number) => readonly SpannedLine[] }> {
  const { result: model } = await client.callStatic<FormModel>('forms.inspect', { password: password ?? null }, [bytes.slice(0)]);
  const lines = new Map<number, SpannedLine[]>();
  if (model.fields.length > 0) {
    const doc = await client.open(bytes, password);
    try {
      for (const page of new Set(model.fields.flatMap((field) => field.widgets.map((widget) => widget.page)))) {
        if (page >= 0 && page < doc.pageCount) lines.set(page, (await doc.call<{ lines: SpannedLine[] }>('view.lines', { page })).result.lines);
      }
    } finally {
      void doc.free();
    }
  }
  return { model, linesOf: (page) => lines.get(page) ?? [] };
}
