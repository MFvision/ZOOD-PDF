import { joinTwoPartLetters } from '../i18n/arabicLetters';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  BookOpen,
  Cloud,
  History,
  House,
  Info,
  Keyboard,
  LifeBuoy,
  Palette,
  Search,
  Settings2,
  Sparkles,
  Type,
  Wallet,
  Zap,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Dialog } from '../components/Dialog';
import { SETTINGS_BOOK } from '../ask/settingsBook';
import type { SettingEntry } from '../ask/settingsBook';
import { isTauriHost } from '../core/host-tauri';
import { Icon } from '../components/Icon';
import { useI18n } from '../i18n/useT';
import { translate } from '../i18n/messages';
import type { Lang, TKey } from '../i18n/messages';
import { useAppDispatch, useAppState } from '../state/AppContext';
import { AboutPage, AiPage, AppearancePage, CloudPage, FontsPage, GeneralPage, HistoryPage, HomePage, QuickPage, ShortcutsPage, SupportPage, ViewingPage, WalletPage } from './pages';
import './settings.css';

/**
 * Settings: a list of sections at the leading edge, the chosen section's page
 * beside it, and a search field over the list that finds a setting by any
 * word of its name in the language on screen. Opens from the menu (⌘, / Ctrl+,),
 * the home screen's gear and the tour; `openSettingsAt` opens it at a section.
 */

export type SectionId = 'general' | 'appearance' | 'viewing' | 'home' | 'quick' | 'ai' | 'wallet' | 'history' | 'fonts' | 'cloud' | 'shortcuts' | 'support' | 'about';

interface Section {
  id: SectionId;
  icon: LucideIcon;
  title: TKey;
  /** The names of its settings, for the search. */
  words: readonly TKey[];
  page: () => ReactNode;
  /** Only the desktop app has it (the right-click menu and the ring): the web leaves it out. */
  desktopOnly?: boolean;
}

const SECTIONS: readonly Section[] = [
  { id: 'general', icon: Settings2, title: 'prefs.general', words: ['lang.label', 'prefs.startWith', 'prefs.defaultApp'], page: () => <GeneralPage /> },
  {
    id: 'appearance',
    icon: Palette,
    title: 'prefs.appearance',
    words: ['theme.label', 'look.label', 'prefs.icons', 'prefs.iconSize', 'prefs.menu', 'prefs.menuCommands', 'prefs.accent', 'prefs.reduceTransparency', 'prefs.reduceMotion', 'look.concept', 'look.glass', 'look.zood', 'look.workbench', 'look.mono'],
    page: () => <AppearancePage />,
  },
  {
    id: 'viewing',
    icon: BookOpen,
    title: 'prefs.viewing',
    words: ['prefs.pageLayout', 'prefs.openZoom', 'prefs.openIn', 'prefs.tabBar', 'prefs.tabPosition', 'prefs.pagePanel', 'prefs.toolsPanel', 'prefs.direction', 'prefs.night'],
    page: () => <ViewingPage />,
  },
  { id: 'home', icon: House, title: 'prefs.home', words: ['prefs.greeting', 'prefs.userName', 'prefs.homeSections', 'prefs.sidebarTools', 'prefs.recentLimit', 'prefs.clearRecent'], page: () => <HomePage /> },
  {
    id: 'quick',
    icon: Zap,
    title: 'prefs.quick',
    words: ['quick.settings.menu', 'quick.settings.ring', 'prefs.ringTools', 'prefs.menuTools', 'prefs.ringShortcut', 'prefs.ringSize', 'prefs.output', 'prefs.outputPattern', 'quick.settings.background'],
    page: () => <QuickPage />,
    desktopOnly: true,
  },
  {
    id: 'ai',
    icon: Sparkles,
    title: 'prefs.ai',
    words: ['settings.provider', 'settings.deviceModel', 'prefs.aiScope', 'prefs.keepChats', 'prefs.answerLanguage', 'prefs.aiPrompts', 'settings.speech'],
    page: () => <AiPage />,
  },
  {
    id: 'wallet',
    icon: Wallet,
    title: 'prefs.wallet',
    words: ['profile.title', 'wallet.addresses', 'wallet.banks', 'wallet.identity', 'memory.title'],
    page: () => <WalletPage />,
  },
  {
    id: 'history',
    icon: History,
    title: 'prefs.history',
    words: ['prefs.keepRecent', 'prefs.undoSteps', 'prefs.versions', 'prefs.autosave', 'prefs.clearAll'],
    page: () => <HistoryPage />,
  },
  { id: 'fonts', icon: Type, title: 'prefs.fonts', words: ['fontLibrary.title'], page: () => <FontsPage /> },
  { id: 'cloud', icon: Cloud, title: 'prefs.cloud', words: ['prefs.cloudDrives', 'cloud.name.onedrive', 'cloud.name.gdrive', 'cloud.signOut'], page: () => <CloudPage /> },
  { id: 'shortcuts', icon: Keyboard, title: 'prefs.shortcuts', words: ['shortcuts.title'], page: () => <ShortcutsPage /> },
  { id: 'support', icon: LifeBuoy, title: 'prefs.support', words: ['help.support', 'help.report', 'help.ideas', 'support.tab.learn'], page: () => <SupportPage /> },
  { id: 'about', icon: Info, title: 'prefs.about', words: ['help.about', 'help.tour'], page: () => <AboutPage /> },
];

let startAt: SectionId | null = null;

/** The section asked for, once. */
function takeStartAt(): SectionId | null {
  const asked = startAt;
  startAt = null;
  return asked;
}

/** Opens Settings at a section (the quick tools' "Settings…", the AI panel's details). */
export function openSettingsAt(section: SectionId, open: () => void): void {
  startAt = section;
  open();
}

/** Every language a setting's name is searched in. */
const EVERY_LANGUAGE: readonly Lang[] = ['ar', 'en'];

/** Lower case, without Arabic diacritics and tatweel, alef forms as one: what the search compares. */
export function searchable(text: string): string {
  return joinTwoPartLetters(text)
    .toLowerCase()
    .replace(/[ً-ْـ]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه');
}

export function SettingsWindow() {
  const { dialog } = useAppState();
  const dispatch = useAppDispatch();
  const { t } = useI18n();
  const open = dialog === 'settings';
  const [chosen, setCurrent] = useState<SectionId>('general');
  const [query, setQuery] = useState('');
  const pageRef = useRef<HTMLDivElement>(null);

  // Opening starts afresh: no search, and the section asked for, if any.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setQuery('');
      const asked = takeStartAt();
      if (asked) setCurrent(asked);
    }
  }

  // Decided once: the host does not change under a running window.
  const [desktop] = useState(isTauriHost);
  const [sections] = useState(() => (desktop ? SECTIONS : SECTIONS.filter((one) => !one.desktopOnly)));
  const matches = useMemo(() => {
    const words = searchable(query.trim());
    if (!words) return sections;
    // In either language, whichever the interface is in: a person who works
    // in English and thinks of «القراءة الليلية» found "No setting matches"
    // (sweep of 2026-12-21, D9).
    const named = (key: TKey) => EVERY_LANGUAGE.some((lang) => searchable(translate(lang, key)).includes(words));
    const byName = sections.filter((section) => [section.title, ...section.words].some(named));
    if (byName.length > 0) return byName;
    // Then by what a setting offers and what else people call it, from Ask
    // ZOOD's book, which a test keeps complete: "new windows", a choice of
    // "Open documents in", found nothing (break-test of 2026-12-31).
    const has = (label: string) => named(label as TKey) || searchable(label).includes(words);
    const offers = (entry: SettingEntry) =>
      has(entry.label) || entry.names.some(has) || (entry.choices ?? []).some((choice) => has(choice.label) || (choice.words ?? []).some(has));
    const found = new Set(SETTINGS_BOOK.filter((entry) => (desktop || !entry.desktop) && offers(entry)).map((entry) => entry.section));
    return sections.filter((section) => found.has(section.id));
  }, [query, sections, desktop]);

  // A search that leaves the page on screen out shows the first it finds.
  const current = matches.length > 0 && !matches.some((section) => section.id === chosen) ? matches[0]!.id : chosen;

  useEffect(() => {
    pageRef.current?.scrollTo({ top: 0 });
  }, [current]);

  const section = SECTIONS.find((one) => one.id === current)!;

  return (
    <Dialog open={open} title={t('settings.title')} className="prefs-dialog" onClose={() => dispatch({ type: 'DIALOG', dialog: null })}>
      <div className="prefs">
        <nav className="prefs-nav" aria-label={t('prefs.sections')}>
          <div className="prefs-search">
            <Icon of={Search} size={14} />
            <input
              type="search"
              className="prefs-search-input"
              placeholder={t('prefs.search')}
              aria-label={t('prefs.search')}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <ul className="prefs-nav-list">
            {matches.map((one) => (
              <li key={one.id}>
                <button
                  type="button"
                  className={one.id === current ? 'prefs-nav-item is-current' : 'prefs-nav-item'}
                  aria-current={one.id === current ? 'page' : undefined}
                  onClick={() => setCurrent(one.id)}
                >
                  <span className={`prefs-nav-icon prefs-nav-icon-${one.id}`}>
                    <Icon of={one.icon} size={14} />
                  </span>
                  <span>{t(one.title)}</span>
                </button>
              </li>
            ))}
          </ul>
          {matches.length === 0 && <p className="prefs-nav-empty">{t('prefs.noMatch')}</p>}
        </nav>
        <div className="prefs-page" ref={pageRef} role="region" aria-label={t(section.title)}>
          <h2 className="prefs-page-title">{t(section.title)}</h2>
          {open && section.page()}
        </div>
      </div>
    </Dialog>
  );
}
