import { mount } from "nsh";
import { Window } from "nsh/desktop";
import { SigoAccount, SigoComputers, SigoShell, SigoUpdater } from "sigo-native";

import { DesktopShell } from "./src/DesktopShell.tsx";

const snapshot = await SigoShell.snapshot();
const account = await SigoAccount.snapshot();
const computers = await SigoComputers.snapshot();
const updaterSnapshot = await SigoUpdater.snapshot();

mount(() => (
  <Window id="main" title={snapshot().windowTitle}>
    {() => (
      <DesktopShell
        snapshot={snapshot}
        account={account}
        computers={computers}
        updaterSnapshot={updaterSnapshot}
      />
    )}
  </Window>
));
