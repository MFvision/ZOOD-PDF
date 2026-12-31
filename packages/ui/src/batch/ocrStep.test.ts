import { expect, it, vi } from 'vitest';
import { translate } from '../i18n/messages';
import type { TKey, TParams } from '../i18n/messages';
import type * as Run from '../ocr/run';
import { findStep } from './steps';
import type { StepContext } from './steps';

vi.mock('../ocr/run', async (original) => ({
  ...(await original<typeof Run>()),
  recognizeFile: () => Promise.resolve({ bytes: new Uint8Array([1]), unread: [1], unclear: [0, 2, 3] }),
}));

it('Scan & OCR in a batch names the pages it could not read, whole or in part', async () => {
  const said: string[] = [];
  const context = {
    recognizer: () => Promise.resolve({}),
    onDetail: () => {},
    onLeftOut: ({ key, params }: { key: TKey; params?: TParams }) => said.push(translate('en', key, params).replace(/[\u2066-\u2069]/g, '')),
  } as unknown as StepContext;
  const step = findStep('ocr')!;
  await step.run({ bytes: new ArrayBuffer(0), extension: 'pdf' }, step.defaults(), context);
  expect(said).toEqual([
    'No text could be read on these pages: 2.',
    'Some print on these pages was too unclear to read and may be missing: 1, 3–4. Check it against the page, amounts most of all.',
  ]);
});
