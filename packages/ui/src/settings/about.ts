import { orReport } from '../core/failures';
import notices from '../../../../THIRD-PARTY-NOTICES.md?raw';
import ui from '../../package.json';
import { isTauriHost, openExternalUrl } from '../core/host-tauri';

/**
 * Who makes ZOOD PDF and how to reach them, for Settings › About. One place,
 * so the About page, the support e-mail and the website never disagree.
 * A field left empty is not shown.
 */
export const ABOUT = {
  version: ui.version,
  builder: { en: 'Muhammad Al-Ghammas', ar: 'محمد الغماس' },
  company: { en: 'AVA (AVAai.sa)', ar: 'AVA (AVAai.sa)' },
  email: 'app@zood.sa',
  phone: '920000077',
  copyright: 'ZOOD',
  licence: 'Apache-2.0',
} as const;

export interface Notice {
  component: string;
  licence: string;
}

/** The components THIRD-PARTY-NOTICES.md lists, each with its licence, as plain text. */
export function openSourceNotices(text: string = notices): Notice[] {
  const plain = (cell: string) =>
    cell
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/[`*]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  return text
    .split('\n')
    .filter((line) => line.startsWith('| ') && !/^\|\s*(Component|---)/.test(line))
    .map((line) => line.split('|').slice(1, -1))
    .filter((cells) => cells.length >= 2)
    .map(([component, licence]) => ({ component: plain(component!), licence: plain(licence!) }));
}

/**
 * A support e-mail, with what support needs to know already in it. `version` is the
 * installed app's (updates.appVersion); ui.version is the inner package's, 0.1.0 in a
 * release (pre-launch audit PDF-21).
 */
export function supportMail(appName: string, platform: string = navigator.userAgent, version: string = ABOUT.version): string {
  const subject = `${appName} ${version}`;
  const body = `\n\n—\n${appName} ${version}\n${platform}`;
  return `mailto:${ABOUT.email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

export function openMail(url: string): void {
  // No mail app set, or the system refused: said, instead of a button that does nothing.
  if (isTauriHost()) void orReport('linkOpen', () => openExternalUrl(url));
  else globalThis.location.href = url;
}
