import type { TKey } from '../i18n/messages';
import type { HiddenKind } from './findings';

/**
 * What lay under a mark besides words and went with them. It cannot be undone
 * (the words would come back with it), so it is said, until it is closed: a
 * comment or a filled field went in silence (the judge of row L76, 2027-01-01).
 * And what goes on saying the words, where no mark can lie: a blacked-out
 * heading stayed in the list of bookmarks, and nobody was told (2027-01-01).
 */
export interface TookToo {
  /** The tab it was done in: of another one it says nothing. */
  tab: number;
  comments: number;
  fields: number;
  /** Pictures that could not be changed in part. */
  pictures: number;
  /** Bookmarks that still say words that were redacted. */
  bookmarks: number;
  /** The same of the document's properties: its title, its author. */
  properties: number;
  /** The file was saved since: it has them no more. */
  saved?: boolean;
}

export interface RedactAnswer {
  comments?: number;
  fields?: number;
  imagesRemoved?: number;
  bookmarksSaying?: number;
  propertiesSaying?: number;
}

/** What `redact.applyWaiting` answered, as a notice; null when only words went, and nothing else says them. */
export function tookToo(tab: number | null, answer: RedactAnswer): TookToo | null {
  const took = {
    ...{ comments: answer.comments ?? 0, fields: answer.fields ?? 0, pictures: answer.imagesRemoved ?? 0 },
    ...{ bookmarks: answer.bookmarksSaying ?? 0, properties: answer.propertiesSaying ?? 0 },
  };
  return tab === null || Object.values(took).every((n) => n === 0) ? null : { tab, ...took };
}

/** Its sentences, in order: each kind that went, and until it is saved where it still is. */
export function tookTooSentences(took: TookToo): { key: TKey; n: number }[] {
  const some = (said: { key: TKey; n: number }[]) => said.filter(({ n }) => n > 0);
  const went = some([
    { key: 'redact.took.comments', n: took.comments },
    { key: 'redact.took.fields', n: took.fields },
    { key: 'redact.took.pictures', n: took.pictures },
  ]);
  const still = some([
    { key: 'redact.still.bookmarks', n: took.bookmarks },
    { key: 'redact.still.properties', n: took.properties },
  ]);
  return [
    ...went,
    ...(went.length === 0 || took.saved ? [] : [{ key: 'redact.took.unsaved' as const, n: 0 }]),
    ...still,
    ...(still.length === 0 ? [] : [{ key: 'redact.still.how' as const, n: 0 }]),
  ];
}

/** What is left to say once Remove hidden information took out `kinds`; null when nothing is. */
export function afterRemoving(took: TookToo, kinds: ReadonlySet<HiddenKind>): TookToo | null {
  const left = { ...took };
  if (kinds.has('bookmarks')) left.bookmarks = 0;
  if (kinds.has('metadata')) left.properties = 0;
  return tookTooSentences(left).length === 0 ? null : left;
}
