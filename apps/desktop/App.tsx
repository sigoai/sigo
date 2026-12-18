import { mount } from "nsh";
import { Window } from "nsh/desktop";
import { SigoShell, SigoUpdater } from "sigo-native";

import { DesktopShell } from "./src/DesktopShell.tsx";

const snapshot = await SigoShell.snapshot();
const updaterSnapshot = await SigoUpdater.snapshot();

mount(() => (
  <Window id="main" title={snapshot().windowTitle}>
    {() => <DesktopShell snapshot={snapshot} updaterSnapshot={updaterSnapshot} />}
  </Window>
));
