import { mount } from "nsh";
import { Window } from "nsh/desktop";
import {
  SigoAccount,
  SigoComputer,
  SigoComputers,
  SigoInbox,
  SigoLayout,
  SigoScratch,
  SigoShell,
  SigoShortcuts,
  SigoUpdater,
  SigoWebSurface,
} from "sigo-native";

import { DesktopShell } from "./src/DesktopShell.tsx";

const snapshot = await SigoShell.snapshot();
const layout = await SigoLayout.snapshot();
const account = await SigoAccount.snapshot();
const computers = await SigoComputers.snapshot();
const updaterSnapshot = await SigoUpdater.snapshot();
const computerSnapshot = await SigoComputer.snapshot();
const shortcuts = await SigoShortcuts.snapshot();
const scratch = await SigoScratch.snapshot();
const inbox = await SigoInbox.snapshot();
const webSurface = await SigoWebSurface.snapshot();

mount(() => (
  <Window id="main" title={snapshot().windowTitle}>
    {() => (
      <DesktopShell
        snapshot={snapshot}
        layout={layout}
        account={account}
        computers={computers}
        updaterSnapshot={updaterSnapshot}
        computerSnapshot={computerSnapshot}
        shortcuts={shortcuts}
        scratch={scratch}
        inbox={inbox}
        webSurface={webSurface}
      />
    )}
  </Window>
));
