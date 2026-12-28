import { mount, setColorScheme, signal, Storage, View } from "nsh";
import { Window } from "nsh/desktop";
import type {
  ComputerSnapshot,
  FilePeekSliceVm,
  LayoutShellSnapshot,
  ScratchSnapshot,
  ShellSnapshot,
  SidebarBotsSliceVm,
  SidebarInboxSliceVm,
  SidebarSpacesSliceVm,
  WebSurfaceSnapshot,
  WindowChromeSliceVm,
} from "sigo-native";

import { DesktopShell } from "../../DesktopShell.tsx";
import { makeFixtureFilePeekSlice } from "../../files/files-fixture-data.ts";
import {
  fixtureShellSignals,
  makeFixtureComputerSnapshot,
  makeFixtureLayoutSnapshot,
  makeFixtureScratchSnapshot,
  makeFixtureShellSnapshot,
  makeFixtureSidebarInbox,
  makeFixtureWindowChrome,
  makeFixtureWebSurface,
} from "../../shell/fixture-snapshots.ts";
import { makeFixtureBotsSlice } from "../../sidebar/bots-fixture-data.ts";
import { FixtureStage, makeFixtureSpaces } from "./ScratchSheet.fixture.parts.tsx";

export const FIXTURE_BOARD = "ScratchTerminal";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 1440, height: 900 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { scratch: "hidden" },
  { scratch: "open" },
  { scratch: "zoomed" },
  { scratch: "with-peek" },
  { scratch: "offline" },
  { scratch: "core-lost" },
] as const;

interface FixtureBoot {
  readonly theme: "dark" | "light";
  readonly scratch: string;
}

async function readBoot(): Promise<FixtureBoot> {
  try {
    const rawTheme = await Storage.getItem("sigo_fixture_theme");
    const rawState = await Storage.getItem("sigo_fixture_state");
    const theme: "dark" | "light" = rawTheme === "light" ? "light" : "dark";
    const parsed = rawState ? (JSON.parse(rawState) as Record<string, unknown>) : {};
    const scratch = typeof parsed["scratch"] === "string" ? parsed["scratch"] : "open";
    return { theme, scratch };
  } catch {
    return { theme: "dark", scratch: "open" };
  }
}

const boot = await readBoot();
setColorScheme(boot.theme);

const isOpen = ["open", "zoomed", "with-peek", "core-lost"].includes(boot.scratch);
const isZoomed = boot.scratch === "zoomed";
const isCoreLost = boot.scratch === "core-lost";
const isWithPeek = boot.scratch === "with-peek";
const isOffline = boot.scratch === "offline";

const shellSnap = signal<ShellSnapshot>(makeFixtureShellSnapshot(true));
const windowChrome = signal<WindowChromeSliceVm>(makeFixtureWindowChrome());
const sidebarSpaces = signal<SidebarSpacesSliceVm>(makeFixtureSpaces(isOffline));
const sidebarBots = signal<SidebarBotsSliceVm>(
  makeFixtureBotsSlice(isOffline ? "localOffline" : "populated", "solo", {
    explainersAvailable: true,
  }),
);
const sidebarInbox = signal<SidebarInboxSliceVm>(makeFixtureSidebarInbox());
const layoutSnap = signal<LayoutShellSnapshot>(makeFixtureLayoutSnapshot(boot.theme, false, true));
const computerSnap = signal<ComputerSnapshot>(
  isOffline
    ? {
        ...makeFixtureComputerSnapshot("connected"),
        service: { kind: "turnedOff" },
        trayStatus: "Offline",
      }
    : makeFixtureComputerSnapshot(isCoreLost ? "warning" : "connected"),
);
const webSurface = signal<WebSurfaceSnapshot>(makeFixtureWebSurface(boot.theme));
const filePeek = signal<FilePeekSliceVm>({
  ...makeFixtureFilePeekSlice("file"),
  open: isWithPeek,
  name: "orders.ts",
  path: "src/api/orders.ts",
  dir: "src/api",
  resolvedPath: "/Users/dev/sigo/src/api/orders.ts",
});
const scratchSnap = signal<ScratchSnapshot>(
  makeFixtureScratchSnapshot({
    open: isOpen,
    phase: isCoreLost ? "core_lost" : isOpen ? "ready" : "hidden",
    paneId: "p1",
    terminalId: "t1",
    root: "~/repos/sigo",
    name: "sigo",
    heading: "Scratch · sigo",
    zoomed: isZoomed,
    focusTarget: isOpen ? "scratch-input" : "main-pane",
    controls: { pasteMenuEnabled: isOpen, searchCommandEnabled: isOpen },
    error: isCoreLost
      ? "The computer disconnected. Reconnect to continue using this Scratch terminal."
      : "",
    recoveryAction: isCoreLost ? "reconnect" : "",
    availability: {
      canOpen: !isOffline && !isCoreLost,
      foregroundBusy: false,
      hasLiveSession: isOpen && !isCoreLost,
    },
    disabledReason: isOffline ? "offline" : isCoreLost ? "core_lost" : "",
  }),
);

mount(() => (
  <Window
    id={FIXTURE_WINDOW_ID}
    title="Sigo"
    titleBar={{ style: "hidden", height: 60, controlsOffset: { x: 18, y: 23 } }}
    defaultSize={FIXTURE_SIZE}
  >
    {() => (
      <View class="relative flex-1 flex-col">
        <DesktopShell
          snapshot={fixtureShellSignals(shellSnap)}
          windowChrome={windowChrome}
          sidebarSpaces={sidebarSpaces}
          sidebarBots={sidebarBots}
          sidebarInbox={sidebarInbox}
          layout={layoutSnap}
          computerSnapshot={computerSnap}
          scratch={scratchSnap}
          filePeek={filePeek}
          webSurface={webSurface}
          windowWidth={() => FIXTURE_SIZE.width}
          fullScreen={() => false}
          slots={{
            mainStage: { workbench: () => <FixtureStage /> },
          }}
        />
      </View>
    )}
  </Window>
));
