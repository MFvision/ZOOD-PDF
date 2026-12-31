import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { UPRIGHT_GLOBAL, patchEmbed } from '../../vite/embedPatches';
import { UPRIGHT_HOOK, installUpright, normalizeAngle, seenAngle, selectedTurnable, stepAngle, storedAngle, turnSelectedTo, watchTurnable } from './turnSelected';

describe('angles', () => {
  it('are whole degrees from 0 to 359', () => {
    expect(normalizeAngle(0)).toBe(0);
    expect(normalizeAngle(360)).toBe(0);
    expect(normalizeAngle(-30)).toBe(330);
    expect(normalizeAngle(725.4)).toBe(5);
    expect(normalizeAngle(359.6)).toBe(0);
    expect(normalizeAngle(Number.NaN)).toBe(0);
    expect(normalizeAngle(Number.POSITIVE_INFINITY)).toBe(0);
  });

  it('a press goes to the next multiple of the step, either way', () => {
    expect(stepAngle(0, 1)).toBe(15);
    expect(stepAngle(0, -1)).toBe(345);
    expect(stepAngle(37, 1)).toBe(45);
    expect(stepAngle(37, -1)).toBe(30);
    expect(stepAngle(345, 1)).toBe(0);
    expect(stepAngle(15, -1)).toBe(0);
  });

  it('six presses each way pass through every quarter turn exactly', () => {
    let angle = 0;
    const seen: number[] = [];
    for (let press = 0; press < 24; press += 1) {
      angle = stepAngle(angle, 1);
      seen.push(angle);
    }
    expect(seen).toContain(90);
    expect(seen).toContain(180);
    expect(seen).toContain(270);
    expect(angle).toBe(0);
    for (let press = 0; press < 6; press += 1) angle = stepAngle(angle, -1);
    expect(angle).toBe(270);
  });
});

/** EmbedPDF's annotation plugin, as far as turning uses it; the page shown `turns` quarter turns round. */
function viewer(selected: object[], tool: object | null = null, turns = 0) {
  const updates: { page: number; id: string; patch: Record<string, unknown> }[] = [];
  const listeners: (() => void)[] = [];
  const plugins: Record<string, unknown> = {
    'document-manager': {
      getActiveDocumentId: () => 'doc-1',
      // The page's own /Rotate; the view's turn comes from the rotate plugin.
      getActiveDocument: () => ({ pages: [{ rotation: 0 }, { rotation: 0 }, { rotation: turns > 1 ? 1 : 0 }] }),
      onActiveDocumentChanged: () => () => {},
    },
    rotate: { forDocument: () => ({ getRotation: () => (turns > 1 ? turns - 1 : turns) }) },
    annotation: {
      forDocument: () => ({
        getSelectedAnnotations: () => selected.map((object) => ({ object })),
        getAnnotationById: (id: string) => {
          const object = selected.find((one) => (one as { id?: string }).id === id);
          return object ? { object, commitState: (object as { commitState?: string }).commitState } : null;
        },
        findToolForAnnotation: () => tool,
        updateAnnotation: (page: number, id: string, patch: Record<string, unknown>) => updates.push({ page, id, patch }),
      }),
      // As EmbedPDF answers a rotation: the angle with both boxes.
      transformAnnotation: (_object: unknown, context: { changes: { rotation: number } }) => ({
        rotation: context.changes.rotation,
        rect: 'around the turned box',
        unrotatedRect: 'the upright box',
      }),
      onStateChange: (listener: () => void) => {
        listeners.push(listener);
        return () => listeners.splice(listeners.indexOf(listener), 1);
      },
    },
  };
  const registry = { getPlugin: (id: string) => (plugins[id] ? { provides: () => plugins[id] } : null) } as unknown as PluginRegistry;
  return { registry, updates, changed: () => listeners.forEach((listener) => listener()) };
}

const signature = { id: 'sig', type: 15, pageIndex: 2, rotation: 30, subject: 'Signature' };

describe('turning what is selected', () => {
  it('one selected signature can be turned; nothing, two things or a highlight cannot', () => {
    expect(selectedTurnable(viewer([signature]).registry)).toEqual({ id: 'sig', page: 2, angle: 30 });
    expect(selectedTurnable(viewer([{ ...signature, type: 13, rotation: undefined }]).registry)?.angle).toBe(0);
    expect(selectedTurnable(viewer([]).registry)).toBeNull();
    expect(selectedTurnable(viewer([signature, { ...signature, id: 'other' }]).registry)).toBeNull();
    expect(selectedTurnable(viewer([{ ...signature, type: 9 }]).registry)).toBeNull();
    // The tool has the last word, both ways.
    expect(selectedTurnable(viewer([signature], { interaction: { isRotatable: false } }).registry)).toBeNull();
    expect(selectedTurnable(viewer([{ ...signature, type: 3 }], { interaction: { isRotatable: () => true } }).registry)?.id).toBe('sig');
  });

  it('the change carries the angle and both boxes, so one Undo puts all three back', () => {
    const { registry, updates } = viewer([signature]);
    expect(turnSelectedTo(registry, 45)).toBe(true);
    expect(updates).toEqual([{ page: 2, id: 'sig', patch: { rotation: 45, rect: 'around the turned box', unrotatedRect: 'the upright box' } }]);
    // The same angle again changes nothing, and adds nothing to Undo.
    expect(turnSelectedTo(registry, 30)).toBe(true);
    expect(turnSelectedTo(registry, 390)).toBe(true);
    expect(updates).toHaveLength(1);
    expect(turnSelectedTo(registry, -90)).toBe(true);
    expect(updates[1]?.patch.rotation).toBe(270);
  });

  it('with nothing selected a turn does nothing', () => {
    const { registry, updates } = viewer([]);
    expect(turnSelectedTo(registry, 45)).toBe(false);
    expect(updates).toEqual([]);
  });

  it('a viewer without the plugin is nothing to turn, not an error', () => {
    const registry = { getPlugin: () => null } as unknown as PluginRegistry;
    expect(selectedTurnable(registry)).toBeNull();
    expect(turnSelectedTo(registry, 10)).toBe(false);
  });

  it('is told once per change of selection or angle', () => {
    const selected: object[] = [];
    const { registry, changed } = viewer(selected);
    const seen: (number | null)[] = [];
    const stop = watchTurnable(registry, (turnable) => seen.push(turnable ? turnable.angle : null));
    expect(seen).toEqual([null]);
    selected.push(signature);
    changed();
    changed();
    selected[0] = { ...signature, rotation: 60 };
    changed();
    selected.pop();
    changed();
    expect(seen).toEqual([null, 30, 60, null]);
    stop();
    selected.push(signature);
    changed();
    expect(seen).toHaveLength(4);
  });
});

describe('a page that is itself turned', () => {
  it('the angle shown and typed is as the page is seen', () => {
    expect(seenAngle(270, 1)).toBe(0);
    expect(storedAngle(0, 1)).toBe(270);
    expect(storedAngle(30, 3)).toBe(120);
    for (const turns of [0, 1, 2, 3]) for (const angle of [0, 30, 90, 345]) expect(seenAngle(storedAngle(angle, turns), turns)).toBe(angle);

    // /Rotate 90 and the view turned once more: half a turn in all.
    const upright = { ...signature, rotation: 180 };
    const { registry, updates } = viewer([upright], null, 2);
    expect(selectedTurnable(registry)?.angle).toBe(0);
    turnSelectedTo(registry, 30);
    expect(updates[0]?.patch.rotation).toBe(210);
  });

  it('a signature picture just placed there is stood upright, once it is in the viewer', async () => {
    expect(UPRIGHT_HOOK).toBe(UPRIGHT_GLOBAL);
    const selected: object[] = [];
    const { registry, updates } = viewer(selected, null, 1);
    const remove = installUpright(registry);
    const hook = (globalThis as Record<string, unknown>)[UPRIGHT_GLOBAL] as (id: unknown, turns: unknown) => void;
    hook('new', 1);
    expect(updates).toEqual([]);
    // In the viewer but still being written into the file: a turn now was
    // shown and then lost from the saved file. It waits.
    const placed: { id: string; type: number; pageIndex: number; commitState: string } = { id: 'new', type: 13, pageIndex: 0, commitState: 'new' };
    selected.push(placed);
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(updates).toEqual([]);
    placed.commitState = 'synced';
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(updates.map((update) => [update.id, update.patch.rotation])).toEqual([['new', 270]]);
    // Nonsense from the page is ignored.
    hook(null, 1);
    hook('new', 'x');
    hook('gone', Number.NaN);
    expect(updates).toHaveLength(1);
    remove();
    expect((globalThis as Record<string, unknown>)[UPRIGHT_GLOBAL]).toBeUndefined();
  });
});

/** EmbedPDF's interface bundle as installed: the one the app is built from. */
function embedBundle(): string {
  const viewer = realpathSync(createRequire(import.meta.url).resolve('@embedpdf/react-pdf-viewer'));
  const dist = join(dirname(viewer), '..', '..', 'snippet', 'dist');
  const file = readdirSync(dist).find((name) => /^embedpdf-[A-Za-z0-9_-]+\.js$/.test(name));
  if (!file) throw new Error(`no EmbedPDF bundle in ${dist}`);
  return readFileSync(join(dist, file), 'utf8');
}

describe('a turn made while the last one is being written', () => {
  // Two quick presses of Turn right saved the signature at 15°, not 30°: the
  // batch writing the first turn marked the mark written when it finished,
  // second turn and all (CI, 2026-12-21).
  it('is not marked written with the batch that took the turn before it', () => {
    const original = embedBundle();
    // As shipped: everything the batch took is marked written, changed since or not.
    expect(original).toContain('r.has(e)?a[e]={...t,commitState:"dirty"===t.commitState||"new"===t.commitState');
    const patched = patchEmbed(original);
    // The batch keeps each mark as it took it, and hands that to the state.
    // The mark's whole record, state and all: one deleted since keeps its
    // shape, and by its shape alone it passed for written.
    expect(patched).toContain('(i.committedAs||(i.committedAs={}))[e]=r,i.isEmpty');
    expect(patched).toContain('committedUids:a,committedAs:n.committedAs}');
    // Only a mark still as it was taken is marked written; a new one changed
    // since is left to be updated, never created twice, unless the batch was
    // deleting it: then Undo made it new again, and it has yet to be created.
    expect(patched).toContain('r.has(e)&&!(c&&e in c&&c[e]!==t)?');
    expect(patched).toContain('a[e]=r.has(e)&&"new"===t.commitState&&"deleted"!==c[e].commitState?{...t,commitState:"dirty"}:t');
    expect(patched).not.toContain('r.has(e)?a[e]={...t,commitState:"dirty"===t.commitState||"new"===t.commitState');
  });
});
