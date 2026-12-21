import { useEffect, useState } from 'react';
import { Icon } from '../components/Icon';
import { FILL_FORM_COMMAND, watchCommand } from '../embed/embedControl';
import { FormNotices } from '../forms/FormNotices';
import { useFormRuntime } from '../forms/FormRuntime';
import { WalletFill } from '../ai/profile/WalletFill';
import { IconButton } from '../components/IconButton';
import { useT } from '../i18n/useT';
import { useAppState, useServices } from '../state/AppContext';
import { warraqOwnsDocument } from '../state/appReducer';
import type { ToolDefinition } from './tools';
import { OpenFirst } from './OpenFirst';
import { TurnSelected } from './TurnSelected';

/**
 * The panel of a tool that EmbedPDF implements (ADR-0007): every button runs a
 * command its viewer registers, labelled in Warraq's own languages — which is
 * also how Arabic reaches controls whose toolbar is English-only in 2.15.
 */
export function EmbedToolPanel({ tool }: { tool: ToolDefinition }) {
  const t = useT();
  const state = useAppState();
  const { runEmbedCommand, documentPassword, embedRegistry } = useServices();
  // "Fill form fields" is a switch: it shows whether the fields are open to
  // fill, so a click never turns them off unseen (First Five, 2026-10-31).
  const [designing, setDesigning] = useState(true);
  const watchesFill = (tool.actions ?? []).some((action) => action.command === FILL_FORM_COMMAND);
  useEffect(() => {
    if (!watchesFill || !embedRegistry) return;
    return watchCommand(embedRegistry, FILL_FORM_COMMAND, setDesigning);
  }, [watchesFill, embedRegistry]);
  // A file that opened with a password: Protect's one button also takes it
  // off, which nothing said; it read "Set a password" (First Five, Rami).
  const locked = tool.id === 'protect' && documentPassword !== undefined && documentPassword !== '';
  const { model } = useFormRuntime();
  const ready =
    state.view === 'viewer' && state.document !== null && !warraqOwnsDocument(state) && state.switching === null;

  return (
    <div className="tool-panel">
      <h3>
        <Icon of={tool.icon} />
        {t(tool.labelKey)}
      </h3>
      {!ready && <OpenFirst />}
      {tool.id === 'fillSign' && <FormNotices />}
      {tool.id === 'fillSign' && ready && model && model.fields.length === 0 && (
        <p className="tool-panel-note" role="note">{t('tool.fillSign.noFields')}</p>
      )}
      <div className="tool-actions">
        {(tool.actions ?? []).map((action) => (
          <IconButton
            key={action.command}
            label={t(locked && action.command === 'document:protect' ? 'action.changePassword' : action.labelKey)}
            icon={<Icon of={action.icon} />}
            showLabel
            pressed={action.command === FILL_FORM_COMMAND ? ready && !designing : undefined}
            disabled={!ready}
            onClick={() => runEmbedCommand(action.command)}
          />
        ))}
      </div>
      {(tool.id === 'comment' || tool.id === 'fillSign') && ready && <TurnSelected />}
      {locked && ready && <p className="tool-panel-note">{t('tool.protect.removeNote')}</p>}
      {tool.id === 'fillSign' && <p className="tool-panel-note">{t('tool.fillSign.savedNote')}</p>}
      {(tool.id === 'comment' || tool.id === 'fillSign') && (
        <p className="tool-panel-note">{t('tool.arabicDrawNote')}</p>
      )}
      {tool.id === 'fillSign' && ready && <WalletFill />}
      {tool.id === 'redact' && <p className="tool-panel-note">{t('tool.redactNote')}</p>}
    </div>
  );
}
