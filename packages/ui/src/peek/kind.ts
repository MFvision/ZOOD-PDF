import { createKind, pictureKind } from '../create/createPdf';
import { zipEntries } from '../create/zip';
import { isContainer } from './legacy';

/**
 * Quick View: what a file is, for showing it. The name gives a first guess
 * before anything is read (so a film is not read whole only to learn that it
 * is a film); the content then decides, because a name can lie.
 */

export type PeekKind =
  /** Pages drawn by the core. */
  | 'pdf'
  /** A picture the web view draws as it is. */
  | 'picture'
  /** Made into a PDF by Create PDF, then shown as pages: Office files, web pages, Markdown, tables, pictures only the core reads. */
  | 'document'
  | 'text'
  | 'video'
  | 'sound'
  /** A zip: the list of what is in it. */
  | 'archive'
  /** Nothing here can show it: its name, size and date only. */
  | 'other';

/**
 * Office files in the container of 1997 to 2003 (`legacy.ts`). A newer one
 * with a password is in that container too, and is told as protected.
 */
const OLD_OFFICE = ['doc', 'dot', 'xls', 'xlt', 'ppt', 'pps', 'pot', 'docx', 'xlsx', 'pptx'];
const VIDEO = ['mp4', 'm4v', 'webm', 'mov', 'ogv'];
const SOUND = ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'flac'];
/** The most of a file read to show it: past this only its card is shown. */
export const MAX_SHOWN_BYTES = 200 * 1024 * 1024;
/** The most of a text file put on the screen. */
export const MAX_TEXT_LETTERS = 400_000;
/** The most entries of a zip listed. */
export const MAX_LISTED = 2000;

export function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** What the name alone says, for the kinds shown without reading the file here first. */
export function kindByName(name: string): 'video' | 'sound' | null {
  const extension = extensionOf(name);
  if (VIDEO.includes(extension)) return 'video';
  if (SOUND.includes(extension)) return 'sound';
  return null;
}

const startsWith = (bytes: Uint8Array, text: string) => {
  for (let k = 0; k < text.length; k += 1) if (bytes[k] !== text.charCodeAt(k)) return false;
  return bytes.length >= text.length;
};

/** Does this read as text? No NUL in its first kilobytes (UTF-16 says so with its mark). */
function looksLikeText(bytes: Uint8Array): boolean {
  const head = bytes.subarray(0, 4096);
  if ((head[0] === 0xff && head[1] === 0xfe) || (head[0] === 0xfe && head[1] === 0xff)) return true;
  return head.length > 0 && !head.includes(0);
}

/** What `bytes` are, with the name for what the content cannot say. */
export function peekKind(name: string, bytes: Uint8Array): PeekKind {
  const extension = extensionOf(name);
  // A PDF may start with a few stray bytes before its mark.
  const head = String.fromCharCode(...bytes.subarray(0, 1024));
  if (head.includes('%PDF-')) return 'pdf';
  const picture = pictureKind(bytes);
  if (picture) {
    // TIFF and HEIC are not drawn by every web view: Create PDF reads them.
    const throughCreate = startsWith(bytes, 'II*\0') || startsWith(bytes, 'MM\0*') || (picture === 'browser' && extension !== 'avif');
    return throughCreate ? 'document' : 'picture';
  }
  if (extension === 'ico' && bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 1) return 'picture';
  if (extension === 'svg' && looksLikeText(bytes)) return 'picture';
  if (startsWith(bytes, 'PK')) {
    const made = createKind(name, bytes);
    return made === 'docx' || made === 'xlsx' || made === 'pptx' ? 'document' : 'archive';
  }
  if (isContainer(bytes)) return OLD_OFFICE.includes(extension) ? 'document' : 'other';
  const byName = kindByName(name);
  if (byName) return byName;
  const made = createKind(name, bytes);
  if (made === 'html' || made === 'markdown' || made === 'csv') return 'document';
  // Any other file whose content reads as words is shown as words: notes, logs, settings, code.
  if (made === 'text' || looksLikeText(bytes)) return 'text';
  return 'other';
}

export interface ArchiveEntry {
  name: string;
  size: number;
  folder: boolean;
}

/** What a zip holds, by its own list: nothing in it is opened. Null for what is no zip after all. */
export function archiveEntries(bytes: Uint8Array): { entries: ArchiveEntry[]; more: number } | null {
  try {
    const all = zipEntries(bytes);
    const entries = all.slice(0, MAX_LISTED).map((entry) => ({ name: entry.name, size: entry.size, folder: entry.name.endsWith('/') }));
    return { entries, more: Math.max(0, all.length - MAX_LISTED) };
  } catch {
    return null;
  }
}

/** A size in the person's words: "1.4 MB", "٣٫٢ ميغابايت". */
export function sizeWords(bytes: number, lang: string): string {
  const units = lang === 'ar' ? ['بايت', 'كيلوبايت', 'ميغابايت', 'غيغابايت'] : ['B', 'KB', 'MB', 'GB'];
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toLocaleString(lang === 'ar' ? 'ar' : 'en', { maximumFractionDigits: unit === 0 ? 0 : 1 })} ${units[unit]}`;
}

/** The type a sound or a film is played as. */
export function mediaType(name: string): string {
  const types: Record<string, string> = {
    mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', ogv: 'video/ogg',
    mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac',
  };
  return types[extensionOf(name)] ?? 'application/octet-stream';
}

/** The type a picture is drawn as (an SVG needs its own to be drawn at all). */
export function pictureType(name: string, bytes: Uint8Array): string {
  if (startsWith(bytes, '\x89PNG')) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
  if (startsWith(bytes, 'GIF8')) return 'image/gif';
  if (startsWith(bytes, 'BM')) return 'image/bmp';
  if (startsWith(bytes, 'RIFF')) return 'image/webp';
  const extension = extensionOf(name);
  if (extension === 'svg') return 'image/svg+xml';
  if (extension === 'ico') return 'image/x-icon';
  if (extension === 'avif') return 'image/avif';
  return 'application/octet-stream';
}
