import { useEffect, useState } from 'react';
import { Icon } from '../components/Icon';
import { IconButton } from '../components/IconButton';
import { FILL_FORM_COMMAND, watchCommand } from '../embed/embedControl';
import { putToolAway } from '../embed/markKeys';
import { useT } from '../i18n/useT';
import type { TKey } from '../i18n/messages';
import { useServices } from '../state/AppContext';
import type { ToolAction, ToolDefinition } from './tools';
import { useToolInHand } from './useToolInHand';

/**
 * A tool's buttons (`tools.ts`), each running a command EmbedPDF's viewer
 * registers, with the tool in the hand shown as on. Every panel that offers
 * them shows them through here: Prepare form drew its own, and its five showed
 * nothing as on once the others did (row L29, 2026-12-31).
 */
export function ToolActions({
  tool,
  ready,
  labelOf = (action) => action.labelKey,
}: {
  tool: ToolDefinition | undefined;
  ready: boolean;
  /** For a button whose name changes with the document. */
  labelOf?: (action: ToolAction) => TKey;
}) {
  const t = useT();
  const { runEmbedCommand, embedRegistry } = useServices();
  const actions = tool?.actions ?? [];
  // "Fill form fields" is a switch: it shows whether the fields are open to
  // fill, so a click never turns them off unseen (First Five, 2026-10-31).
  const [designing, setDesigning] = useState(true);
  const watchesFill = actions.some((action) => action.command === FILL_FORM_COMMAND);
  useEffect(() => {
    if (!watchesFill || !embedRegistry) return;
    return watchCommand(embedRegistry, FILL_FORM_COMMAND, setDesigning);
  }, [watchesFill, embedRegistry]);
  // The tool in the hand is the one shown as on. Filling is what the pointer
  // does with nothing in the hand: "Fill form fields" was shown as on beside
  // whatever was, and pressed to get back to it, it switched the filling off
  // (row L8 of the bug list, 2026-12-31).
  const inHand = useToolInHand();
  const isOn = (action: ToolAction): boolean | undefined => {
    if (action.command === FILL_FORM_COMMAND) return ready && !designing && inHand === null;
    return action.hand && ready && inHand !== null && action.hand.includes(inHand);
  };
  const run = (action: ToolAction) => {
    if (action.command === FILL_FORM_COMMAND && embedRegistry && putToolAway(embedRegistry) && !designing) return;
    runEmbedCommand(action.command);
  };
  return (
    <div className="tool-actions">
      {actions.map((action) => (
        <IconButton
          key={action.command}
          label={t(labelOf(action))}
          icon={<Icon of={action.icon} />}
          showLabel
          pressed={isOn(action)}
          disabled={!ready}
          onClick={() => run(action)}
        />
      ))}
    </div>
  );
}
