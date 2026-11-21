import { describe, expect, it } from 'vitest';
import { toolbarModel } from './nativeToolbarModel';
import type { ToolbarInput } from './nativeToolbarModel';

const on = (label: string) => ({ label, enabled: true, on: false });
const choice = (id: string) => ({ id, label: id, enabled: true, checked: false, separatorBefore: false });

function input(change: Partial<ToolbarInput> = {}): ToolbarInput {
  return {
    rtl: false,
    title: 'Invoice',
    subtitle: 'Page 2 of 9',
    leadingPanel: null,
    hasDocument: true,
    organizing: false,
    markupOffered: true,
    editing: false,
    inspectorOffered: true,
    remoteOffered: true,
    page: { current: 2, total: 9, label: 'Go to page', previous: 'Previous', next: 'Next' },
    zoom: { title: '125%', label: 'Zoom', choices: [choice('fit-width'), choice('zoom:1')] },
    tools: { title: 'Tools', label: 'Choose a tool', choices: [choice('tool-edit')] },
    share: { label: 'Share', choices: [choice('share:email')] },
    commands: Object.fromEntries(
      ['left-pane', 'zoom-in', 'zoom-out', 'markup', 'edit-mode', 'undo', 'redo', 'find', 'read-aloud', 'save', 'present', 'phone-remote', 'right-pane'].map((id) => [id, on(id)]),
    ),
    ...change,
  };
}

const ids = (model: ReturnType<typeof toolbarModel>) => model.items.filter((item) => item.kind === 'button' || item.kind === 'menu').map((item) => item.id);

describe('the system toolbar model', () => {
  it('holds everything the page toolbar offers for a document', () => {
    expect(ids(toolbarModel(input()))).toEqual([
      'left-pane',
      'page-previous',
      'page-go',
      'page-next',
      'zoom-out',
      'zoom',
      'zoom-in',
      'markup',
      'edit-mode',
      'tools',
      'find',
      'read-aloud',
      'save',
      'share',
      'present',
      'phone-remote',
      'right-pane',
    ]);
  });

  it('shows the page as words and stops at the ends', () => {
    const model = toolbarModel(input({ page: { current: 1, total: 1, label: 'Go', previous: 'P', next: 'N' } }));
    expect(model.items.find((item) => item.id === 'page-go')?.title).toBe('1 / 1');
    expect(model.items.find((item) => item.id === 'page-previous')?.enabled).toBe(false);
    expect(model.items.find((item) => item.id === 'page-next')?.enabled).toBe(false);
  });

  it('adds undo and redo only while editing', () => {
    expect(ids(toolbarModel(input()))).not.toContain('undo');
    expect(ids(toolbarModel(input({ editing: true })))).toEqual(expect.arrayContaining(['undo', 'redo']));
  });

  it('has no pages, zoom or find over the page grid', () => {
    const shown = ids(toolbarModel(input({ organizing: true })));
    expect(shown).not.toContain('page-go');
    expect(shown).not.toContain('zoom');
    expect(shown).not.toContain('find');
    expect(shown).toContain('save');
  });

  it('keeps only the tools and the phone on Home', () => {
    expect(ids(toolbarModel(input({ hasDocument: false, inspectorOffered: false })))).toEqual(['tools', 'phone-remote']);
  });

  it('turns the order for Arabic and puts each pane button on its own side', () => {
    const model = toolbarModel(input({ rtl: true }));
    const shown = ids(model);
    expect(shown[0]).toBe('right-pane');
    expect(shown[shown.length - 1]).toBe('left-pane');
    expect(model.items.find((item) => item.id === 'left-pane')?.symbol).toBe('sidebar.right');
    expect(model.items.find((item) => item.id === 'page-previous')?.symbol).toBe('chevron.right');
  });

  it('starts past a glass panel on the left, the document\'s name with it', () => {
    const plain = toolbarModel(input());
    expect(plain.hideTitle).toBe(false);
    expect(plain.items.some((item) => item.kind === 'gap' || item.kind === 'label')).toBe(false);

    const model = toolbarModel(input({ leadingPanel: 258 }));
    expect(model.hideTitle).toBe(true);
    expect(model.items[0]).toMatchObject({ kind: 'gap', width: 258 + 12 - 84 });
    expect(model.items[1]).toMatchObject({ kind: 'label', title: 'Invoice' });
    expect(model.items[2]?.id).toBe('left-pane');
    // Arabic keeps the system's title: its side bar is on the right.
    expect(toolbarModel(input({ leadingPanel: 258, rtl: true })).hideTitle).toBe(false);
    // Home's side bar runs the height too: no system title over it, and no document's name.
    const home = toolbarModel(input({ leadingPanel: 258, hasDocument: false }));
    expect(home.hideTitle).toBe(true);
    expect(home.items.some((item) => item.kind === 'gap' || item.kind === 'label')).toBe(false);
  });

  it('gives every item its own id', () => {
    const all = toolbarModel(input({ editing: true })).items.map((item) => item.id);
    expect(new Set(all).size).toBe(all.length);
  });
});
