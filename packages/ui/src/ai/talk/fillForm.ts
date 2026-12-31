/**
 * Writing one spoken answer into the form on the screen, as if by hand: the
 * form's own rules are asked first, what it holds is read back after, and
 * a field the person filled in meanwhile is left as they left it.
 */
import type { CoreClient } from '../../core/client';
import { own } from '../../core/own';
import type { TKey } from '../../i18n/messages';
import { changedValues, hasScripts, optionValue, recalcInput, rejectionKey } from '../../forms/formTypes';
import type { FormModel, RecalcOutcome } from '../../forms/formTypes';
import type { Values } from './formQuestions';

/** The form plugin of the document on screen, as `formScope` gives it. */
export interface FormView {
  getFormValues(): Record<string, string>;
  setFormValues(values: Record<string, string>): { toPromise(): Promise<boolean> };
}

export type Outcome = { kind: 'wrote'; before: Values } | { kind: 'refused'; reason: TKey | null } | { kind: 'kept' };

const empty = (value: string | undefined): boolean => value === undefined || value.trim() === '' || value.toLowerCase() === 'off';

/** Whether the view holds `value` for the field: a list holds what it stores for the words it shows. */
function holds(model: FormModel, live: Values, name: string, value: string): boolean {
  const field = model.fields.find((one) => one.name === name);
  const now = own(live, name) ?? '';
  if (value === '' || value === 'Off') return empty(now);
  // A tick box holds whichever name its box has for "on".
  if (field?.type === 'checkbox' && field.widgets.length === 1) return !empty(now);
  return now === value || (field?.type === 'choice' && now === optionValue(field, value));
}

/**
 * Writes `set` (or `or`, the other name a file may know the same choice by).
 * `asked` is what the form held when the question was asked: a field that has
 * changed since was filled in by the person, and stays.
 */
export async function writeAnswer(client: CoreClient, model: FormModel, view: FormView, set: Values, or: Values | undefined, asked: Values): Promise<Outcome> {
  const live = view.getFormValues();
  const before: Record<string, string> = {};
  for (const name of Object.keys(set)) {
    const field = model.fields.find((one) => one.name === name);
    const now = own(live, name);
    if (!field || field.readOnly || now === undefined) return { kind: 'refused', reason: null };
    if (now !== (own(asked, name) ?? '')) return { kind: 'kept' };
    before[name] = field.type === 'choice' ? (field.optionLabels?.[field.options?.indexOf(now) ?? -1] ?? now) : now || (field.type === 'checkbox' || field.type === 'radio' ? 'Off' : '');
  }

  let wanted: Record<string, string> = { ...set };
  for (const [name, value] of Object.entries(set)) {
    const field = model.fields.find((one) => one.name === name)!;
    if ((field.type !== 'text' && field.type !== 'choice') || !hasScripts(field)) continue;
    // A value set by the app is not checked by the view as a typed one is.
    const stored = field.type === 'choice' ? optionValue(field, value) : value;
    const { result } = await client.callStatic<RecalcOutcome>('forms.recalculate', {
      fields: recalcInput(model, { ...live, [name]: stored }),
      order: model.order,
      changed: name,
      document: model.documentScripts ?? [],
    });
    if (result.rejected) return { kind: 'refused', reason: rejectionKey(result.rejected) };
    if (field.type === 'text' && result.normalized) wanted = { ...wanted, [name]: result.normalized };
  }

  const put = async (values: Record<string, string>) => {
    await view.setFormValues(values).toPromise();
    const now = view.getFormValues();
    return Object.entries(values).every(([name, value]) => holds(model, now, name, value));
  };
  if (await put(wanted)) return { kind: 'wrote', before };
  if (or && (await put({ ...or }))) return { kind: 'wrote', before };
  // Not taken as asked: what it made of it does not stay.
  await restore(view, before);
  return { kind: 'refused', reason: null };
}

/** Puts back what the form held. */
export async function restore(view: FormView, before: Values): Promise<void> {
  const changes = changedValues({ ...before }, view.getFormValues());
  if (Object.keys(changes).length > 0) await view.setFormValues(changes).toPromise();
}
