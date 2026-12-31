import { useEffect, useRef, useState } from 'react';
import './remote.css';
import { Presentation, Smartphone } from 'lucide-react';
import { Icon } from '../components/Icon';
import { IconButton } from '../components/IconButton';
import { Dialog } from '../components/Dialog';
import { Popover } from '../components/Popover';
import { useI18n } from '../i18n/useT';
import { useAppState } from '../state/AppContext';
import { remoteAvailable } from './host';
import { PairAsk } from './PairAsk';
import { PresentMode } from './PresentMode';
import { RemotePanel } from './RemotePanel';
import { openRemoteSheet, updateRemote, useRemoteView } from './store';
import { startPresenting, useRemoteController } from './useRemoteController';

/**
 * The phone remote and Present mode, mounted once in the shell: what a
 * phone's message does, and Present mode over everything while it is on.
 */
export function RemoteLayer() {
  const { t } = useI18n();
  const view = useRemoteView();
  const { reading, unreadable, page, pageCount, turnTo, present } = useRemoteController();
  // Files let go on "To phone" with no phone there: the panel opens with its code.
  const waiting = view.status?.waiting ?? 0;
  const waitedBefore = useRef(0);
  useEffect(() => {
    if (waiting > waitedBefore.current && !view.panelOpen) openRemoteSheet();
    waitedBefore.current = waiting;
  }, [waiting, view.panelOpen]);
  // "Allow this phone?" stays in its own place whether presenting or not: with
  // Present mode alone here, a phone that asked during a talk waited on a
  // question nobody saw, and one on screen was gone once Present began.
  // The panel as a window, for the home screen and the menu (the toolbar's button opens it beside itself).
  return (
    <>
      {view.presenting && <PresentMode reading={reading} unreadable={unreadable} page={page} pageCount={pageCount} onTurn={turnTo} onClose={() => present(false)} />}
      {remoteAvailable() && <PairAsk />}
      {remoteAvailable() && !view.presenting && <Dialog open={view.sheetOpen} title={t('remote.title')} className="remote-dialog" onClose={() => updateRemote({ sheetOpen: false })}>
        {view.sheetOpen && <RemotePanel />}
      </Dialog>}
    </>
  );
}

/** The home screen's way in to the phone remote: the desktop only. */
export function RemoteHomeButton() {
  const { t } = useI18n();
  const view = useRemoteView();
  if (!remoteAvailable()) return null;
  const connected = (view.status?.phones.length ?? 0) > 0;
  return (
    <button
      type="button"
      className={`icon-btn icon-btn-labeled home-remote${connected ? ' remote-button-connected' : ''}`}
      onClick={openRemoteSheet}
    >
      <Icon of={Smartphone} size={18} />
      <span>{connected ? t('remote.connectedButton') : t('remote.button')}</span>
    </button>
  );
}

/**
 * The toolbar's two buttons: Present, and the phone remote's panel (the
 * desktop only: a browser cannot be reached from a phone).
 */
export function RemoteButtons() {
  const { t } = useI18n();
  const state = useAppState();
  const view = useRemoteView();
  const [anchor, setAnchor] = useState<HTMLSpanElement | null>(null);
  const connected = (view.status?.phones.length ?? 0) > 0;

  return (
    <div className="toolbar-group toolbar-optional">
      {state.document !== null && (
        <IconButton label={t('present.start')} icon={<Icon of={Presentation} />} onClick={() => startPresenting(state.currentPage)} />
      )}
      {remoteAvailable() && (
        <>
          <span ref={setAnchor} className="remote-anchor">
          <IconButton
            className={connected ? 'remote-button-connected' : undefined}
            label={connected ? t('remote.connectedButton') : t('remote.button')}
            icon={<Icon of={Smartphone} />}
            pressed={view.panelOpen}
            onClick={() => updateRemote((v) => ({ panelOpen: !v.panelOpen }))}
          />
          </span>
          <Popover anchor={anchor} open={view.panelOpen} onClose={() => updateRemote({ panelOpen: false })} label={t('remote.title')} className="remote-popover">
            <RemotePanel />
          </Popover>
        </>
      )}
    </div>
  );
}
