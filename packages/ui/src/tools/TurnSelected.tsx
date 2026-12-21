import { RotateCcw, RotateCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Icon } from '../components/Icon';
import { IconButton } from '../components/IconButton';
import { Stepper } from '../components/Stepper';
import { stepAngle, turnSelectedTo, watchTurnable } from '../embed/turnSelected';
import type { Turnable } from '../embed/turnSelected';
import { useT } from '../i18n/useT';
import { useServices } from '../state/AppContext';

/**
 * The angle of the signature, stamp or drawing selected on the page: two
 * buttons and a number, beside EmbedPDF's own round handle. The handle needs
 * a steady drag; these work from the keyboard and say the angle exactly.
 * Shown only while one thing that can be turned is selected.
 */
export function TurnSelected() {
  const t = useT();
  const { embedRegistry } = useServices();
  const [turnable, setTurnable] = useState<Turnable | null>(null);
  useEffect(() => {
    if (!embedRegistry) return;
    return watchTurnable(embedRegistry, setTurnable);
  }, [embedRegistry]);
  if (!embedRegistry || !turnable) return null;
  const turn = (angle: number) => turnSelectedTo(embedRegistry, angle);
  return (
    <fieldset className="turn-selected">
      <legend>{t('turn.title')}</legend>
      {/* Left to right in both languages: the buttons mean a direction on the page. */}
      <div className="turn-selected-row" dir="ltr">
        <IconButton label={t('turn.left')} icon={<Icon of={RotateCcw} />} onClick={() => turn(stepAngle(turnable.angle, -1))} />
        <Stepper aria-label={t('turn.angle')} value={turnable.angle} min={0} max={359} step={1} onChange={turn} />
        <span aria-hidden="true">°</span>
        <IconButton label={t('turn.right')} icon={<Icon of={RotateCw} />} onClick={() => turn(stepAngle(turnable.angle, 1))} />
      </div>
      <p className="tool-panel-note">{t('turn.note')}</p>
    </fieldset>
  );
}
