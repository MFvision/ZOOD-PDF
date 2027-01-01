import { Info, TriangleAlert, X } from 'lucide-react';
import { Icon } from '../components/Icon';
import { IconButton } from '../components/IconButton';
import { useT } from '../i18n/useT';
import type { FontUsed } from './fontMatch';
import { useAppDispatch, useAppState } from '../state/AppContext';

// A face's name is Latin whatever the interface's language: isolated, so
// it cannot reorder the Arabic sentence around it.
const isolate = (name: string) => `\u2068${name}\u2069`;

/** What is said of the face the words were drawn in; null when it is the one they were meant for. */
function words(used: FontUsed | null, t: ReturnType<typeof useT>): string | null {
  if (used === null) return t('edit.fontSubstituted');
  const name = isolate(used.name);
  const wanted = used.wanted ? isolate(used.wanted) : null;
  switch (used.source) {
    case 'new':
      return null;
    case 'installed':
    case 'downloaded':
      return t(`edit.fontUsed.${used.source}`, { name });
    case 'chosen':
      return t('edit.fontUsed.chosen', { name });
    default:
      if (wanted === null) return t('edit.fontUsed.bundledUnknown', { name });
      if (used.source === 'instead') return t('edit.fontUsed.instead', { name, wanted });
      return used.wanted?.toLowerCase() === used.name.toLowerCase()
        ? t('edit.fontUsed.bundledSame', { name })
        : t('edit.fontUsed.bundled', { name, wanted });
  }
}

/**
 * Brief §15.5: when the paragraph's own font cannot draw the new text, the
 * replacement is drawn with another face — and the user is told which, and
 * why. Silently swapping a face looks like corruption the next time the file
 * is opened somewhere else, so the notice is inline and stays until it is
 * dismissed. The same goes for text made smaller to fit its box,
 * and for text that no size could make fit: it stands on what is under it.
 */
export function FontNotice() {
  const { edit } = useAppState();
  const dispatch = useAppDispatch();
  const t = useT();
  if (!edit.fontSubstituted && !edit.textShrunk && !edit.textOver) return null;

  const used = edit.fontUsed;
  // The paragraph's own family, found on the device or in the open library:
  // the text matches the page, and the notice only says where it came from.
  const matched = edit.fontSubstituted && (used?.source === 'installed' || used?.source === 'downloaded') && !edit.textShrunk && !edit.textOver;
  const said = edit.fontSubstituted ? words(used, t) : null;

  return (
    <div className={matched ? 'banner banner-matched' : 'banner banner-warning'} role="status">
      <Icon of={matched ? Info : TriangleAlert} />
      <span>
        {said !== null && (
          <>
            <strong>{t(used?.source === 'installed' || used?.source === 'downloaded' ? 'edit.fontMatchedTitle' : 'edit.fontSubstitutedTitle')}</strong> {said}{' '}
          </>
        )}
        {edit.fontSubstituted && used?.missing && <>{t('edit.lettersMissing')} </>}
        {edit.textOver ? t('edit.textOver') : edit.textShrunk && t('edit.fontShrunk')}
      </span>
      <IconButton
        label={t('error.dismiss')}
        icon={<Icon of={X} />}
        onClick={() => dispatch({ type: 'EDIT_NOTICE_DISMISSED' })}
      />
    </div>
  );
}
