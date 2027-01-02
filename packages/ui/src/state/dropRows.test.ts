import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, DROP_ROW_MAX, ONE_TIME_CHANGES, sanitizeSettings } from './settings';

describe('the drop panel rows', () => {
  it('come with To phone among the big tiles, within the row’s room', () => {
    expect(DEFAULT_SETTINGS.dropBig).toEqual(['tile:web', 'tile:send', 'tile:print', 'more:phone']);
    expect(DEFAULT_SETTINGS.dropBig.length).toBeLessThanOrEqual(DROP_ROW_MAX.big);
    expect(DEFAULT_SETTINGS.dropPills).not.toContain('more:phone');
  });

  it('move To phone up for a panel laid out as it first came, once (settingsLoader.test.ts: never again)', () => {
    const before = { dropBig: ['tile:web', 'tile:send', 'tile:print'], dropSmall: ['format:pdf'], dropPills: ['more:ask', 'more:phone', 'more:tools'] };
    const read = sanitizeSettings(before);
    expect(read.dropPills, 'reading alone leaves it').toContain('more:phone');
    const after = { ...read, ...ONE_TIME_CHANGES.find((one) => one.mark === 'zood.settings.phoneUp')!.change(read, before) };
    expect(after.dropBig).toEqual(['tile:web', 'tile:send', 'tile:print', 'more:phone']);
    expect(after.dropPills).toEqual(['more:ask', 'more:tools']);
  });

  it('leave a panel the person laid out themselves', () => {
    const mine = { dropBig: ['tile:print', 'tile:web'], dropSmall: [], dropPills: ['more:phone', 'tile:send'] };
    const after = sanitizeSettings(mine);
    expect(after.dropBig).toEqual(['tile:print', 'tile:web']);
    expect(after.dropPills).toEqual(['more:phone', 'tile:send']);
  });
});
