import type { TKey } from '../i18n/messages';

/**
 * What lay under a mark besides words and went with them. It cannot be undone
 * (the words would come back with it), so it is said, until it is closed: a
 * comment or a filled field went in silence (the judge of row L76, 2027-01-01).
 */
export interface TookToo {
  /** The tab it was done in: of another one it says nothing. */
  tab: number;
  comments: number;
  fields: number;
  /** Pictures that could not be changed in part. */
  pictures: number;
  /** The file was saved since: it has them no more. */
  saved?: boolean;
}

/** What `redact.applyWaiting` answered, as a notice; null when only words went. */
export function tookToo(tab: number | null, answer: { comments?: number; fields?: number; imagesRemoved?: number }): TookToo | null {
  const took = { comments: answer.comments ?? 0, fields: answer.fields ?? 0, pictures: answer.imagesRemoved ?? 0 };
  return tab === null || took.comments + took.fields + took.pictures === 0 ? null : { tab, ...took };
}

/** Its sentences, in order: each kind that went, and until it is saved where it still is. */
export function tookTooSentences(took: TookToo): { key: TKey; n: number }[] {
  const said: { key: TKey; n: number }[] = [
    { key: 'redact.took.comments', n: took.comments },
    { key: 'redact.took.fields', n: took.fields },
    { key: 'redact.took.pictures', n: took.pictures },
  ];
  return [...said.filter(({ n }) => n > 0), ...(took.saved ? [] : [{ key: 'redact.took.unsaved' as const, n: 0 }])];
}
