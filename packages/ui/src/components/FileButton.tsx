import { useId, useRef } from 'react';
import { FileUp } from 'lucide-react';
import { useT } from '../i18n/useT';
import { Icon } from './Icon';

interface FileButtonProps {
  /** What the file is for, above the button. */
  label: string;
  accept: string;
  /** The name of the file chosen, said on the button. */
  chosen?: string;
  onFile: (file: File) => void;
}

/**
 * A file asked for in a form. The browser's own control says "Choose File"
 * and "No file chosen" in the browser's language, not the app's: English in
 * the middle of Arabic (2026-12-31). So the app's button is shown, and opens it.
 */
export function FileButton({ label, accept, chosen, onFile }: FileButtonProps) {
  const t = useT();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="field">
      <span id={id}>{label}</span>
      <input
        ref={input}
        type="file"
        accept={accept}
        className="sr-only"
        aria-label={label}
        tabIndex={-1}
        onChange={(event) => {
          const file = event.target.files?.[0];
          // The same file can be chosen again.
          event.target.value = '';
          if (file) onFile(file);
        }}
      />
      <button type="button" className="icon-btn icon-btn-labeled" aria-describedby={id} onClick={() => input.current?.click()}>
        <Icon of={FileUp} />
        <span dir={chosen ? 'auto' : undefined}>{chosen ?? t('file.choose')}</span>
      </button>
    </div>
  );
}
