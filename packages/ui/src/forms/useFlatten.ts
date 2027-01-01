import { useState } from 'react';
import { useAppDispatch, useServices } from '../state/AppContext';
import { useFormRuntime } from './FormRuntime';

/**
 * The form drawn into the pages for good: what was filled in looks the same
 * in every reader, and can no longer be changed. One step back undoes it.
 * One way for the button beside the form, the Edit menu and Ask ZOOD.
 */
export function useFlatten(): { can: boolean; busy: boolean; flatten: () => Promise<boolean> } {
  const dispatch = useAppDispatch();
  const services = useServices();
  const { model } = useFormRuntime();
  const [busy, setBusy] = useState(false);
  const flatten = async () => {
    setBusy(true);
    try {
      await services.transformFile('forms.flatten', {}, { font: true });
      dispatch({ type: 'TOAST', key: 'forms.flatten.done' });
      return true;
    } catch (error) {
      // The form becomes a new file, and a protected one would lose its protection: it is refused, and the reason is said.
      const guarded = /E_PROTECTED/.test(String((error as { message?: string } | null)?.message ?? error));
      dispatch({ type: 'DOCUMENT_FAILED', error: guarded ? 'forms.flatten.protected' : 'forms.failed' });
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { can: model !== null && model.xfa !== 'dynamic' && model.fields.some((field) => field.widgets.length > 0), busy, flatten };
}
