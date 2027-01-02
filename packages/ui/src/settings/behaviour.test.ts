import { describe, expect, it } from 'vitest';
import { chosenChips } from '../ai/chat/chips';
import { answerIn } from '../ai/chat/prompts';
import { LAYOUT_COMMANDS, declaresRightToLeft, forgetZooms, rememberZoom, rememberedZoom } from '../embed/embedSettings';
import { partOfDay } from '../home/Greeting';
import { patternName } from '../quick/output';
import { ringToolsFor } from '../quick/plan';
import { applyEdit } from '../edit/editStack';
import type { EditStack } from '../edit/editStack';
import { outputFor } from '../quick/output';
import { getSettings, updateSettings } from '../state/settings';

const bytes = (text: string) => new TextEncoder().encode(text).buffer;

describe('settings that change what the app does', () => {
  it('lays pages out with EmbedPDF’s own commands', () => {
    expect(LAYOUT_COMMANDS.two).toContain('spread:odd');
    expect(LAYOUT_COMMANDS.book).toContain('spread:even');
    expect(LAYOUT_COMMANDS.single).toContain('scroll:horizontal');
    expect(LAYOUT_COMMANDS.continuous).toEqual(['scroll:vertical', 'spread:none']);
  });

  it('reads a book’s right-to-left order from the file', () => {
    expect(declaresRightToLeft(bytes('<< /ViewerPreferences << /Direction /R2L >> >>'))).toBe(true);
    expect(declaresRightToLeft(bytes('<< /Direction/R2L >>'))).toBe(true);
    expect(declaresRightToLeft(bytes('<< /Direction /L2R >>'))).toBe(false);
  });

  it('remembers the zoom each file was read at', () => {
    const items = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => items.set(k, v), removeItem: (k: string) => items.delete(k) },
    });
    rememberZoom('a.pdf', { scale: 1.456, mode: 'custom' });
    rememberZoom('b.pdf', { scale: 1, mode: 'fit-page' });
    expect(rememberedZoom('a.pdf')).toBe(1.46);
    expect(rememberedZoom('b.pdf')).toBe('fit-page');
    expect(rememberedZoom('c.pdf')).toBeNull();
    // Taken off the recent files, and all of them cleared: no name stays.
    forgetZooms('a.pdf');
    expect([rememberedZoom('a.pdf'), rememberedZoom('b.pdf')]).toEqual([null, 'fit-page']);
    forgetZooms();
    expect([...items.values()].join()).not.toContain('b.pdf');
    Reflect.deleteProperty(globalThis, 'localStorage');
  });

  it('greets by the time of day', () => {
    expect(partOfDay(7)).toBe('morning');
    expect(partOfDay(13)).toBe('afternoon');
    expect(partOfDay(21)).toBe('evening');
    expect(partOfDay(2)).toBe('evening');
  });

  it('shows the chosen prompts in the chosen order', () => {
    expect(chosenChips(['quiz', 'summarize', 'email'], ['email']).map((chip) => chip.id)).toEqual(['quiz', 'summarize']);
  });

  it('answers in the chosen language', () => {
    expect(answerIn('What is this?', 'question')).toBe('Write in English.');
    expect(answerIn('ما هذا؟', 'question')).toContain('Arabic');
    expect(answerIn('What is this?', 'ar')).toContain('Arabic');
    expect(answerIn('ما هذا؟', 'en')).toBe('Write in English.');
  });

  it('puts the chosen tools on the ring, in order, of those that fit', () => {
    expect(ringToolsFor(['a.pdf'], ['rotate', 'compress']).map((tool) => tool.id)).toEqual(['rotate', 'compress']);
    expect(ringToolsFor(['a.jpg'], ['rotate', 'topdf']).map((tool) => tool.id)).toEqual(['topdf']);
    expect(ringToolsFor(['a.pdf'], []).length).toBeGreaterThan(0);
    expect(patternName('{name} ({tool})', 'a.pdf', '-x', 'pdf')).toBe('a (x).pdf');
  });

  // The settings themselves, as kept, read by the code that acts on them
  // (e2e/settings-behaviour.spec.ts proves the controls; these prove the act).
  it('keeps as many undo steps as Settings › History says, each of its three values', () => {
    for (const steps of [50, 100, 200] as const) {
      updateSettings({ undoSteps: steps });
      let stack: EditStack = { entries: [], cursor: 0 };
      for (let n = 0; n < 260; n += 1) stack = applyEdit(stack, { kind: 'text', n } as unknown as EditStack['entries'][number]);
      expect(stack.entries.length, `${steps} steps`).toBe(steps);
      expect((stack.entries.at(-1) as unknown as { n: number }).n, 'the newest is kept, the oldest go').toBe(259);
    }
    updateSettings({ undoSteps: 100 });
  });

  it('answers in the language Settings › AI says, each of its three values', () => {
    updateSettings({ answerLanguage: 'ar' });
    expect(answerIn('What is this?')).toContain('Arabic');
    updateSettings({ answerLanguage: 'en' });
    expect(answerIn('ما هذا؟')).toBe('Write in English.');
    updateSettings({ answerLanguage: 'question' });
    expect(answerIn('ما هذا؟')).toContain('Arabic');
    expect(answerIn('What is this?')).toBe('Write in English.');
  });

  it('puts a quick tool’s result where Settings › Quick tools says, named by its pattern', async () => {
    updateSettings({ output: 'beside', outputPattern: '{tool} - {name}' });
    const beside = await outputFor(getSettings(), async () => 'never asked');
    expect(beside?.target('C:\\in\\a.pdf')).toEqual({ beside: 'C:\\in\\a.pdf' });
    expect(beside?.name('a.pdf', 'compressed', 'pdf')).toBe('compressed - a.pdf');
    updateSettings({ output: 'folder', outputFolder: 'D:\\Out' });
    expect((await outputFor(getSettings(), async () => 'never asked'))?.target('C:\\in\\a.pdf')).toEqual({ dir: 'D:\\Out' });
    updateSettings({ output: 'ask' });
    expect((await outputFor(getSettings(), async () => 'E:\\Asked'))?.target('C:\\in\\a.pdf')).toEqual({ dir: 'E:\\Asked' });
    expect(await outputFor(getSettings(), async () => null), 'the question closed: nothing runs').toBeNull();
    updateSettings({ output: 'beside', outputFolder: '', outputPattern: '{name} ({tool})' });
  });
});
