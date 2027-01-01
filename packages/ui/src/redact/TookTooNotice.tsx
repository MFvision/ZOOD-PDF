import { CircleAlert, X } from 'lucide-react';
import { Icon } from '../components/Icon';
import { IconButton } from '../components/IconButton';
import { useT } from '../i18n/useT';
import { useAppDispatch, useAppState, useServices } from '../state/AppContext';
import { tookTooSentences } from './tookToo';

/** What a redaction took off besides the words (`tookToo.ts`). */
export function TookTooNotice() {
  const { tookToo } = useAppState();
  const { activeTab } = useServices();
  const dispatch = useAppDispatch();
  const t = useT();
  if (!tookToo || tookToo.tab !== activeTab) return null;
  return (
    <div className="banner" role="status">
      <Icon of={CircleAlert} />
      <span>
        {tookTooSentences(tookToo)
          .map(({ key, n }) => t(key, { n }))
          .join(' ')}
      </span>
      <IconButton label={t('error.dismiss')} icon={<Icon of={X} />} onClick={() => dispatch({ type: 'TOOK_TOO', took: null })} />
    </div>
  );
}
