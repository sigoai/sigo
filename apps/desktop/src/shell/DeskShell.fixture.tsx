import { mount, signal, Storage, Text, untracked, View } from "nsh";
import { Window } from "nsh/desktop";
import type {
  ComputerSnapshot,
  LayoutShellSnapshot,
  ShellSnapshot,
  SidebarInboxSliceVm,
  SidebarSpacesSliceVm,
  TabBarSliceVm,
  WebSurfaceSnapshot,
  WindowChromeSliceVm,
} from "sigo-native";

import { DesktopShell } from "../DesktopShell.tsx";
import { makeFixtureFilesRailSlice } from "../files/files-fixture-data.ts";
import { runComponentCommand } from "../shortcuts/index.ts";
import { makeFixtureBotsSlice } from "../sidebar/bots-fixture-data.ts";
import { Button } from "../ui/index.ts";
import { WebSurfaceView } from "../web-surface/index.ts";
import {
  fixtureShellSignals,
  makeFixtureComputerSnapshot,
  makeFixtureLayoutSnapshot,
  makeFixtureShellSnapshot,
  makeFixtureSidebarChrome,
  makeFixtureApproval,
  makeFixtureSidebarInbox,
  makeFixtureWaiting,
  makeFixtureSidebarSpaces,
  makeFixtureWebSurface,
  makeFixtureWindowChrome,
} from "./fixture-snapshots.ts";
import { makeFixtureTabBar } from "./fixture-tabs.ts";

/**
 * Interactive & screenshot fixture for `DeskShell` (`docs/design/DeskShell.dc.html`, SIGO-1104).
 */
export const FIXTURE_BOARD = "DeskShell";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 1440, height: 900 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { platform: "desktop", fullScreen: "false", sidebarCollapsed: "false" },
  { platform: "desktop", fullScreen: "false", sidebarCollapsed: "true" },
  { platform: "desktop", fullScreen: "true", sidebarCollapsed: "false" },
  { platform: "desktop", fullScreen: "true", sidebarCollapsed: "true" },
] as const;

interface FixtureBootState {
  readonly fullScreen: boolean;
  readonly sidebarCollapsed: boolean;
  readonly theme: "dark" | "light";
  readonly interactive: boolean;
  readonly width: number;
}

async function readBootState(): Promise<FixtureBootState> {
  try {
    const rawState = await Storage.getItem("sigo_fixture_state");
    const rawTheme = await Storage.getItem("sigo_fixture_theme");
    const theme = rawTheme === "light" ? "light" : "dark";
    if (!rawState) {
      return { fullScreen: false, sidebarCollapsed: false, theme, interactive: true, width: 1440 };
    }
    const parsed = JSON.parse(rawState) as Record<string, unknown>;
    return {
      fullScreen: parsed["fullScreen"] === "true" || parsed["fullScreen"] === true,
      sidebarCollapsed:
        parsed["sidebarCollapsed"] === "true" || parsed["sidebarCollapsed"] === true,
      theme,
      interactive: false,
      width: Number(parsed["width"] ?? 1440),
    };
  } catch {
    // Fall back to default interactive fixture state when storage is absent or malformed.
    return {
      fullScreen: false,
      sidebarCollapsed: false,
      theme: "dark",
      interactive: true,
      width: 1440,
    };
  }
}

const boot = await readBootState();

const windowChrome = signal<WindowChromeSliceVm>(makeFixtureWindowChrome(boot.theme));
const sidebarSpaces = signal<SidebarSpacesSliceVm>(makeFixtureSidebarSpaces());
const sidebarInbox = signal<SidebarInboxSliceVm>(makeFixtureSidebarInbox());
const waiting = signal(makeFixtureWaiting());
const sidebarBots = signal(makeFixtureBotsSlice("empty", "solo"));
const tabBar = signal<TabBarSliceVm>(makeFixtureTabBar());
const shellSnap = signal<ShellSnapshot>(makeFixtureShellSnapshot(true));
const layoutSnap = signal<LayoutShellSnapshot>(
  makeFixtureLayoutSnapshot(boot.theme, boot.fullScreen, true),
);
const { sidebarChrome, chromeActions, filesRail } = makeFixtureSidebarChrome(
  { sidebarCollapsed: boot.sidebarCollapsed },
  makeFixtureFilesRailSlice("ready"),
);
const computerSnap = signal<ComputerSnapshot>(makeFixtureComputerSnapshot("connected"));
const webSurfaceSnap = signal<WebSurfaceSnapshot>(makeFixtureWebSurface(boot.theme));

const windowWidth = signal(boot.width);
const fullScreen = signal(boot.fullScreen);

function createMountCounter() {
  let count = 0;
  return () => {
    count += 1;
    return count;
  };
}

/** Every size that the page got, also while it is hidden: WebKit lays it out again for each. */
const pageSizes = signal<readonly string[]>([]);

const nextWorkbenchMountId = createMountCounter();

function MockWorkbenchStage(props: { readonly hidden: () => boolean }) {
  const count = nextWorkbenchMountId();
  return (
    <View
      testID="mock-workbench-pane-stage"
      class="flex-1 p-4 bg-surface-pane rounded-(--radius-card) corner-squircle"
    >
      <Text testID="mock-workbench-mount-count" class="text-(--text-body) text-fg">
        {`Workbench mounts: ${count}`}
      </Text>
      <Text class="text-(--text-label) text-fg-muted">
        {() => (props.hidden() ? "Stage hidden" : "Stage active")}
      </Text>
    </View>
  );
}

mount(() => (
  <Window
    id={FIXTURE_WINDOW_ID}
    title="Sigo"
    titleBar={{ style: "hidden", height: 60, controlsOffset: { x: 10, y: 23 } }}
    defaultSize={{ width: boot.width, height: 900 }}
  >
    {() => (
      <View class="flex-1 flex-col bg-surface-ground">
        {boot.interactive ? (
          <View testID="desk-shell-fixture-controls" class="flex-row flex-wrap gap-1 p-1">
            <Button
              testID="btn-toggle-fullscreen"
              size="sm"
              label="Toggle FS"
              onPress={() => {
                const next = !fullScreen();
                fullScreen.set(next);
                const cur = layoutSnap();
                layoutSnap.set({
                  ...cur,
                  fullScreen: next,
                  sidebarToggleAlignedWithSearch: next,
                });
              }}
            />
            <Button
              testID="btn-stage-workbench"
              size="sm"
              label="Stage Workbench"
              onPress={() => {
                shellSnap.set(makeFixtureShellSnapshot(true));
                layoutSnap.set(makeFixtureLayoutSnapshot(boot.theme, fullScreen(), true));
                computerSnap.set({ ...computerSnap(), corePhase: "connected" });
                webSurfaceSnap.set({ ...webSurfaceSnap(), presentation: { kind: "workbench" } });
              }}
            />
            <Button
              testID="btn-stage-connecting"
              size="sm"
              label="Stage Connecting"
              onPress={() => {
                shellSnap.set({
                  ...makeFixtureShellSnapshot(false),
                  connection: {
                    ...makeFixtureShellSnapshot(false).connection,
                    connectionState: "connecting",
                  },
                });
                webSurfaceSnap.set({ ...webSurfaceSnap(), presentation: { kind: "workbench" } });
              }}
            />
            <Button
              testID="btn-stage-empty"
              size="sm"
              label="Stage No Space"
              onPress={() => {
                shellSnap.set(makeFixtureShellSnapshot(false));
                layoutSnap.set(makeFixtureLayoutSnapshot(boot.theme, fullScreen(), false));
                computerSnap.set({ ...computerSnap(), corePhase: "connected" });
                webSurfaceSnap.set({ ...webSurfaceSnap(), presentation: { kind: "workbench" } });
              }}
            />
            <Button
              testID="btn-stage-core-lost"
              size="sm"
              label="Stage CoreLost"
              onPress={() => {
                shellSnap.set(makeFixtureShellSnapshot(true));
                computerSnap.set({ ...computerSnap(), corePhase: "warning" });
                webSurfaceSnap.set({ ...webSurfaceSnap(), presentation: { kind: "workbench" } });
              }}
            />
            <Button
              testID="btn-stage-web"
              size="sm"
              label="Stage Web"
              onPress={() => {
                webSurfaceSnap.set({ ...webSurfaceSnap(), presentation: { kind: "page" } });
              }}
            />
            <Button
              testID="btn-stage-empty-space"
              size="sm"
              label="Stage Empty Space"
              onPress={() => {
                shellSnap.set(makeFixtureShellSnapshot(false));
                layoutSnap.set({
                  ...makeFixtureLayoutSnapshot(boot.theme, fullScreen(), true),
                  activeTabId: "",
                  focusedPaneId: "",
                  tabs: [],
                  panes: [],
                  stagePanes: [],
                });
                computerSnap.set({ ...computerSnap(), corePhase: "connected" });
                webSurfaceSnap.set({ ...webSurfaceSnap(), presentation: { kind: "workbench" } });
              }}
            />
            <Button
              testID="btn-toggle-files"
              size="sm"
              label="Toggle Files"
              onPress={() => runComponentCommand("toggle-files")}
            />
            <Button
              testID="btn-toggle-sidebar"
              size="sm"
              label="Toggle sidebar"
              onPress={() => runComponentCommand("toggle-sidebar")}
            />
            <Button
              testID="btn-request"
              size="sm"
              label="Request"
              onPress={() =>
                sidebarInbox.set(
                  makeFixtureSidebarInbox({
                    approvals: [
                      makeFixtureApproval({ id: "op-9", environmentId: "local", terminalId: "" }),
                    ],
                  }),
                )
              }
            />
            <Button
              testID="btn-next"
              size="sm"
              label="Next"
              onPress={() => runComponentCommand("next-attention")}
            />
            <Button
              testID="btn-mention"
              size="sm"
              label="Mention"
              onPress={() => waiting.set(makeFixtureWaiting({ workspaces: 1 }))}
            />
            <Button
              testID="btn-toggle-recovery"
              size="sm"
              label="Toggle startup recovery"
              onPress={() => {
                computerSnap.set({
                  ...computerSnap(),
                  service: {
                    kind: computerSnap().service.kind === "running" ? "turnedOff" : "running",
                  },
                });
              }}
            />
            <Button
              testID="btn-width-1440"
              size="sm"
              label="W 1440"
              onPress={() => windowWidth.set(1440)}
            />
            <Button
              testID="btn-width-1079"
              size="sm"
              label="W 1079"
              onPress={() => windowWidth.set(1079)}
            />
            <Button
              testID="btn-width-819"
              size="sm"
              label="W 819"
              onPress={() => windowWidth.set(819)}
            />
            <Text testID="page-sizes" class="text-(--text-label) text-fg-muted">
              {() => pageSizes().join(" ")}
            </Text>
          </View>
        ) : null}

        <DesktopShell
          snapshot={fixtureShellSignals(shellSnap)}
          windowChrome={windowChrome}
          sidebarChrome={sidebarChrome}
          chromeActions={chromeActions}
          filesRail={filesRail}
          sidebarSpaces={sidebarSpaces}
          sidebarInbox={sidebarInbox}
          waiting={waiting}
          sidebarBots={sidebarBots}
          layout={layoutSnap}
          tabBar={tabBar}
          computerSnapshot={computerSnap}
          webSurface={webSurfaceSnap}
          windowWidth={windowWidth}
          fullScreen={fullScreen}
          slots={{
            mainStage: {
              workbench: ({ hidden }) => <MockWorkbenchStage hidden={hidden} />,
              webSurface: ({ active, headerInset }) => (
                <View
                  class="flex-1"
                  onLayout={({ bounds: { size } }) =>
                    pageSizes.set([...untracked(pageSizes), `${size.width}x${size.height}`])
                  }
                >
                  <WebSurfaceView
                    webSurface={webSurfaceSnap}
                    active={active}
                    headerInset={headerInset}
                  />
                </View>
              ),
            },
            rightRail: {
              content: () => <Text class="p-4 text-(--text-body) text-fg">Files</Text>,
            },
          }}
        />
      </View>
    )}
  </Window>
));
