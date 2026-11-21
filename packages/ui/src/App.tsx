import './styles/tokens.css';
import './styles/looks.css';
import './styles/looks/concept.css';
import './styles/looks/zood.css';
import './styles/looks/mono.css';
import './styles/looks/workbench.css';
import './styles/looks/premium.css';
import './styles/appearance.css';
import './styles/fonts.css';
import './styles/base.css';
import './styles/components.css';
import './shell/shell.css';
import './shell/panes.css';
import './viewer/viewer.css';
import './edit/edit.css';
import './home/home.css';
import './cloud/cloud.css';
import './print/print.css';
import './styles/motion.css';
import './styles/liquidGlass.css';
import './styles/nativeGlass.css';
import { CloudProvider } from './cloud/CloudContext';
import { I18nProvider } from './i18n/I18nProvider';
import type { Lang } from './i18n/messages';
import { FormRuntimeProvider } from './forms/FormRuntime';
import { Shell } from './shell/Shell';
import { SignaturesProvider } from './signatures/SignaturesContext';
import { AppProvider } from './state/AppContext';

export interface AppProps {
  /** Forces the UI language; by default Arabic for ar-* browsers, else English. */
  initialLang?: Lang;
}

/** The whole Warraq product shell; hosts only mount this. */
export function App({ initialLang }: AppProps) {
  return (
    <I18nProvider initialLang={initialLang}>
      <AppProvider>
        <CloudProvider>
          <SignaturesProvider>
            <FormRuntimeProvider>
              <Shell />
            </FormRuntimeProvider>
          </SignaturesProvider>
        </CloudProvider>
      </AppProvider>
    </I18nProvider>
  );
}
