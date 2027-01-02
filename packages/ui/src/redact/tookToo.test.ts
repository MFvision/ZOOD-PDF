import { describe, expect, it } from 'vitest';
import { afterRemoving, tookToo, tookTooSentences } from './tookToo';

describe('what a redaction took off besides the words', () => {
  it('is said of each kind that went, and of nothing when only words did', () => {
    expect(tookToo(3, { comments: 0, fields: 0, imagesRemoved: 0 })).toBeNull();
    expect(tookToo(3, {})).toBeNull();
    expect(tookToo(null, { comments: 1 })).toBeNull();
    const took = tookToo(3, { comments: 2, fields: 0, imagesRemoved: 1 })!;
    expect(took).toEqual({ tab: 3, comments: 2, fields: 0, pictures: 1, bookmarks: 0, properties: 0 });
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

  it('and what still says the redacted words is said, until it is taken out', () => {
    const took = tookToo(3, { bookmarksSaying: 2, propertiesSaying: 1 })!;
    const both = [
      { key: 'redact.still.bookmarks', n: 2 },
      { key: 'redact.still.properties', n: 1 },
      { key: 'redact.still.how', n: 0 },
    ];
    // Nothing went, so nothing is said of what the file had; and a save changes nothing of this.
    expect(tookTooSentences(took)).toEqual(both);
    expect(tookTooSentences({ ...took, saved: true })).toEqual(both);
    expect(tookTooSentences(tookToo(3, { comments: 1, bookmarksSaying: 2 })!).map(({ key }) => key)).toEqual([
      'redact.took.comments',
      'redact.took.unsaved',
      'redact.still.bookmarks',
      'redact.still.how',
    ]);
    expect(afterRemoving(took, new Set(['links']))).toEqual(took);
    expect(tookTooSentences(afterRemoving(took, new Set(['bookmarks']))!).map(({ key }) => key)).toEqual(['redact.still.properties', 'redact.still.how']);
    expect(afterRemoving(took, new Set(['bookmarks', 'metadata']))).toBeNull();
  });
});
