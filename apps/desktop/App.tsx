import { mount } from "nsh";
import { Window } from "nsh/desktop";
import { SigoAccount, SigoLayout, SigoShell, SigoUpdater } from "sigo-native";

import { DesktopShell } from "./src/DesktopShell.tsx";

const snapshot = await SigoShell.snapshot();
const layout = await SigoLayout.snapshot();
const account = await SigoAccount.snapshot();
const updaterSnapshot = await SigoUpdater.snapshot();

mount(() => (
  <Window id="main" title={snapshot().windowTitle}>
    {() => (
      <DesktopShell
        snapshot={snapshot}
        layout={layout}
        account={account}
        updaterSnapshot={updaterSnapshot}
      />
    )}
  </Window>
));
