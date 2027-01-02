import { expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { dirname } from 'node:path';
import { test } from './helpers';
import { INSTALLED } from './installed';

/**
 * Which engine draws in the app people get: asked of the installed app itself,
 * not read from its source (2027-01-01: two of us believed two things, and
 * what is tested follows from it). "hayro" is our own, "pdfium+hayro" is
 * PDFium for the drawing with ours beside it.
 */
test.skip(!INSTALLED, 'asks the installed app');

test('the installed app says which engine draws its pages', async ({ page, stayLocal: _ }) => {
  await page.goto('/');
  const says = await page.evaluate(() => (window as unknown as { __TAURI_INTERNALS__: { invoke(c: string): Promise<string> } }).__TAURI_INTERNALS__.invoke('core_engine'));
  const library = execFileSync('cmd', ['/c', 'dir', '/s', '/b', dirname(INSTALLED!)], { encoding: 'utf8' }).split(/\r?\n/).filter((one) => /pdfium.*\.dll$/i.test(one));
  console.log(`ENGINE on Windows: the installed app says "${says}"; PDFium's library beside it: ${library.join(', ') || 'none'}`);
  expect(['hayro', 'pdfium+hayro']).toContain(says);
});
