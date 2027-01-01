import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * Stop means stop, held in the source: in the island, whatever the host is asked to DO goes through
 * `act`, which refuses for a request the person has closed. Each lane used to check for itself, or
 * not: Esc while the window was being read still pasted the reply. The behaviour itself is proven by
 * `apps/web/e2e/ask-stop.mjs`, which presses Esc at every step of every kind of request.
 */
const island = readFileSync(new URL('./Island.tsx', import.meta.url), 'utf8');

/** Host commands that paste, type, press, click, run, move, open or save something. */
const DOES = ['ask_paste', 'ask_type', 'ask_undo', 'ask_shortcut', 'ask_click', 'ask_step_tool', 'ask_tidy_apply', 'ask_tidy_undo', 'ask_open'];

describe('nothing is done for a request that was stopped', () => {
  it.each(DOES)('%s is only asked for through act()', (command) => {
    expect(island).toContain(`'${command}'`);
    expect(island).not.toMatch(new RegExp(`invokeHost\\(\\s*'${command}'`));
  });

  it('a command is run through act() too; only showing where it is, or opening History, is not', () => {
    const direct = [...island.matchAll(/invokeHost\(\s*'ask_command',\s*(\{[^}]*\})/g)].map((found) => found[1]);
    expect(direct.filter((args) => !args?.includes("mode: 'show'"))).toEqual(["{ step, mode: 'do' }"]);
  });

  it('a lane reads which request it works for before its first wait', () => {
    // `mine` taken after an await is the number of whatever request came after it.
    for (const [, body] of island.matchAll(/\n {2}const \w+ = (?:useEffectEvent\()?async [^\n]*=> \{\n([\s\S]*?)\n {2}\}\)?;/g)) {
      const taken = body?.indexOf('const mine = era.current') ?? -1;
      const waits = body?.search(/\bawait /) ?? -1;
      if (taken >= 0 && waits >= 0) expect(taken, body?.slice(0, 80)).toBeLessThan(waits);
    }
  });
});
