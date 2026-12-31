import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useAppDispatch, useServices } from '../state/AppContext';
import { boxTypedInto, formHistory, formScope, typingInto, watchActiveDocument, watchCommits } from './embedForms';
import { changedValues, forView, hasScripts, optionValue, ownChangeUndone, recalcInput, rejectionKey } from './formTypes';
import type { FormFieldInfo, FormModel, OwnChange, RecalcOutcome } from './formTypes';

/**
 * The form of the open file, read by Warraq's core (`forms.inspect`) each
 * time EmbedPDF is given new bytes, and its scripts run as the form is filled.
 *
 * PDFium runs no form JavaScript, so without this a total never followed its
 * rows. Every value EmbedPDF reports is handed to the core's interpreter of
 * the built-in form functions (`forms.recalculate`) — never to a JavaScript
 * engine — and the calculated fields are set in the view. A value is checked
 * (its keystroke and validation scripts) when it is committed, which EmbedPDF
 * signals as its input loses the focus; a refused one goes back to
 * what it was, with a notice, as other form readers do.
 */
interface FormRuntime {
  /** The open file's form; null before it is read, or with no file. */
  model: FormModel | null;
}

const FormContext = createContext<FormRuntime>({ model: null });

export function useFormRuntime(): FormRuntime {
  return useContext(FormContext);
}

export function FormRuntimeProvider({ children }: { children: ReactNode }) {
  const services = useServices();
  const dispatch = useAppDispatch();
  const { client, documentBytes, documentPassword, embedRegistry, attachFormChecks } = services;
  // The form as read, with the bytes it was read from: a model of other
  // bytes is not this file's.
  const [read, setRead] = useState<{ bytes: ArrayBuffer; model: FormModel | null } | null>(null);
  const model = read && read.bytes === documentBytes ? read.model : null;

  useEffect(() => {
    if (!documentBytes) return;
    let cancelled = false;
    client
      // Read on every file opened: a copy only where the core takes the buffer.
      .callStatic<FormModel>('forms.inspect', { password: documentPassword ?? null }, [
        client.takesBuffers ? documentBytes.slice(0) : documentBytes,
      ])
      .then(
        ({ result }) => {
          if (!cancelled) setRead({ bytes: documentBytes, model: result });
        },
        () => {
          if (!cancelled) setRead({ bytes: documentBytes, model: null });
        },
      );
    return () => {
      cancelled = true;
    };
  }, [client, documentBytes, documentPassword]);

  // EmbedPDF opens a changed file as a new document: the form to follow.
  const [active, setActive] = useState(0);
  useEffect(
    () =>
      embedRegistry ? watchActiveDocument(embedRegistry, () => setActive((n) => n + 1)) : undefined,
    [embedRegistry],
  );

  // The values last accepted, to go back to when one is refused.
  const accepted = useRef<Record<string, string>>({});

  useEffect(() => {
    if (!embedRegistry || !model || !model.fields.some(hasScripts)) return;
    const scope = formScope(embedRegistry);
    if (!scope) return;
    accepted.current = { ...scope.getFormValues() };
    let running = false;
    /**
     * One run: a commit of `changed` — with `typed`, the text it held when
     * it was committed, for a field typed into — or, with `changed` null,
     * a plain recalculation.
     */
    interface Run {
      changed: string | null;
      typed?: string;
    }
    // Runs asked for while one was running.
    const queue: Run[] = [];
    let closed = false;
    // The last field whose value was refused, until Save asks (`formChecks.ts`).
    let refused: string | null = null;

    // Lists and drop-downs: a choice is committed as it is made. EmbedPDF
    // names a drop-down's control after its tooltip where it has one.
    const choices = new Map<string, FormFieldInfo>();
    const choiceControls = new Set<string>();
    for (const field of model.fields) {
      if (field.type !== 'choice') continue;
      choices.set(field.name, field);
      choiceControls.add(field.name);
      if (field.tooltip) choiceControls.add(field.tooltip);
    }

    // What this runtime set itself, oldest first, so an undo of it is known
    // for one (see `ownChangeUndone`); and whether it is setting values now.
    const own: OwnChange[] = [];
    let applying = 0;
    /** Sets values in the view, each `from` what `before` held. */
    const apply = async (changes: Record<string, string>, before: Readonly<Record<string, string>>): Promise<void> => {
      applying += 1;
      try {
        const done = await scope
          .setFormValues(forView(model, changes))
          .toPromise()
          .catch(() => false);
        if (done === false) return;
        for (const [name, to] of Object.entries(changes)) own.push({ name, from: before[name] ?? '', to });
        // A long session of filling does not grow it without end.
        if (own.length > 2000) own.splice(0, own.length - 2000);
      } finally {
        applying -= 1;
      }
    };

    const recalculate = async (run: Run): Promise<void> => {
      if (running) {
        // One plain recalculation is enough; a field's later commit replaces its earlier one.
        const same = queue.findIndex((queued) => queued.changed === run.changed);
        if (same < 0) queue.push(run);
        else if (run.changed !== null) queue[same] = run;
        return;
      }
      running = true;
      const { changed, typed } = run;
      try {
        const current = scope.getFormValues();
        // The value committed is what is checked, even when the field has
        // moved on since: typed quickly, a value was committed and the next
        // one typed before the engine had the first — which was then never
        // checked, and a refused second one went back to empty.
        const values = changed !== null && typed !== undefined ? { ...current, [changed]: typed } : current;
        const { result } = await client.callStatic<RecalcOutcome>('forms.recalculate', {
          fields: recalcInput(model, values),
          order: model.order,
          changed,
          // What the form's own field scripts call (a rating's label, a total).
          document: model.documentScripts ?? [],
        });
        if (closed) return;
        // The person may be typing there again: what they type is not overwritten.
        const movedOn = changed !== null && typed !== undefined && (scope.getFormValues()[changed] ?? '') !== typed;
        if (changed && result.rejected) {
          const previous = accepted.current[changed] ?? '';
          if (!movedOn) await apply({ [changed]: previous }, values);
          refused = model.fields.find((field) => field.name === changed)?.tooltip?.trim() || changed;
          dispatch({ type: 'TOAST', key: rejectionKey(result.rejected) });
          return;
        }
        const next: Record<string, string> = { ...result.values };
        if (changed && result.normalized !== null) next[changed] = result.normalized;
        const set = changedValues(next, values);
        if (movedOn && changed) delete set[changed];
        if (Object.keys(set).length > 0) await apply(set, values);
        // A value being typed is not accepted until it is committed.
        accepted.current = { ...accepted.current, ...set };
        if (changed) accepted.current[changed] = next[changed] ?? values[changed] ?? '';
      } catch {
        /* the core could not run it: the values stay as they are */
      } finally {
        running = false;
        const next = queue.shift();
        if (next !== undefined && !closed) void recalculate(next);
      }
    };

    // A committed value reaches EmbedPDF's engine a moment after its input
    // loses the focus: it is checked once it has — the value-change event
    // that holds it — or, when nothing changed, after a short wait. A second
    // commit of the same field before then does not drop the first: it is
    // checked at once.
    //
    // EmbedPDF writes a field at every key, one write after another, so
    // typed quickly the letters are still arriving when the box is left. The
    // first of them to arrive was taken for the committed value and checked
    // with the page holding only "3": a wrong date was refused, nothing
    // was taken back from a field that seemed typed in again, and the rest
    // arrived and stayed under the notice (4 runs of 4 on a busy computer,
    // 2026-12-21). The text committed is what is waited for.
    const commits = new Map<string, { timer: number; typed?: string }>();
    // What each field was to hold, and did not yet, when its short wait ran
    // out. On a busy machine the value reaches EmbedPDF's engine later
    // still: checked before it was there, a refused value had nothing to be
    // taken back from, then arrived and stayed. Arriving late, it is checked
    // again as the commit it is.
    const late = new Map<string, { typed: string; at: number }>();
    // How long such a value is still expected: one that never comes must
    // not keep a drop-down's later choices from being checked (`arriving`).
    const LATE_MS = 5000;
    const commit = (name: string, waited = false) => {
      const pending = commits.get(name);
      window.clearTimeout(pending?.timer);
      commits.delete(name);
      if (waited && pending?.typed !== undefined && (scope.getFormValues()[name] ?? '') !== pending.typed)
        late.set(name, { typed: pending.typed, at: performance.now() });
      else late.delete(name);
      void recalculate({ changed: name, typed: pending?.typed });
    };
    /**
     * Whether letters typed into `name` before its box was left are still
     * reaching the view. Those of a drop-down are no choice made: each was
     * checked as one, and "Premium" typed quickly into a field that allows
     * 50 to 300 for the 250 it stands for was emptied, one run in two
     * (2026-12-21).
     */
    const arriving = (name: string): boolean => {
      if (commits.has(name)) return true;
      const waited = late.get(name);
      return waited !== undefined && performance.now() - waited.at < LATE_MS;
    };
    const unsubscribe = [
      // Every value EmbedPDF writes is calculated with.
      scope.onFieldValueChange((event) => {
        const name = event.widget.field?.name;
        if (name && applying === 0) {
          // An undo that takes back a value this runtime set goes on to the
          // step before it — in the end, the choice that had it calculated.
          // Calculated again here instead, it came straight back and Undo
          // never got past it. Only an undo leaves something to redo.
          const history = formHistory(embedRegistry);
          const undone = history?.canRedo() ? ownChangeUndone(own, name, event.widget.field?.value ?? '') : -1;
          if (history && undone >= 0) {
            own.splice(undone, 1);
            accepted.current[name] = event.widget.field?.value ?? '';
            if (history.canUndo()) {
              window.setTimeout(() => {
                if (!closed) history.undo();
              }, 0);
              return;
            }
          }
        }
        // Each key typed is written in turn, each write after the last has
        // ended (`vite/embedPatches.ts`): on leaving the field, the writes of
        // the last keys may still be on their way. One of them is not the
        // commit: checked then, the value committed was refused, but the
        // field "had moved on" from it, so was not taken back, and the last
        // write then put the refused value in for good. The commit is checked
        // when the value committed has arrived (or its short wait runs out).
        const value = event.widget.field?.value ?? '';
        const pending = name ? commits.get(name) : undefined;
        if (name && pending && (pending.typed === undefined || pending.typed === value)) commit(name);
        else if (name && applying === 0 && late.get(name)?.typed === value) {
          late.delete(name);
          void recalculate({ changed: name, typed: value });
        }
        // A choice is committed the moment it is made: its checks and its
        // own keystroke script run then, not when the list is left. Words
        // being typed into a drop-down that takes them are no choice yet.
        // Checked at every key, "25" was checked as "2" first; and typed
        // quickly, a key fell while the total of the key before was being
        // written and was not checked at all: "45" stayed in a field that
        // allows 1 to 30 (found by its spec, 2026-12-21). They are committed
        // when the box is left, below, as a text field's are; nor are those
        // of them that reach the view after it was left.
        else if (name && applying === 0 && choices.has(name) && !typingInto(name) && !arriving(name))
          void recalculate({ changed: name });
        else void recalculate({ changed: null });
      }),
      watchCommits((name, words) => {
        // A list's choice was committed as it was made; words typed into a
        // drop-down's box are committed here, as a text field's are.
        if (choiceControls.has(name) && words === undefined) return;
        // Words that are an option's own chose that option: the value the
        // form stores for it is what the view holds, and what is checked.
        const choice = choices.get(name);
        const typed = choice && words !== undefined ? optionValue(choice, words) : words;
        if (commits.has(name)) commit(name);
        commits.set(name, { timer: window.setTimeout(() => commit(name, true), 400), typed });
      }),
    ];
    attachFormChecks({
      leaveBox: () => {
        const box = boxTypedInto();
        const field = box && model.fields.find((one) => one.name === box.name);
        if (!box || !field || !hasScripts(field)) return () => {};
        const { selectionStart, selectionEnd } = box;
        box.blur();
        return () => {
          // Unless the person has gone on elsewhere meanwhile.
          if (closed || !box.isConnected || boxTypedInto() || (document.activeElement && document.activeElement !== document.body)) return;
          box.focus({ preventScroll: true });
          box.setSelectionRange(selectionStart, selectionEnd);
        };
      },
      settled: async (limitMs) => {
        const until = performance.now() + limitMs;
        while (!closed && (commits.size > 0 || running || queue.length > 0 || applying > 0)) {
          if (performance.now() >= until) return false;
          await new Promise((resolve) => window.setTimeout(resolve, 20));
        }
        return true;
      },
      takeRefused: () => {
        const name = refused;
        refused = null;
        return name;
      },
    });
    return () => {
      closed = true;
      attachFormChecks(null);
      commits.forEach((pending) => window.clearTimeout(pending.timer));
      unsubscribe.forEach((off) => off());
    };
  }, [client, dispatch, embedRegistry, model, active, attachFormChecks]);

  const value = useMemo(() => ({ model }), [model]);
  return <FormContext.Provider value={value}>{children}</FormContext.Provider>;
}
