import { Icon } from '../components/Icon';
import { IconButton } from '../components/IconButton';
import { useSyncExternalStore } from 'react';
import { CircleAlert, X } from 'lucide-react';
import { clearFailure, currentFailures, onFailures } from '../core/failures';
import { useI18n } from '../i18n/useT';

/**
 * What could not be done, said in words (`core/failures.ts`): one banner
 * each, like a file that would not open, staying until the person closes
 * it or the same thing then works. Never a three-second toast: a failure
 * nobody read is a silent one.
 */
export function FailureNotices() {
  const failures = useSyncExternalStore(onFailures, currentFailures, currentFailures);
  const { t } = useI18n();
  return (
    <>
      {failures.map((failure) => (
        <div key={failure.kind} className="banner banner-error" role="alert" data-failure={failure.kind}>
          <Icon of={CircleAlert} />
          <span>{t(failure.key)}</span>
          {failure.retry && (
            <button
              type="button"
              className="prefs-button"
              onClick={() => {
                const retry = failure.retry;
                clearFailure(failure.kind);
                retry?.();
              }}
            >
              {t('failure.tryAgain')}
            </button>
          )}
          <IconButton label={t('error.dismiss')} icon={<Icon of={X} />} onClick={() => clearFailure(failure.kind)} />
        </div>
      ))}
    </>
  );
}
