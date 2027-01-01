import { LockOpen, X } from 'lucide-react';
import { Icon } from '../components/Icon';
import { IconButton } from '../components/IconButton';
import type { TKey } from '../i18n/messages';
import { useI18n } from '../i18n/useT';
import { useAppDispatch, useAppState } from '../state/AppContext';
import type { OpenCopy } from '../state/openCopy';

const ONE: Record<OpenCopy['made'], TKey> = {
  taken: 'batch.leftOut.password',
  combined: 'openCopy.combined',
  inserted: 'openCopy.inserted',
};
/** Pages go in from one file at a time: `inserted` names one. */
const SEVERAL: Record<Exclude<OpenCopy['made'], 'inserted'>, TKey> = {
  taken: 'openCopy.takenSeveral',
  combined: 'openCopy.combinedSeveral',
};

/** What was made from a file that asks for a password opens without it (`state/openCopy.ts`): said until it is closed. */
export function OpenCopyNotice() {
  const { openCopy } = useAppState();
  const dispatch = useAppDispatch();
  const { t, lang } = useI18n();
  const name = openCopy?.names[0];
  if (!openCopy || name === undefined) return null;
  // Each name in quotes and keeping its own direction: two Arabic names in an English sentence would change places.
  const listed = () => openCopy.names.map((one) => (lang === 'ar' ? `«\u2068${one}\u2069»` : `“\u2068${one}\u2069”`)).join(lang === 'ar' ? '، ' : ', ');
  return (
    <div className="banner banner-open-copy" role="status">
      <Icon of={LockOpen} />
      <span>
        {openCopy.names.length === 1 || openCopy.made === 'inserted'
          ? t(ONE[openCopy.made], { name, into: openCopy.into ?? '' })
          : t(SEVERAL[openCopy.made], { names: listed() })}
      </span>
      <IconButton label={t('error.dismiss')} icon={<Icon of={X} />} onClick={() => dispatch({ type: 'OPEN_COPY_READ' })} />
    </div>
  );
}
