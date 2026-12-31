import { fitted, tooLong } from '../ai/profile/fit';
import type { Box } from '../ai/profile/fit';
import { fieldTarget, headsATrade, headsAnUnknown, headsTheOffice, labelKey, namesAnotherPerson, namesTheFiller, proposeFill, readLabel, readsWhole, titleAbout } from '../ai/profile/wallet';
import type { Target, WalletProfile } from '../ai/profile/wallet';
import type { PageRect, Proposal } from './formTypes';

/**
 * What My details offers for the places found on a page with no fields
 * (`ScanBlanks.tsx`). A form's own fields are named by whoever made it; here
 * there are only the words beside each place, often read off a scan, so more
 * is asked before a value is offered as the person's own:
 *
 * - what the heading over it says («بيانات ولي الأمر», "In an emergency we
 *   call"), and who the places before it on its line are about: a "Phone"
 *   there is somebody else's;
 * - that every word of its label was understood, that no other place asks for
 *   the same, and that no manager or relative was named just above. Where one
 *   of those fails the value is shown and not ticked (`sure` is false): the
 *   person knows whose it is, ZOOD does not.
 */

/** Words of a page and where they stand, in points from its top-left as shown. */
export interface PageWord {
  text: string;
  bbox: PageRect;
}

export interface Offer {
  target: Target;
  value: string;
  /** Ticked when it is shown; otherwise the person is asked to. */
  sure: boolean;
}

/** What a place takes, for a value to be written its way: a date's pattern, a row of letter boxes. */
export function boxOf(place: Pick<Proposal, 'kind' | 'pattern' | 'comb'>): Box {
  const boxes = place.comb ?? 0;
  if (place.kind === 'hijri') return { hijri: true, ...(boxes ? { maxLength: boxes } : {}) };
  if (place.kind === 'date') {
    // In letter boxes a date is its digits alone.
    if (boxes) return { maxLength: boxes, ...(boxes === 8 ? { datePattern: 'ddmmyyyy' } : boxes === 6 ? { datePattern: 'ddmmyy' } : {}) };
    return { datePattern: place.pattern ?? 'dd/mm/yyyy' };
  }
  return boxes ? { maxLength: boxes } : {};
}

/** Words read past this many on one page are not looked at for headings. */
const MAX_WORDS = 4000;
/** A heading is short: a longer line is something to read, whoever it mentions. */
const HEADING_WORDS = 10;

/** `words` turned with the scan they were read from: OCR reads a crooked page straightened by `angle` degrees. */
export function turnedBack(words: readonly PageWord[], angle: number, page: { width: number; height: number }): PageWord[] {
  if (!angle) return [...words];
  const t = (angle * Math.PI) / 180;
  const [cx, cy] = [page.width / 2, page.height / 2];
  return words.map(({ text, bbox: [x0, y0, x1, y1] }) => {
    const [dx, dy] = [(x0 + x1) / 2 - cx, (y0 + y1) / 2 - cy];
    const x = cx + dx * Math.cos(t) + dy * Math.sin(t);
    const y = cy - dx * Math.sin(t) + dy * Math.cos(t);
    const [w, h] = [(x1 - x0) / 2, (y1 - y0) / 2];
    return { text, bbox: [x - w, y - h, x + w, y + h] };
  });
}

interface Piece {
  text: string;
  box: PageRect;
  words: number;
}

const middle = (box: PageRect) => (box[1] + box[3]) / 2;
const height = (box: PageRect) => box[3] - box[1];

/** The words in the pieces a person sees: side by side with no wide gap, in the order they were read. */
export function piecesOf(words: readonly PageWord[]): Piece[] {
  const pieces: Piece[] = [];
  for (const { text, bbox } of words.slice(0, MAX_WORDS)) {
    if (!text.trim()) continue;
    const count = text.trim().split(/\s+/).length;
    const near = [...pieces].reverse().find((piece) => {
      const tall = Math.max(height(piece.box), height(bbox));
      const gap = Math.max(bbox[0] - piece.box[2], piece.box[0] - bbox[2]);
      return Math.abs(middle(piece.box) - middle(bbox)) < tall * 0.6 && gap < tall * 1.6;
    });
    if (near) {
      near.text += ` ${text.trim()}`;
      near.words += count;
      near.box = [Math.min(near.box[0], bbox[0]), Math.min(near.box[1], bbox[1]), Math.max(near.box[2], bbox[2]), Math.max(near.box[3], bbox[3])];
    } else pieces.push({ text: text.trim(), box: [...bbox], words: count });
  }
  return pieces;
}

/** What a company's part of a form asks that My details holds as the person's: where they work, and as what. */
const OF_WORK = new Set<string>(['employer', 'crNumber', 'vatNumber', 'jobTitle', 'employeeNo']);
/** A title has at most a number and a date above it. */
const TITLE_PLACES = 3;

/** What is asked of a place to tell whose it is. */
export type Placed = Pick<Proposal, 'id' | 'kind' | 'name' | 'tooltip' | 'named' | 'rect' | 'rtl'>;

const labelOf = (place: Pick<Placed, 'name' | 'tooltip' | 'named'>) => (place.named === false ? '' : place.tooltip || place.name);
const sameRow = (a: PageRect, b: PageRect) => Math.abs(a[3] - b[3]) < Math.max(8, Math.min(height(a), height(b)) * 0.6);
/** «صلة القرابة», "Relationship": asked of somebody who is not the person. */
const KINSHIP = /(^| )(relationship|relation|صله|القرابه|قرابه)( |$)/;
/** Somebody a parent or a relative fills a form in for… */
const IN_CARE = /(^| )(student|pupil|patient|(ال|لل)?(طالب|طالبه|تلميذ|تلميذه|مريض|مريضه))( |$)/;
/** …and the word that says one does: a school's slip asks for the child's name and the guardian's signature. */
const CARER = /(^| )(guardian|parent|parents|(و|ل|ال|لل)?ولي (ال)?امر\p{L}*)( |$)/u;

/**
 * The places of a page that are about somebody else (`'other'`), and those
 * that may be (`'maybe'`): what the headings, the line and the places just
 * above say. `words` are the page's own, or what was read off its scan.
 */
export function aboutOthers(places: readonly Placed[], words: readonly PageWord[]): Map<string, 'other' | 'maybe'> {
  const out = new Map<string, 'other' | 'maybe'>();
  const mark = (place: Placed, as: 'other' | 'maybe') => {
    if (out.get(place.id) !== 'other') out.set(place.id, as);
  };
  const labels = places.map((place) => ` ${labelKey(labelOf(place))} `).filter((label) => label.trim());
  const isLabel = (piece: Piece) => {
    const said = labelKey(piece.text);
    return said !== '' && labels.some((label) => label.includes(` ${said} `) || ` ${said} `.includes(label));
  };
  const headings = piecesOf(words)
    .filter((piece) => piece.words <= HEADING_WORDS && /\p{L}{2}/u.test(piece.text) && !isLabel(piece))
    .sort((a, b) => a.box[1] - b.box[1]);

  // From the top down: the short lines since the last place are the heading of those that follow.
  const written = places.filter((place) => place.kind !== 'checkbox').sort((a, b) => a.rect[3] - b.rect[3]);
  let next = 0;
  let last: PageRect | null = null;
  const sections: { other: boolean; unknown: boolean; trade: 'trade' | 'company' | null; title: boolean; places: Placed[] }[] = [];
  for (const place of written) {
    const group: Piece[] = [];
    while (next < headings.length && middle(headings[next]!.box) < place.rect[3]) {
      const piece = headings[next]!;
      next += 1;
      // On the line of a place it stands with that place, and heads nothing.
      if (!written.some((one) => Math.abs(middle(piece.box) - middle(one.rect)) < Math.max(height(one.rect), height(piece.box)) * 0.7)) group.push(piece);
    }
    if (sections.length === 0 || (group.length > 0 && !(last && sameRow(last, place.rect)))) {
      // Near the top of the page the title stands among them.
      const about = group.map((piece) => (written.indexOf(place) < TITLE_PLACES ? titleAbout(piece.text) : undefined));
      const heads = group.filter((_, at) => about[at] === undefined);
      // "For office use only" beside a title is a box of its own: what is under the title, or "Personal details", is not in it.
      const own = group.reduce((found, piece, at) => (about[at] !== undefined || (namesTheFiller(piece.text) && !headsTheOffice(piece.text)) ? at : found), -1);
      sections.push({
        other: heads.some((piece) => namesAnotherPerson(piece.text)) || group.some((piece, at) => at > own && about[at] === undefined && headsTheOffice(piece.text)),
        unknown: heads.some((piece) => headsAnUnknown(piece.text)),
        trade: heads.map((piece) => headsATrade(piece.text)).find((found) => found !== null) ?? null,
        title: about.includes('maybe') && !heads.some((piece) => namesTheFiller(piece.text)),
        places: [],
      });
    }
    const section = sections.at(-1)!;
    section.places.push(place);
    if (section.other) mark(place, 'other');
    else if (section.unknown || ((section.title || section.trade) && !namesTheFiller(labelOf(place)) && !(section.trade === 'company' && OF_WORK.has(readLabel(labelOf(place), {}) ?? '')))) mark(place, 'maybe');
    last = place.rect;
  }

  // Along each line, in the direction it is read: after "Manager's name", the phone is the manager's.
  const other = (place: Placed) => readLabel(labelOf(place), {}) === 'other' && namesAnotherPerson(labelOf(place));
  for (const place of written) {
    const row = written.filter((one) => sameRow(one.rect, place.rect));
    const before = row.filter((one) => one !== place && (place.rtl ? one.rect[0] > place.rect[0] : one.rect[0] < place.rect[0]));
    if (before.some(other) || row.some((one) => KINSHIP.test(labelKey(labelOf(one))))) mark(place, 'other');
  }
  if (piecesOf(words).some((piece) => CARER.test(labelKey(piece.text))) || written.some((place) => CARER.test(labelKey(labelOf(place))))) {
    for (const place of written) if (IN_CARE.test(labelKey(labelOf(place)))) mark(place, 'maybe');
  }
  // And downwards: the places after it may still be about them, until a heading says otherwise.
  for (const section of sections) {
    let named = false;
    section.places.forEach((place, at) => {
      const kin = KINSHIP.test(labelKey(labelOf(place)));
      // "Name, Relationship, Phone", one under another: the name before it too.
      if (kin && at > 0) mark(section.places[at - 1]!, 'maybe');
      if (kin || other(place)) named = true;
      // "Patient's name" after the doctor's: from here on it is the person again.
      else if (named && namesTheFiller(labelOf(place)) && !sameRow(place.rect, section.places[at - 1]!.rect)) named = false;
      else if (named) mark(place, 'maybe');
    });
  }
  return out;
}

/**
 * What `profile` has for each place, by its id; places it has nothing for,
 * and those about somebody else, are not in the answer. `wordsOf` gives a
 * page's words, turned as the page is (`turnedBack`), once for each time it
 * was read: a heading that one reading made out is enough.
 */
export function offersFor(
  places: readonly Proposal[],
  wordsOf: (page: number) => readonly (readonly PageWord[])[],
  profile: WalletProfile,
  learned: Readonly<Record<string, Target>>,
): Map<string, Offer> {
  const offers = new Map<string, Offer>();
  const others = new Map<string, 'other' | 'maybe'>();
  for (const page of new Set(places.map((place) => place.page))) {
    const here = places.filter((place) => place.page === page);
    const readings = wordsOf(page);
    for (const words of readings.length > 0 ? readings : [[]]) {
      for (const [id, as] of aboutOthers(here, words)) if (others.get(id) !== 'other') others.set(id, as);
    }
  }
  const said = new Map<string, number>();
  for (const place of places) said.set(labelKey(labelOf(place)), (said.get(labelKey(labelOf(place))) ?? 0) + 1);

  const given = new Set<Target>();
  for (const place of places) {
    const label = labelOf(place);
    if (!label || place.kind === 'checkbox' || place.kind === 'signature' || others.get(place.id) === 'other') continue;
    const box = boxOf(place);
    const field = { name: label, label, current: '', ...box };
    const [found] = proposeFill([field], profile, learned);
    if (!found) continue;
    // A date goes in a date's place and nothing else does.
    const date = /^\d{4}-\d{2}-\d{2}$/.test(found.value) || found.target === 'birthDate' || found.target === 'passportExpiry';
    if (place.kind === 'date' && !date) continue;
    const taught = fieldTarget(field, learned) !== fieldTarget(field, {});
    const sure =
      !place.guessed && others.get(place.id) !== 'maybe' && (taught || found.target.startsWith('custom.') || readsWhole(label)) && said.get(labelKey(label)) === 1 && !given.has(found.target);
    given.add(found.target);
    offers.set(place.id, { target: found.target, value: fitted(found.value, box), sure: sure && !tooLong(found.value, box) });
  }
  return offers;
}
