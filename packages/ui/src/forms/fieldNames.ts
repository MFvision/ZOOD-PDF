import { PdfErrorCode, PdfTaskHelper } from '@embedpdf/models';
import type { PdfTask } from '@embedpdf/models';
import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { onlyLogged } from '../core/failures';

/**
 * A field's name in Prepare form: a new one, or another field's, which links
 * the two.
 *
 * EmbedPDF did both without a step for Undo, so Undo took back the step
 * before instead (rows J25 and after it, 2026-12-31). It linked two fields by
 * moving one's box below the other, which PDFium has no way to take back and
 * refuses for a field that came with the file; its question was the browser's
 * own box, with OK and Cancel in the browser's language.
 *
 * Here linking is naming: to PDFium, boxes of one name are one field and hold
 * one answer. Undo gives each its own name and answer back. The core makes
 * one field of them as the file leaves the view (`warraq-pdf`, `settle.rs`).
 */

/** What EmbedPDF calls the kinds of field there are. */
const CHECKBOX = 2;
const RADIO = 3;
const COMBO = 4;
const TEXT = 6;

interface Option {
  label: string;
  isSelected: boolean;
}
interface Field {
  name: string;
  type: number;
  value?: string;
  options?: Option[];
  fieldObjectId?: number;
}
export interface FieldBox {
  id: string;
  pageIndex: number;
  exportValue?: string;
  field: Field;
}
interface Place {
  annotationId: string;
  pageIndex: number;
}
type Read = Map<string, { widget: FieldBox; pageIndex: number }>;
interface Page {
  index: number;
}
interface CoreDocument {
  pages: Page[];
}
type Outcome = { outcome: 'renamed' | 'no-op' | 'kept' } | { outcome: 'conflict'; targetAnnotationId: string; fieldName: string };
interface Step {
  execute(): void;
  undo(): void;
  metadata: object;
}
interface History {
  register(step: Step, topic: string): void;
  purgeByMetadata(is: (metadata: unknown) => boolean, topic: string): void;
}

/** The form plugin itself: what its capability calls, and what is worked with here. */
interface FormPlugin {
  FORM_HISTORY_TOPIC: string;
  history?: { forDocument(documentId: string): History } | null;
  engine: {
    renameWidgetField(doc: CoreDocument, page: Page, box: FieldBox, name: string): PdfTask<boolean>;
    setFormFieldState(doc: CoreDocument, page: Page, box: FieldBox, field: Field): PdfTask<boolean>;
  };
  getActiveDocumentId(): string;
  getCoreDocumentOrThrow(documentId: string): { document: CoreDocument | null };
  resolveWidgetAnnotation(id: string, documentId: string): FieldBox | null;
  findConflictingFieldGroups(name: string, id: string, documentId: string): { size: number };
  getFieldGroup(id: string, documentId: string): Place[];
  readFieldWidgets(doc: CoreDocument, boxes: Place[], turn: { run<T>(work: () => PdfTask<T>): Promise<T> }, redraw: boolean): Promise<Read>;
  syncFieldBatch(documentId: string, read: Read, options?: { emitFieldValueChanges?: boolean }): void;
  renameFieldMethod(id: string, name: string, documentId?: string): PdfTask<Outcome>;
  shareFieldMethod(id: string, withId: string, documentId?: string): PdfTask<boolean>;
}

/** Said under the name when two fields cannot be one. */
export type LinkProblem = 'otherTicks' | 'sameButtons' | 'otherGroup';

const toggles = (field: Field) => field.type === CHECKBOX || field.type === RADIO;
const isOn = (box: FieldBox) => box.exportValue !== undefined && box.field.value === box.exportValue;
const chosen = (field: Field) => (field.options ?? []).filter((option) => option.isSelected).map((option) => option.label);

/** Why these boxes cannot be linked, if they cannot. */
export function linkProblem(mine: FieldBox[], theirs: FieldBox[]): LinkProblem | null {
  const values = (boxes: FieldBox[]) => new Set(boxes.map((box) => box.exportValue));
  const [a, b] = [values(mine), values(theirs)];
  const shared = [...a].filter((value) => b.has(value)).length;
  // Ticks of one name with different values put each other out: they would
  // be a question with one answer, not two boxes with the same one.
  if (mine[0]?.field.type === CHECKBOX && (shared !== a.size || a.size !== b.size)) return 'otherTicks';
  // Buttons of one question with the same value light together.
  if (mine[0]?.field.type === RADIO && shared > 0) return 'sameButtons';
  return null;
}

/** What each box is to hold once the two are linked: the answer of the field joined, or this one's when that has none. */
export function linkedAnswers(now: FieldBox[], mine: FieldBox[], theirs: FieldBox[]): FieldBox[] {
  const type = now[0]?.field.type;
  if (type === CHECKBOX || type === RADIO) {
    const on = theirs.find(isOn) ?? mine.find(isOn);
    return now.map((box) => ({
      ...box,
      field: { ...box.field, value: on && (type === CHECKBOX || box.id === on.id) ? box.exportValue : 'Off' },
    }));
  }
  const answer = theirs[0]?.field.value || mine[0]?.field.value || '';
  if (type === TEXT) return now.map((box) => ({ ...box, field: { ...box.field, value: answer } }));
  const labels = [chosen(theirs[0]?.field ?? { name: '', type: COMBO }), chosen(mine[0]?.field ?? { name: '', type: COMBO })].find((list) => list.length > 0) ?? [];
  return now.map((box) => ({
    ...box,
    field: {
      ...box.field,
      value: answer,
      options: box.field.options?.map((option) => ({ ...option, isSelected: labels.includes(option.label) })),
    },
  }));
}

const same = (a: FieldBox, b: FieldBox) => (a.field.value ?? '') === (b.field.value ?? '') && chosen(a.field).join('\n') === chosen(b.field).join('\n');
const named = (boxes: FieldBox[], name?: string) => new Map(boxes.map((box) => [box.id, name ?? box.field.name]));

/**
 * Has PDFium's view of a document name and link its fields so. `ask` is the
 * app's question before a link; `say` puts a problem in the language on
 * screen. Returns the removal.
 */
export function installFieldNames(
  registry: PluginRegistry,
  { ask, say }: { ask: (name: string) => Promise<boolean>; say: (problem: LinkProblem) => string },
): () => void {
  const plugin = registry.getPlugin('form') as unknown as FormPlugin | null;
  if (!plugin?.renameFieldMethod || !plugin.shareFieldMethod) return () => {};
  const rename = plugin.renameFieldMethod.bind(plugin);
  const share = plugin.shareFieldMethod.bind(plugin);

  // One after another: Undo and Redo pressed quickly each need the names the
  // step before leaves.
  let queue: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const done = queue.then(work);
    queue = done.catch(onlyLogged('a field’s name'));
    return done;
  };
  const turn = { run: <T>(work: () => PdfTask<T>) => work().toPromise() };

  const read = (documentId: string, boxes: Place[], redraw = false) => {
    const { document } = plugin.getCoreDocumentOrThrow(documentId);
    if (!document) throw new Error('the document is closed');
    return plugin.readFieldWidgets(document, boxes, turn, redraw);
  };
  const boxesOf = (found: Read) => [...found.values()].map(({ widget }) => widget);

  /**
   * Gives boxes the names wanted. PDFium renames the field a name is found by
   * first, whichever box it is asked through: two questions of radio buttons
   * linked by name were given one name again by Undo (2026-12-31). So fields
   * that share a name and are to have different ones are parted first, each
   * under a name of nobody's, and one is not given a name while another that
   * is about to lose it still holds it.
   */
  const giveNames = async (documentId: string, all: Place[], wanted: Map<string, string>, before: FieldBox[]) => {
    const { document } = plugin.getCoreDocumentOrThrow(documentId);
    if (!document) return [];
    let now = before;
    const goal = (box: FieldBox) => wanted.get(box.id) ?? kept.get(box.id) ?? box.field.name;
    const kept = new Map(now.map((box) => [box.id, box.field.name]));
    const put = async (box: FieldBox, name: string) => {
      const page = document.pages.find((one) => one.index === box.pageIndex);
      if (!page) throw new Error('the page is gone');
      await plugin.engine.renameWidgetField(document, page, box, name).toPromise();
      now = boxesOf(await read(documentId, all));
    };
    // A field taken back meanwhile is not on the page: its name waits with it.
    for (const { annotationId: id, pageIndex } of all) {
      const page = document.pages.find((one) => one.index === pageIndex);
      const name = wanted.get(id);
      if (page && name !== undefined && !now.some((box) => box.id === id)) {
        await plugin.engine.renameWidgetField(document, page, { id, pageIndex, field: { name, type: TEXT } }, name).toPromise().catch(onlyLogged('the name of a field taken back'));
      }
    }
    const mixed = (box: FieldBox) => now.some((other) => other.field.name === box.field.name && goal(other) !== goal(box));
    // Each turn takes one field out of a shared name, or gives one its own.
    for (let turns = 0; turns <= 3 * now.length; turns++) {
      const shared = now.find(mixed);
      if (shared) {
        await put(shared, `zood-part-${turns}`);
        continue;
      }
      const waiting = now.filter((box) => box.field.name !== goal(box));
      const isFree = (box: FieldBox) => !now.some((other) => other.field.name === goal(box) && goal(other) !== goal(box));
      const next = waiting.find(isFree) ?? waiting[0];
      if (!next) return now;
      const name = isFree(next) ? goal(next) : `zood-part-${turns}`;
      await put(next, name);
      // A field below another in the file keeps that one's name before its own.
      const got = now.find((box) => box.id === next.id)?.field.name;
      if (got?.endsWith(`.${name}`)) for (const box of now) if (goal(box) === name && box.field.name === got) wanted.set(box.id, got);
    }
    throw new Error('the names could not be given');
  };

  /** Gives each box its name, then has every box of `all` hold what it is to hold. The boxes as they are then. */
  const write = async (documentId: string, names: Map<string, string>, all: Place[], wanted: ((now: FieldBox[]) => FieldBox[]) | null) => {
    const { document } = plugin.getCoreDocumentOrThrow(documentId);
    if (!document) return [];
    const before = boxesOf(await read(documentId, all));
    let now = await giveNames(documentId, all, names, before);
    let answered = false;
    const set = async (box: FieldBox, field: Field) => {
      const page = document.pages.find((one) => one.index === box.pageIndex);
      if (page) await plugin.engine.setFormFieldState(document, page, box, field).toPromise();
    };
    // The one that is on last: a button that comes on puts the others out.
    const wasOn = now.some(isOn);
    const targets = wanted ? wanted(now).sort((a, b) => Number(isOn(a)) - Number(isOn(b))) : [];
    for (const target of targets) {
      if (toggles(target.field)) {
        if (!wasOn && !targets.some(isOn)) continue;
        // A box that changed fields can show one thing while its field holds
        // another. Turned once and back, both are what they are to be.
        await set(target, { ...target.field, value: isOn(target) ? 'Off' : (target.exportValue ?? 'Off') });
        await set(target, target.field);
        continue;
      }
      const held = now.find((box) => box.id === target.id);
      if (!held || same(held, target)) continue;
      await set(target, target.field);
      answered = true;
      now = boxesOf(await read(documentId, all));
    }
    // Words are drawn again where the answer is another: PDFium leaves that to
    // us. Not for a name alone, nor a tick beside them: the form's own cross
    // came back as a check mark in a box (row L49, 2027-01-01).
    const redraw = now.filter((box) => !toggles(box.field) && (answered || !before.some((was) => was.id === box.id && same(was, box))));
    if (redraw.length > 0) await read(documentId, redraw.map(({ id, pageIndex }) => ({ annotationId: id, pageIndex })), true);
    const found = await read(documentId, all);
    plugin.syncFieldBatch(documentId, found, { emitFieldValueChanges: wanted !== null });
    return boxesOf(found);
  };

  /**
   * Does `again` as a step of Undo. The step stands in Undo's list before the
   * work begins: it took its place once the work was done, and a field deleted
   * in between came before its own new name there, so Undo took back the name
   * and left the field deleted (2026-12-31). An Undo pressed meanwhile waits
   * its turn. Work that fails leaves no step.
   */
  const asStep = async (documentId: string, again: () => Promise<void>, back: () => Promise<unknown>) => {
    let first = true;
    const metadata = {};
    const history = plugin.history?.forDocument(documentId);
    history?.register(
      {
        metadata,
        execute: () => {
          if (first) first = false;
          else void inTurn(again).catch(onlyLogged('Redo of a field’s name'));
        },
        undo: () => void inTurn(back).catch(onlyLogged('Undo of a field’s name')),
      },
      plugin.FORM_HISTORY_TOPIC,
    );
    try {
      await again();
    } catch (error) {
      history?.purgeByMetadata((one) => one === metadata, plugin.FORM_HISTORY_TOPIC);
      throw error;
    }
  };

  /** A new name for the field `id` is a box of, and for its every box: files hold fields that are one only by their name. */
  const giveName = async (documentId: string, id: string, name: string) => {
    const all = plugin.getFieldGroup(id, documentId);
    // As they are this moment, not once PDFium has answered: one of them may be deleted by then.
    const before = all.flatMap(({ annotationId }) => plugin.resolveWidgetAnnotation(annotationId, documentId) ?? []);
    const back = () => write(documentId, named(before), all, null);
    let asked = false;
    await asStep(
      documentId,
      async () => {
        const got = (await write(documentId, named(before, name), all, null))[0]?.field.name ?? name;
        // Below another field its name is longer than what was typed, and can be one that is there.
        if (!asked && got !== name && plugin.findConflictingFieldGroups(got, id, documentId).size > 0) {
          await back();
          throw new Error(say('otherGroup'));
        }
        asked = true;
      },
      back,
    );
  };

  /** Links the field of `id` to the one of `withId`; with `step`, as a step of Undo. */
  const link = async (documentId: string, id: string, withId: string, step: boolean) => {
    const target = plugin.resolveWidgetAnnotation(withId, documentId);
    const [mine, theirs] = [plugin.getFieldGroup(id, documentId), plugin.getFieldGroup(withId, documentId)];
    if (!target || mine.some((box) => box.annotationId === withId)) return;
    const all = [...mine, ...theirs];
    const before = await read(documentId, all);
    const [ours, others] = [mine, theirs].map((side) => side.flatMap(({ annotationId }) => before.get(annotationId)?.widget ?? [])) as [FieldBox[], FieldBox[]];
    const problem = linkProblem(ours, others);
    if (problem) throw new Error(say(problem));
    const name = target.field.name;
    const linked = (now: FieldBox[]) => (now.every((box) => box.field.name === name) ? linkedAnswers(now, ours, others) : now);
    const back = () => write(documentId, named([...ours, ...others]), all, () => [...ours, ...others]);
    let asked = false;
    const again = async () => {
      const now = await write(documentId, named(ours, name), all, linked);
      if (!asked && now.some((box) => box.field.name !== name)) {
        await back();
        throw new Error(say('otherGroup'));
      }
      asked = true;
    };
    await (step ? asStep(documentId, again, back) : again());
  };

  /** A promise, as EmbedPDF waits for one; its words for a failure are shown under the name. */
  const asTask = <T>(work: Promise<T>): PdfTask<T> => {
    const task = PdfTaskHelper.create<T>();
    work.then(
      (value) => task.resolve(value),
      (error: unknown) => {
        const reason = (error as { reason?: { code: number; message: string } } | null)?.reason;
        task.reject(reason ?? { code: PdfErrorCode.Unknown, message: error instanceof Error ? error.message : String(error) });
      },
    );
    return task;
  };

  plugin.renameFieldMethod = (id, wanted, documentId) => {
    const doc = documentId ?? plugin.getActiveDocumentId();
    const name = wanted.trim();
    return asTask(
      inTurn(async (): Promise<Outcome> => {
        const box = plugin.resolveWidgetAnnotation(id, doc);
        if (name && box && box.field.name.trim() !== name && plugin.findConflictingFieldGroups(name, id, doc).size === 0) {
          await giveName(doc, id, name);
          return { outcome: 'renamed' };
        }
        // Nothing to do, a name that cannot be, or another field's: EmbedPDF says which.
        const found = await rename(id, wanted, doc).toPromise();
        if (found.outcome !== 'conflict' || !box) return found;
        // Radio buttons of one name are one question in every form (ISO
        // 32000-1, 12.7.4.2.4): not something to ask about.
        if (box.field.type !== RADIO && !(await ask(found.fieldName))) return { outcome: 'kept' };
        await link(doc, id, found.targetAnnotationId, true);
        return { outcome: 'renamed' };
      }),
    );
  };
  // The app joins the buttons drawn one after another (radioGroups.ts): part
  // of drawing the last one, not a step of its own.
  plugin.shareFieldMethod = (id, withId, documentId) => {
    const doc = documentId ?? plugin.getActiveDocumentId();
    return asTask(inTurn(() => link(doc, id, withId, false)).then(() => true));
  };
  return () => {
    plugin.renameFieldMethod = rename;
    plugin.shareFieldMethod = share;
  };
}
