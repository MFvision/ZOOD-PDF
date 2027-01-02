import { useEffect, useState } from 'react';
import { savedChats } from '../ai/chat/saved';
import { onlyLogged } from '../core/failures';
import { fileKey, keptOf } from '../history/versions';
import type { KeptOf } from '../history/versions';
import { useT } from '../i18n/useT';
import { useAppState, useServices } from '../state/AppContext';
import { useSettings } from '../state/settings';

/**
 * Under the Redact tool's own sentence, before anything is applied: what else
 * this device keeps of the file that can say the same words. What goes with
 * the save, and what stays and where to delete it. Nothing where there is
 * nothing.
 */
export function KeptBesides() {
  const t = useT();
  const { document } = useAppState();
  const { tabs, activeTab, fileAsSaved } = useServices();
  const { keepChats } = useSettings();
  const name = document?.name;
  const path = tabs.find((tab) => tab.key === activeTab)?.path;
  const edited = tabs.find((tab) => tab.key === activeTab)?.edited;
  const [found, setFound] = useState<{ of: string; kept: KeptOf; chat: boolean } | null>(null);

  // Again after each save: one may have kept a version, or taken them all away.
  useEffect(() => {
    if (!name || activeTab === null) return undefined;
    let alive = true;
    const key = fileKey(name, path);
    void Promise.all([fileAsSaved(activeTab).then((saved) => keptOf({ tab: activeTab, name, path, saved })), savedChats.get(key)])
      .then(([kept, turns]) => alive && setFound({ of: key, kept, chat: Array.isArray(turns) && turns.length > 0 }))
      .catch(onlyLogged('looking for what is kept of this file'));
    return () => {
      alive = false;
    };
  }, [name, path, activeTab, edited, fileAsSaved]);

  if (!name || !found || found.of !== fileKey(name, path)) return null;
  const { kept, chat } = found;
  return (
    <>
      {kept.copies.length > 0 && <p className="tool-panel-note">{t('redact.kept.copy')}</p>}
      {kept.otherVersions > 0 && <p className="tool-panel-note">{t('redact.kept.otherVersions', { n: kept.otherVersions })}</p>}
      {kept.otherCopies > 0 && <p className="tool-panel-note">{t('redact.kept.otherCopies')}</p>}
      {chat && <p className="tool-panel-note">{t(keepChats ? 'redact.kept.chat' : 'redact.kept.chatOff')}</p>}
    </>
  );
}
