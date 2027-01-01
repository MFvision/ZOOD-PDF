import { describe, expect, it } from 'vitest';
import { tookToo, tookTooSentences } from './tookToo';

describe('what a redaction took off besides the words', () => {
  it('is said of each kind that went, and of nothing when only words did', () => {
    expect(tookToo(3, { comments: 0, fields: 0, imagesRemoved: 0 })).toBeNull();
    expect(tookToo(3, {})).toBeNull();
    expect(tookToo(null, { comments: 1 })).toBeNull();
    const took = tookToo(3, { comments: 2, fields: 0, imagesRemoved: 1 })!;
    expect(took).toEqual({ tab: 3, comments: 2, fields: 0, pictures: 1 });
    expect(tookTooSentences(took)).toEqual([
      { key: 'redact.took.comments', n: 2 },
      { key: 'redact.took.pictures', n: 1 },
      { key: 'redact.took.unsaved', n: 0 },
    ]);
    // Once it is saved, the file does not have them any more.
    expect(tookTooSentences({ ...took, saved: true })).toEqual([
      { key: 'redact.took.comments', n: 2 },
      { key: 'redact.took.pictures', n: 1 },
    ]);
  });
});
