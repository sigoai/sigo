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
  TabBarSliceVm,
  WebSurfaceSnapshot,
  WindowChromeSliceVm,
} from "sigo-native";

import { DesktopShell } from "../../DesktopShell.tsx";
import { makeFixtureFilePeekSlice } from "../../files/files-fixture-data.ts";
import {
  makeFixtureComputerSnapshot,
  makeFixtureLayoutSnapshot,
  makeFixtureScratchSnapshot,
  makeFixtureShellSnapshot,
  makeFixtureSidebarInbox,
  makeFixtureWindowChrome,
  makeFixtureWebSurface,
} from "../../shell/fixture-snapshots.ts";
import { makeFixtureBotsSlice } from "../../sidebar-bots/fixture-data.ts";
import { TabBar } from "../tabs/TabBar.tsx";
import {
  CreateMenuPreview,
  FixtureStage,
  makeFixtureSpaces,
  makeFixtureTabs,
} from "./ScratchSheet.fixture.parts.tsx";

export const FIXTURE_BOARD = "ScratchTerminal";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 1440, height: 900 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { scratch: "hidden" },
  { scratch: "open" },
  { scratch: "running-dot" },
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
const isRunningDot = boot.scratch === "running-dot";
const isOffline = boot.scratch === "offline";

const shellSnap = signal<ShellSnapshot>(makeFixtureShellSnapshot(true));
const windowChrome = signal<WindowChromeSliceVm>(makeFixtureWindowChrome());
const sidebarSpaces = signal<SidebarSpacesSliceVm>(makeFixtureSpaces(isOffline));
const sidebarBots = signal<SidebarBotsSliceVm>(
  makeFixtureBotsSlice(isOffline ? "localOffline" : "populated", "solo", true, false, false),
);
const sidebarInbox = signal<SidebarInboxSliceVm>(makeFixtureSidebarInbox());
const tabBar = signal<TabBarSliceVm>(makeFixtureTabs());
const layoutSnap = signal<LayoutShellSnapshot>(
  makeFixtureLayoutSnapshot(boot.theme, false, false, true),
);
const computerSnap = signal<ComputerSnapshot>(
  isOffline
    ? {
        ...makeFixtureComputerSnapshot("connected"),
        servicePhase: "offline",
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
    pasteMenuEnabled: isOpen,
    searchCommandEnabled: isOpen,
    error: isCoreLost
      ? "The computer disconnected. Reconnect to continue using this Scratch terminal."
      : "",
    recoveryAction: isCoreLost ? "reconnect" : "",
    foregroundBusy: isRunningDot,
    canOpen: !isOffline && !isCoreLost,
    disabledReason: isOffline ? "offline" : isCoreLost ? "core_lost" : "",
    hasLiveSession: isOpen && !isCoreLost,
  }),
);

mount(() => (
  <Window
    id={FIXTURE_WINDOW_ID}
    title="Sigo"
    titleBar={{ style: "hidden", height: 44, controlsOffset: { x: 18, y: 15 } }}
    defaultSize={FIXTURE_SIZE}
  >
    {() => (
      <View class="relative flex-1 flex-col">
        <DesktopShell
          snapshot={shellSnap}
          windowChrome={windowChrome}
          sidebarSpaces={sidebarSpaces}
          sidebarBots={sidebarBots}
          sidebarInbox={sidebarInbox}
          tabBar={tabBar}
          layout={layoutSnap}
          computerSnapshot={computerSnap}
          scratch={scratchSnap}
          filePeek={filePeek}
          webSurface={webSurface}
          windowWidth={() => FIXTURE_SIZE.width}
          fullScreen={() => false}
          slots={{
            titleBar: {
              tabs: () => (
                <View class="relative flex-1 h-full flex-row items-center">
                  <TabBar
                    tabBar={tabBar}
                    scratch={scratchSnap}
                    stripWidthOverride={() => 720}
                    skipNativePopup
                    actions={{
                      onSelectTab: () => {},
                      onCloseTab: () => {},
                      onMoveTab: () => {},
                      onRenameTab: () => {},
                      onCreateTerminal: () => {},
                      onToggleScratch: () => {},
                      onCreateAgent: () => {},
                      onCreateSpace: () => {},
                      onNewWorktree: () => {},
                      onOpenWorktree: () => {},
                    }}
                  />
                </View>
              ),
            },
            mainStage: { workbench: () => <FixtureStage /> },
          }}
        />
        {() => (isRunningDot ? <CreateMenuPreview /> : null)}
      </View>
    )}
  </Window>
));
