import { mount, signal, Storage, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type {
  ComputerSnapshot,
  LayoutShellSnapshot,
  ShellSnapshot,
  SidebarInboxSliceVm,
  SidebarSpacesSliceVm,
  WebSurfaceSnapshot,
  WindowChromeSliceVm,
} from "sigo-native";

import { DesktopShell } from "../DesktopShell.tsx";
import { runComponentCommand } from "../shortcuts/index.ts";
import { Button } from "../ui/index.ts";
import {
  makeFixtureComputerSnapshot,
  makeFixtureLayoutSnapshot,
  makeFixtureShellSnapshot,
  makeFixtureSidebarInbox,
  makeFixtureSidebarSpaces,
  makeFixtureWebSurface,
  makeFixtureWindowChrome,
} from "./fixture-snapshots.ts";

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
}

async function readBootState(): Promise<FixtureBootState> {
  try {
    const rawState = await Storage.getItem("sigo_fixture_state");
    const rawTheme = await Storage.getItem("sigo_fixture_theme");
    const theme = rawTheme === "light" ? "light" : "dark";
    if (!rawState) {
      return { fullScreen: false, sidebarCollapsed: false, theme, interactive: true };
    }
    const parsed = JSON.parse(rawState) as Record<string, unknown>;
    return {
      fullScreen: parsed["fullScreen"] === "true" || parsed["fullScreen"] === true,
      sidebarCollapsed:
        parsed["sidebarCollapsed"] === "true" || parsed["sidebarCollapsed"] === true,
      theme,
      interactive: false,
    };
  } catch {
    // Fall back to default interactive fixture state when storage is absent or malformed.
    return { fullScreen: false, sidebarCollapsed: false, theme: "dark", interactive: true };
  }
}

const boot = await readBootState();

const windowChrome = signal<WindowChromeSliceVm>(makeFixtureWindowChrome(boot.theme));
const sidebarSpaces = signal<SidebarSpacesSliceVm>(makeFixtureSidebarSpaces());
const sidebarInbox = signal<SidebarInboxSliceVm>(makeFixtureSidebarInbox());
const shellSnap = signal<ShellSnapshot>(makeFixtureShellSnapshot(true));
const layoutSnap = signal<LayoutShellSnapshot>(
  makeFixtureLayoutSnapshot(boot.theme, boot.sidebarCollapsed, boot.fullScreen, true),
);
const computerSnap = signal<ComputerSnapshot>(makeFixtureComputerSnapshot("connected"));
const webSurfaceSnap = signal<WebSurfaceSnapshot>(makeFixtureWebSurface(boot.theme));

const windowWidth = signal(1440);
const fullScreen = signal(boot.fullScreen);

function createMountCounter() {
  let count = 0;
  return () => {
    count += 1;
    return count;
  };
}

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
      <Text class="text-(--text-body-sm) text-fg-muted">
        {() => (props.hidden() ? "Stage hidden" : "Stage active")}
      </Text>
    </View>
  );
}

mount(() => (
  <Window
    id={FIXTURE_WINDOW_ID}
    title="Sigo"
    titleBar={{ style: "hidden", height: 60, controlsOffset: { x: 18, y: 23 } }}
    defaultSize={{ width: 1440, height: 900 }}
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
                  revision: cur.revision + 1,
                });
              }}
            />
            <Button
              testID="btn-stage-workbench"
              size="sm"
              label="Stage Workbench"
              onPress={() => {
                shellSnap.set(makeFixtureShellSnapshot(true));
                const curLayout = layoutSnap();
                layoutSnap.set(
                  makeFixtureLayoutSnapshot(
                    boot.theme,
                    curLayout.sidebarCollapsed,
                    fullScreen(),
                    true,
                  ),
                );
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
                  connectionState: "connecting",
                });
                webSurfaceSnap.set({ ...webSurfaceSnap(), presentation: { kind: "workbench" } });
              }}
            />
            <Button
              testID="btn-stage-empty"
              size="sm"
              label="Stage Empty"
              onPress={() => {
                shellSnap.set(makeFixtureShellSnapshot(false));
                const curLayout = layoutSnap();
                layoutSnap.set(
                  makeFixtureLayoutSnapshot(
                    boot.theme,
                    curLayout.sidebarCollapsed,
                    fullScreen(),
                    false,
                  ),
                );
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
              testID="btn-stage-home"
              size="sm"
              label="Stage Home"
              onPress={() => {
                webSurfaceSnap.set({ ...webSurfaceSnap(), presentation: { kind: "home" } });
              }}
            />
            <Button
              testID="btn-toggle-files"
              size="sm"
              label="Toggle Files"
              onPress={() => runComponentCommand("toggle-files")}
            />
            <Button
              testID="btn-toggle-recovery"
              size="sm"
              label="Toggle startup recovery"
              onPress={() => {
                computerSnap.set({
                  ...computerSnap(),
                  startupRecovery: !computerSnap().startupRecovery,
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
          </View>
        ) : null}

        <DesktopShell
          snapshot={shellSnap}
          windowChrome={windowChrome}
          sidebarSpaces={sidebarSpaces}
          sidebarInbox={sidebarInbox}
          layout={layoutSnap}
          computerSnapshot={computerSnap}
          webSurface={webSurfaceSnap}
          windowWidth={windowWidth}
          fullScreen={fullScreen}
          slots={{
            mainStage: {
              workbench: ({ hidden }) => <MockWorkbenchStage hidden={hidden} />,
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
