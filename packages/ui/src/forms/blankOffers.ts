import { fitted, tooLong } from '../ai/profile/fit';
import type { Box } from '../ai/profile/fit';
import { calledIn, fieldTarget, headsAParty, headsAnUnknown, headsTheCompany, headsTheOffice, isLetterhead, isPaid, labelKey, namesAnotherPerson, namesTheFiller, proposeFill, readLabel, readsWhole, rolesIn, titleAbout } from '../ai/profile/wallet';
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

/** "Name and signature of the approving authority" holds the label "Name" and says whose. */
const MORE_THAN_A_LABEL = 4;

type Role = ReturnType<typeof rolesIn>[number] | 'paid';

/** The short lines of a page that are no place's label, from the top down. */
function headingsOf(places: readonly Placed[], words: readonly PageWord[]): Piece[] {
  const labels = places.map((place) => ` ${labelKey(labelOf(place))} `).filter((label) => label.trim());
  const isLabel = (piece: Piece) => {
    const said = labelKey(piece.text);
    return said !== '' && labels.some((label) => label.includes(` ${said} `) || (` ${said} `.includes(label) && said.split(' ').length - label.trim().split(' ').length < MORE_THAN_A_LABEL));
  };
  return piecesOf(words)
    .filter((piece) => piece.words <= HEADING_WORDS && /\p{L}{2}/u.test(piece.text) && !isLabel(piece))
    .sort((a, b) => a.box[1] - b.box[1]);
}

/** Everybody a page names who might be the person filling it in: see `rolesIn`. */
export function rolesOf(places: readonly Placed[], words: readonly PageWord[]): Set<Role> {
  const said: Role[] = headingsOf(places, words).filter((piece) => !isLetterhead(piece.text)).flatMap((piece) => rolesIn(piece.text));
  for (const place of places) {
    const label = labelOf(place);
    const reads = readLabel(label, {});
    // "Employer" asks the tenant where they work; "Seller name" says there is a seller. «المستفيد» with an account is whoever is paid.
    if (reads === 'other' || namesTheFiller(label)) said.push(...rolesIn(label));
    else if (reads?.startsWith('bank.')) said.push('paid');
  }
  return new Set(said);
}

/** Long enough that a page read in the wrong language does not come to it by chance. */
const A_WORD = /[a-z]{4}|[\u0621-\u064a]{3}/i;
const ARABIC = /[\u0621-\u064a]{3}/;
/** A heading that was made out, and whether what follows it is the person's whatever stands above: a title, "Personal details". A title is one near the top only. */
export interface Understood {
  box: PageRect;
  title: boolean;
  settles: boolean;
}
const settles = (text: string): boolean => titleAbout(text) !== undefined || (namesTheFiller(text) && !headsTheOffice(text) && !headsAnUnknown(text));
/**
 * Where a page's headings were made out. A scan is read in more than one
 * language, and in the wrong one «طلب إجازة» is "la] Lb": a word nobody
 * knows, which had every value on an Arabic page asked (2026-12-31).
 */
export function understoodOn(places: readonly Placed[], words: readonly PageWord[]): Understood[] {
  return headingsOf(places, words)
    .filter((piece) => A_WORD.test(piece.text) && (titleAbout(piece.text) !== undefined || !headsAnUnknown(piece.text) || isLetterhead(piece.text)))
    .map((piece) => ({ box: piece.box, title: titleAbout(piece.text) !== undefined && (headsAnUnknown(piece.text) || namesAnotherPerson(piece.text)), settles: settles(piece.text) }));
}
/** `box` is on the line of `piece` and as wide as most of it. */
const covers = (box: PageRect, piece: PageRect): boolean =>
  Math.abs(middle(box) - middle(piece)) < Math.max(height(box), height(piece)) * 0.6 && Math.min(box[2], piece[2]) - Math.max(box[0], piece[0]) > (piece[2] - piece[0]) * 0.6;

/**
 * What of a scan's reading is no word at all, going by its other readings:
 * Latin letters where another has Arabic (the English reader makes "Gow 3a
 * doy" of «إذن رحلة»), and a scrap such as "LJ" for a box that no other
 * reading has. Where the Arabic is there it is looked at for itself.
 */
function nonsenseIn(pieces: readonly Piece[], others: readonly Piece[]): Understood[] {
  if (others.length === 0) return [];
  return pieces
    .filter((piece) => {
      const there = others.filter((one) => covers(one.box, piece.box));
      return A_WORD.test(piece.text) ? !ARABIC.test(piece.text) && there.some((one) => ARABIC.test(one.text)) : !there.some((one) => labelKey(one.text) === labelKey(piece.text));
    })
    .map(({ box }) => ({ box, title: false, settles: false }));
}

/** The places under one heading, and what it says of them. */
interface Section {
  other: boolean;
  unknown: boolean;
  company: boolean;
  title: boolean;
  /** What it calls the person: see `calledIn`. */
  called: string[];
  places: Placed[];
}

/** A page's places by the heading they stand under, from the top down. */
function sectionsOf(places: readonly Placed[], words: readonly PageWord[], roles: ReadonlySet<Role>, read: readonly Understood[]): Section[] {
  const headings = headingsOf(places, words);

  // From the top down: the short lines since the last place are the heading of those that follow.
  const written = places.filter((place) => place.kind !== 'checkbox').sort((a, b) => a.rect[3] - b.rect[3]);
  let next = 0;
  let last: PageRect | null = null;
  const sections: Section[] = [];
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
      const top = written.indexOf(place) < TITLE_PLACES;
      const about = group.map((piece) => (top ? titleAbout(piece.text) : undefined));
      // "For office use only" beside a title is a box of its own: what is under the title, or "Personal details", is not in it.
      const own = group.reduce((found, piece, at) => (about[at] !== undefined || (titleAbout(piece.text) === undefined && settles(piece.text)) ? at : found), -1);
      const heads = group.filter((_, at) => about[at] === undefined);
      // Under a title, or what is said to be the person's, only what comes after it counts. The name over the first part is that of whoever made the form.
      const after = group.filter((piece, at) => at > own && about[at] === undefined && !(sections.length === 0 && isLetterhead(piece.text)));
      // "Owner" is the person where nobody else on the form could be.
      const parties = heads.map((piece) => headsAParty(piece.text));
      const alone = (party: number) => [...roles].every((role) => role === party || (role === 'paid' && !isPaid(party)));
      const madeOut = (piece: Piece) =>
        places.some((one) => one.kind === 'checkbox' && Math.abs(middle(piece.box) - middle(one.rect)) < Math.max(height(one.rect), height(piece.box)) * 0.7) ||
        read.some((one) => (top || !one.title) && (covers(one.box, piece.box) || (one.settles && middle(one.box) > middle(piece.box) && middle(one.box) < place.rect[3])));
      sections.push({
        other: heads.some((piece, at) => parties[at] === null && namesAnotherPerson(piece.text)) || after.some((piece) => headsTheOffice(piece.text)),
        unknown: after.some((piece) => headsAnUnknown(piece.text) && !madeOut(piece)) || parties.some((party) => party !== null && !alone(party)),
        company: heads.some((piece) => headsTheCompany(piece.text)),
        called: [...new Set(heads.flatMap((piece) => calledIn(piece.text)))],
        title: about.includes('maybe') && !heads.some((piece) => namesTheFiller(piece.text)),
        places: [],
      });
    }
    sections.at(-1)!.places.push(place);
    last = place.rect;
  }
  return sections;
}

/** What each place's label calls the person, or the one before it under the same heading, or the heading: "Patient", "Insured". Places that are not said to be anybody's are not in the answer. */
export function calledOn(places: readonly Placed[], words: readonly PageWord[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const section of sectionsOf(places, words, new Set(), [])) {
    let called = section.called;
    for (const place of section.places) {
      const label = calledIn(labelOf(place));
      if (label.length > 0) called = label;
      if (called.length > 0) out.set(place.id, called);
    }
  }
  return out;
}

/**
 * The places of a page that are about somebody else (`'other'`), and those
 * that may be (`'maybe'`): what the headings, the line and the places just
 * above say. `words` are the page's own, or what was read off its scan;
 * `roles` is who the whole form names, for a form of several pages, and
 * `read` what another reading of the page made of its headings.
 */
export function aboutOthers(places: readonly Placed[], words: readonly PageWord[], roles: ReadonlySet<Role> = rolesOf(places, words), read: readonly Understood[] = []): Map<string, 'other' | 'maybe'> {
  const out = new Map<string, 'other' | 'maybe'>();
  const mark = (place: Placed, as: 'other' | 'maybe') => {
    if (out.get(place.id) !== 'other') out.set(place.id, as);
  };
  const written = places.filter((place) => place.kind !== 'checkbox');
  const sections = sectionsOf(places, words, roles, read);
  for (const section of sections) {
    for (const place of section.places) {
      if (section.other) mark(place, 'other');
      else if (section.unknown || ((section.title || section.company) && !namesTheFiller(labelOf(place)) && !(section.company && OF_WORK.has(readLabel(labelOf(place), {}) ?? '')))) mark(place, 'maybe');
    }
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
  const read = [...new Set(places.map((place) => place.page))].map((page) => {
    const readings = wordsOf(page);
    return { here: places.filter((place) => place.page === page), readings: readings.length > 0 ? readings : [[]] };
  });
  const roles = new Set(read.flatMap(({ here, readings }) => readings.flatMap((words) => [...rolesOf(here, words)])));
  for (const { here, readings } of read) {
    const understood = readings.flatMap((words) => understoodOn(here, words));
    const pieces = readings.map(piecesOf);
    for (const [at, words] of readings.entries()) {
      const nonsense = nonsenseIn(pieces[at]!, pieces.filter((_, other) => other !== at).flat());
      for (const [id, as] of aboutOthers(here, words, roles, [...understood, ...nonsense])) if (others.get(id) !== 'other') others.set(id, as);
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
