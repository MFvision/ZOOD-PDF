import { FileSignature, MessageCircleQuestion, PenLine, TextQuote, X } from 'lucide-react';
import { postAiRequest } from '../ai/request';
import { requestWalletFill } from '../ai/profile/fillRequest';
import { Icon } from '../components/Icon';
import { IconButton } from '../components/IconButton';
import { capability } from '../embed/embedControl';
import type { SignatureCapability } from '../embed/savedSignatures';
import { useFormRuntime } from '../forms/FormRuntime';
import { useT } from '../i18n/useT';
import { useAppDispatch, useServices } from '../state/AppContext';
import './arrivals.css';

/**
 * What people do first with a file that was just sent to them, over the file:
 * sign it, fill it from My details, summarize it, ask about it. Each opens
 * the tool that does it, already started. The cross puts the bar away.
 */
export function QuickOptionsBar({ onClose }: { onClose: () => void }) {
  const t = useT();
  const dispatch = useAppDispatch();
  const { embedRegistry, runEmbedCommand } = useServices();
  const { model } = useFormRuntime();
  // Only where there is a field to type in: on a flat page it would find nothing.
  const fillable = model?.fields.some((field) => field.type === 'text' && !field.readOnly) ?? false;

  const sign = () => {
    if (!embedRegistry) return;
    dispatch({ type: 'SET_ACTIVE_TOOL', tool: 'fillSign' });
    // A signature kept from before is chosen from the list; the first one is made.
    const kept = capability<SignatureCapability>(embedRegistry, 'signature')?.getEntries().length ?? 0;
    // Once the tool has put the view in its own mode.
    setTimeout(() => runEmbedCommand(kept > 0 ? 'insert:add-signature' : 'signature:create'), 0);
  };
  const autofill = () => {
    dispatch({ type: 'SET_ACTIVE_TOOL', tool: 'fillSign' });
    requestWalletFill();
  };
  const summarize = () => {
    postAiRequest({ kind: 'overview', text: t('ai.card.prompt.summarize') });
    dispatch({ type: 'SET_ACTIVE_TOOL', tool: 'ai' });
  };
  const ask = () => dispatch({ type: 'SET_ACTIVE_TOOL', tool: 'ai' });

  return (
    <div className="banner arrival-options" role="group" aria-label={t('quickOptions.title')}>
      <div className="arrival-options-row">
        <IconButton label={t('quickOptions.sign')} icon={<Icon of={FileSignature} />} showLabel onClick={sign} />
        {fillable && <IconButton label={t('quickOptions.autofill')} icon={<Icon of={PenLine} />} showLabel onClick={autofill} />}
        <IconButton label={t('quickOptions.summarize')} icon={<Icon of={TextQuote} />} showLabel onClick={summarize} />
        <IconButton label={t('quickOptions.ask')} icon={<Icon of={MessageCircleQuestion} />} showLabel onClick={ask} />
      </div>
      <IconButton label={t('quickOptions.close')} icon={<Icon of={X} />} onClick={onClose} />
    </div>
  );
}
