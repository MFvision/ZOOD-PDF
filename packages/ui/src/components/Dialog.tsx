import { useEffect, useId, useRef } from 'react';
import type { KeyboardEvent, MouseEvent, ReactNode, SyntheticEvent } from 'react';
import { X } from 'lucide-react';
import { useT } from '../i18n/useT';
import { Icon } from './Icon';
import { IconButton } from './IconButton';

interface DialogProps {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** A dialog of its own kind (the Settings window), styled by this class. */
  className?: string;
  /**
   * Whether a click on the dimmed page around it closes it (the default). A
   * long sheet the person works through (the tour, Help & Support) says no,
   * so a stray click does not lose their place.
   */
  closeOnBackdrop?: boolean;
}

/** Native <dialog>: focus trapping, Escape handling and the backdrop come for free. */
export function Dialog({ open, title, onClose, children, className, closeOnBackdrop = true }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const openRef = useRef(open);
  /** Closes this component asked for itself, whose `close` events have not arrived yet. */
  const ownCloses = useRef(0);
  const titleId = useId();
  const t = useT();

  useEffect(() => {
    openRef.current = open;
    const element = ref.current;
    if (!element) return;
    if (open && !element.open) {
      element.showModal();
      // showModal focuses the first control, the close box: a dialog that
      // opens on a field wants the caret there instead, and any other sheet
      // takes the focus itself, so Tab starts from its top and nothing wears
      // a focus ring it was not given. Only the body's first control counts:
      // a field further down (Settings' font search under its segmented
      // controls) would make Tab start halfway down the sheet.
      const first =
        element.querySelector<HTMLElement>('[autofocus]') ??
        element.querySelector<HTMLElement>(
          '.dialog-body :is(input:not([type="hidden"]), textarea, select, button, a[href], [tabindex]:not([tabindex="-1"]))',
        );
      const field = first?.matches('[autofocus], input, textarea, select') ? first : null;
      (field ?? element).focus();
    }
    else if (!open && element.open) {
      ownCloses.current += 1;
      element.close();
    }
  }, [open]);

  // The native `close` event also fires, a task later, when this component
  // closes the dialog because `open` went false. Passing that on as the
  // person's close made the password prompt cancel the retry that had just
  // reopened it. Only a close nobody asked for through `open` is reported.
  //
  // React hands a dialog's `close` up to the dialogs around it, which the
  // browser does not: a question asked from inside Settings ("Clear the
  // history?") closed Settings with it, whatever was answered. Only this
  // dialog's own close counts.
  const onNativeClose = (event: SyntheticEvent<HTMLDialogElement>) => {
    if (event.target !== ref.current) return;
    // The close this component made itself, arriving after the dialog was
    // opened again (Settings closed and opened at once, 2026-12-21): `open`
    // is true by now, and taking it for the person's close shut the dialog
    // that had just been opened.
    if (ownCloses.current > 0) {
      ownCloses.current -= 1;
      return;
    }
    if (openRef.current) onClose();
  };

  const onBackdropClick = (event: MouseEvent<HTMLDialogElement>) => {
    if (closeOnBackdrop && event.target === ref.current) onClose();
  };

  // Explicit Escape handling: some embedders do not turn the key into a native close request.
  // One Escape closes one dialog: pressed in a dialog inside this one, it is that one's.
  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.target instanceof Element && event.target.closest('dialog') !== ref.current) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    }
  };

  return (
    <dialog ref={ref} className={className ? `dialog ${className}` : 'dialog'} tabIndex={-1} aria-labelledby={titleId} onClose={onNativeClose} onClick={onBackdropClick} onKeyDown={onKeyDown}>
      <div className="dialog-header">
        <h2 id={titleId}>{title}</h2>
        <IconButton label={t('dialog.close')} icon={<Icon of={X} />} onClick={onClose} />
      </div>
      <div className="dialog-body">{children}</div>
    </dialog>
  );
}
