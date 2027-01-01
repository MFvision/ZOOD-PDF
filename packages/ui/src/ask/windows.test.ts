import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * A page hears what the host sends to its own window, or to every window,
 * and nothing else (`core/host-tauri.ts`, `listen`). The bubble once heard
 * what the island was told, by an accident of how pages listened; when that
 * was put right it stopped glowing, and no test said so. This reads the
 * host's code: each event an Ask ZOOD page waits for is sent to that page.
 */
const HOST = join(__dirname, '../../../../apps/desktop/src-tauri/src');
const rust = readdirSync(HOST, { recursive: true, encoding: 'utf8' })
  .filter((name) => name.endsWith('.rs'))
  .map((name) => readFileSync(join(HOST, name), 'utf8').replace(/\s+/g, ' '))
  .join('\n');
const page = (name: string) => readFileSync(join(__dirname, name), 'utf8');

const PAGES = [
  ['Island.tsx', 'LABEL'],
  ['Glow.tsx', 'GLOW_LABEL'],
  ['Point.tsx', 'POINT_LABEL'],
  ['Bubble.tsx', 'BUBBLE_LABEL'],
] as const;

describe.each(PAGES)('%s', (file, label) => {
  const events = [...page(file).matchAll(/onHostEvent(?:<[^(]*>)?\('([^']+)'/g)].map((match) => match[1]!);

  it('waits for something from the host', () => expect(events.length).toBeGreaterThan(0));

  it.each(events)('is sent %s', (event) => {
    const constant = new RegExp(`const (\\w+): &str = "${event}"`).exec(rust)?.[1];
    expect(constant, `no constant for ${event}`).toBeDefined();
    const toIt = new RegExp(`(?<![A-Z_])${label}, ${constant}\\b`).test(rust);
    const toAll = new RegExp(`\\.emit\\( (?:crate::ai::)?${constant}\\b|\\.emit\\(${constant}\\b`).test(rust);
    expect(toIt || toAll, `${event} is never sent to ${label}`).toBe(true);
  });
});
