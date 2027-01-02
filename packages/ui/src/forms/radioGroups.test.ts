import { afterEach, describe, expect, it } from 'vitest';
import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { clearFailures, currentFailures } from '../core/failures';
import { installRadioGroups } from './radioGroups';

type Event = { type: string; documentId: string; committed: boolean; annotation: { id: string; type: number; field: { type: number } } };

/** EmbedPDF's annotation and form plugins, as far as joining buttons uses them. */
function viewer(fails = false) {
  const joined: [string, string, string][] = [];
  const here = new Set<string>();
  let tool: { id: string } | null = null;
  let onEvent: (event: Event) => void = () => {};
  let onTool: (event: { documentId: string; tool: { id: string } | null }) => void = () => {};
  const plugins: Record<string, unknown> = {
    annotation: {
      forDocument: () => ({ getActiveTool: () => tool, getAnnotationById: (id: string) => (here.has(id) ? {} : null) }),
      onAnnotationEvent: (listener: typeof onEvent) => ((onEvent = listener), () => (onEvent = () => {})),
      onActiveToolChange: (listener: typeof onTool) => ((onTool = listener), () => (onTool = () => {})),
    },
    form: {
      shareField: (id: string, other: string, documentId: string) => {
        joined.push([id, other, documentId]);
        return { toPromise: () => (fails ? Promise.reject(new Error('engine')) : Promise.resolve(true)) };
      },
    },
  };
  const registry = { getPlugin: (id: string) => ({ provides: () => plugins[id] }) } as unknown as PluginRegistry;
  return {
    registry,
    joined,
    hold: (id: string | null) => onTool({ documentId: 'doc', tool: (tool = id ? { id } : null) }),
    make: (id: string, { kind = 3, documentId = 'doc' } = {}) => {
      here.add(id);
      for (const committed of [false, true]) onEvent({ type: 'create', documentId, committed, annotation: { id, type: 20, field: { type: kind } } });
    },
    remove: (id: string) => here.delete(id),
  };
}

afterEach(clearFailures);

describe('radio buttons drawn by hand', () => {
  it('join while the tool stays in the hand, and start again when it is taken again', () => {
    const view = viewer();
    installRadioGroups(view.registry);
    view.hold('formRadioButton');
    view.make('a');
    view.make('b');
    view.make('c');
    view.hold(null);
    view.hold('formRadioButton');
    view.make('d');
    view.make('e');
    expect(view.joined).toEqual([['b', 'a', 'doc'], ['c', 'a', 'doc'], ['e', 'd', 'doc']]);
  });

  it('a button put back with Redo goes back to its question, whichever of the others are left', () => {
    const view = viewer();
    installRadioGroups(view.registry);
    view.hold('formRadioButton');
    view.make('a');
    view.make('b');
    view.hold(null);
    view.remove('a');
    view.make('a');
    expect(view.joined.at(-1)).toEqual(['a', 'b', 'doc']);
  });

  it('other fields, buttons not drawn by hand and other documents are left', () => {
    const view = viewer();
    const stop = installRadioGroups(view.registry);
    view.make('pasted-1');
    view.make('pasted-2');
    view.hold('formRadioButton');
    view.make('a');
    view.make('box', { kind: 2 });
    view.make('z', { documentId: 'other' });
    expect(view.joined).toEqual([]);
    stop();
    view.make('b');
    expect(view.joined).toEqual([]);
  });

  it('says so when a button could not be joined', async () => {
    const view = viewer(true);
    installRadioGroups(view.registry);
    view.hold('formRadioButton');
    view.make('a');
    view.make('b');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(currentFailures().map((failure) => failure.kind)).toEqual(['radioJoin']);
  });
});
