import { mount, signal, Storage, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import {
  SigoShortcuts,
  type ComputerSnapshot,
  type LayoutShellSnapshot,
  type ShellSnapshot,
  type SidebarBotsSliceVm,
  type SidebarInboxSliceVm,
  type SidebarSpacesSliceVm,
  type TabBarSliceVm,
  type WebSurfaceSnapshot,
  type WindowChromeSliceVm,
} from "sigo-native";

import { DesktopShell } from "../DesktopShell.tsx";
import { openSettings, SettingsWindow } from "../settings/index.ts";
import {
  makeFixtureComputerSnapshot,
  makeFixtureLayoutSnapshot,
  makeFixtureShellSnapshot,
  makeFixtureSidebarInbox,
  makeFixtureSidebarSpaces,
  makeFixtureTabBar,
  makeFixtureWebSurface,
  makeFixtureWindowChrome,
} from "../shell/fixture-snapshots.ts";
import {
  type FixtureBotsMode,
  type FixtureWorkspacesMode,
  makeFixtureBotsSlice,
} from "./fixture-data.ts";
import { SidebarBotsSection } from "./SidebarBotsSection.tsx";
import { SidebarExplainersEntry } from "./SidebarExplainersEntry.tsx";
import { SidebarFooter } from "./SidebarFooter.tsx";

/**
 * Interactive & screenshot fixture for `DeskShell` Bots, Explainers, and Footer states
 * (`docs/design/DeskShell.dc.html`, SIGO-1106).
 */
export const FIXTURE_BOARD = "DeskShell";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 1440, height: 900 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { bots: "signedOut", platform: "desktop" },
  { bots: "empty", platform: "desktop", workspaces: "off" },
  { bots: "populated", platform: "desktop", workspaces: "off" },
  { bots: "localOffline", platform: "desktop", workspaces: "off" },
  { bots: "quotaExhausted", platform: "desktop", workspaces: "off" },
  { workspaces: "solo", bots: "populated", platform: "desktop" },
  { workspaces: "shared", bots: "populated", platform: "desktop" },
] as const;

interface FixtureBootState {
  readonly bots: FixtureBotsMode;
  readonly workspaces: FixtureWorkspacesMode;
  readonly theme: "dark" | "light";
  readonly interactive: boolean;
}

async function readBootState(): Promise<FixtureBootState> {
  try {
    const rawState = await Storage.getItem("sigo_fixture_state");
    const rawTheme = await Storage.getItem("sigo_fixture_theme");
    const theme = rawTheme === "light" ? "light" : "dark";
    if (!rawState) {
      return { bots: "populated", workspaces: "solo", theme, interactive: true };
    }
    const parsed = JSON.parse(rawState) as Record<string, unknown>;
    const botsRaw = typeof parsed["bots"] === "string" ? parsed["bots"] : "populated";
    const wsRaw = typeof parsed["workspaces"] === "string" ? parsed["workspaces"] : "solo";
    const bots: FixtureBotsMode =
      botsRaw === "signedOut" ||
      botsRaw === "empty" ||
      botsRaw === "localOffline" ||
      botsRaw === "quotaExhausted"
        ? botsRaw
        : "populated";
    const workspaces: FixtureWorkspacesMode =
      wsRaw === "off" || wsRaw === "shared" ? wsRaw : "solo";
    return { bots, workspaces, theme, interactive: false };
  } catch {
    // Fall back to default interactive fixture state when storage is absent or malformed.
    return { bots: "populated", workspaces: "solo", theme: "dark", interactive: true };
  }
}

const boot = await readBootState();

const windowChrome = signal<WindowChromeSliceVm>(makeFixtureWindowChrome(boot.theme));
const sidebarSpaces = signal<SidebarSpacesSliceVm>(makeFixtureSidebarSpaces());
const sidebarInbox = signal<SidebarInboxSliceVm>(makeFixtureSidebarInbox());
const sidebarBots = signal<SidebarBotsSliceVm>(
  makeFixtureBotsSlice(boot.bots, boot.workspaces, !boot.interactive, true, true),
);
const tabBar = signal<TabBarSliceVm>(makeFixtureTabBar());
const shellSnap = signal<ShellSnapshot>(makeFixtureShellSnapshot(true));
const layoutSnap = signal<LayoutShellSnapshot>(
  makeFixtureLayoutSnapshot(boot.theme, false, false, true),
);
const computerSnap = signal<ComputerSnapshot>(makeFixtureComputerSnapshot("connected"));
const webSurfaceSnap = signal<WebSurfaceSnapshot>(makeFixtureWebSurface(boot.theme));
const lastAction = signal("idle");
const shortcuts = await SigoShortcuts.snapshot();

function activateWebRoute(route: string, title: string) {
  lastAction.set(`web:${route}`);
  webSurfaceSnap.set({
    ...webSurfaceSnap(),
    presentation: { kind: "page" },
    host: { kind: "ready" },
    activeTabId: `tab:${route}`,
    activeRoute: route,
    activeTitle: title,
  });
}

mount(() => (
  <>
    <Window
      id={FIXTURE_WINDOW_ID}
      title="Sigo"
      titleBar={{ style: "hidden", height: 44, controlsOffset: { x: 18, y: 15 } }}
      defaultSize={{ width: 1440, height: 900 }}
    >
      {() => (
        <View class="relative flex-1 flex-col bg-surface-ground">
          <DesktopShell
            snapshot={shellSnap}
            windowChrome={windowChrome}
            sidebarSpaces={sidebarSpaces}
            sidebarBots={sidebarBots}
            sidebarInbox={sidebarInbox}
            tabBar={tabBar}
            layout={layoutSnap}
            computerSnapshot={computerSnap}
            webSurface={webSurfaceSnap}
            slots={{
              sidebar: {
                bots: (ctx) => (
                  <SidebarBotsSection
                    slice={sidebarBots}
                    activeRoute={() =>
                      webSurfaceSnap().presentation.kind === "page"
                        ? webSurfaceSnap().activeRoute
                        : ""
                    }
                    onOpenBot={(bot) => activateWebRoute(bot.route, bot.name)}
                    onNewBot={() => activateWebRoute(sidebarBots().newBotRoute, "New Bot")}
                    onHideBot={(botId) => {
                      lastAction.set(`hide:${botId}`);
                      const cur = sidebarBots();
                      sidebarBots.set({
                        ...cur,
                        activeBots: cur.activeBots.filter((b) => b.botId !== botId),
                        pausedBots: cur.pausedBots.filter((b) => b.botId !== botId),
                        hiddenBotIds: [...cur.hiddenBotIds, botId],
                      });
                    }}
                    onSignIn={() => {
                      lastAction.set("sign-in");
                      ctx.onOpenSettings();
                    }}
                    skipNativePopup
                  />
                ),
                explainers: () => (
                  <SidebarExplainersEntry
                    slice={sidebarBots}
                    activeRoute={() =>
                      webSurfaceSnap().presentation.kind === "page"
                        ? webSurfaceSnap().activeRoute
                        : ""
                    }
                    onOpenExplainers={() => activateWebRoute("/?explainers", "Explainers")}
                  />
                ),
                footer: (ctx) => (
                  <SidebarFooter
                    slice={sidebarBots}
                    activeRoute={() =>
                      webSurfaceSnap().presentation.kind === "page"
                        ? webSurfaceSnap().activeRoute
                        : ""
                    }
                    onOpenWorkspaces={() =>
                      activateWebRoute("/?workspaces=ws-personal", "Workspaces")
                    }
                    onOpenAddPhone={() => {
                      lastAction.set("add-phone");
                      ctx.onOpenSettings();
                    }}
                    onOpenAccountAndDevices={() => {
                      lastAction.set("account-and-devices");
                      openSettings("account");
                    }}
                    computerNotice={() => computerSnap().degradedCount > 0}
                    onOpenComputer={() => openSettings("general")}
                    onOpenSettings={() => {
                      lastAction.set("settings");
                      ctx.onOpenSettings();
                    }}
                  />
                ),
              },
              mainStage: {
                workbench: () => (
                  <View
                    testID="fixture-workbench-stage"
                    class="flex-1 p-4 bg-surface-pane rounded-(--radius-card)"
                  >
                    <Text class="text-(--text-body) text-fg">Workbench Active</Text>
                  </View>
                ),
                webSurface: (stageProps) => (
                  <View
                    testID="fixture-web-surface-stage"
                    class="flex-1 p-4 bg-surface-pane rounded-(--radius-card)"
                  >
                    <Text testID="fixture-web-surface-route" class="text-(--text-body) text-fg">
                      {() => (stageProps.active() ? webSurfaceSnap().activeRoute : "hidden")}
                    </Text>
                  </View>
                ),
              },
            }}
          />
          {boot.interactive ? (
            <View
              testID="fixture-bots-controls"
              class="absolute top-12 right-2 z-50 flex-row gap-1 bg-surface-popover p-1.5 rounded-(--radius-card)"
            >
              <View
                testID="fixture-computer-notice"
                role="button"
                class="px-2 py-1 bg-fill-regular rounded-(--radius-row)"
                onPress={() =>
                  computerSnap.set({
                    ...computerSnap(),
                    servicePhase: "degraded",
                    degradedCount: 1,
                    degradedSummary: "Bots",
                  })
                }
              >
                <Text class="text-(--text-label) text-fg">Computer notice</Text>
              </View>
              <View
                testID="fixture-mode-signed-out"
                role="button"
                accessibilityLabel="Switch to signed out"
                class="px-2 py-1 bg-fill-regular rounded-(--radius-row)"
                onPress={() => {
                  sidebarBots.set(makeFixtureBotsSlice("signedOut", "off", false, false, false));
                }}
              >
                <Text class="text-(--text-label) text-fg">SignedOut</Text>
              </View>
              <View
                testID="fixture-mode-populated"
                role="button"
                accessibilityLabel="Switch to populated"
                class="px-2 py-1 bg-fill-regular rounded-(--radius-row)"
                onPress={() => {
                  sidebarBots.set(makeFixtureBotsSlice("populated", "solo", false, false, true));
                }}
              >
                <Text class="text-(--text-label) text-fg">Populated</Text>
              </View>
              <View
                testID="fixture-mode-quota"
                role="button"
                accessibilityLabel="Switch to quota exhausted"
                class="px-2 py-1 bg-fill-regular rounded-(--radius-row)"
                onPress={() => {
                  sidebarBots.set(makeFixtureBotsSlice("quotaExhausted", "solo", true, true, true));
                }}
              >
                <Text class="text-(--text-label) text-fg">Quota</Text>
              </View>
              <View
                testID="fixture-explainer-ready"
                role="button"
                accessibilityLabel="Report explainer ready"
                class="px-2 py-1 bg-fill-regular rounded-(--radius-row)"
                onPress={() => {
                  const cur = sidebarBots();
                  sidebarBots.set({
                    ...cur,
                    explainerEntryVisible: true,
                    explainerCount: 3,
                    hasExplainerUnread: true,
                  });
                }}
              >
                <Text class="text-(--text-label) text-fg">ExplainerReady</Text>
              </View>
              <Text
                testID="fixture-last-action"
                class="px-2 py-1 text-(--text-label) text-fg-muted"
              >
                {() => lastAction()}
              </Text>
            </View>
          ) : null}
        </View>
      )}
    </Window>
    {boot.interactive ? (
      <SettingsWindow
        snapshot={shellSnap}
        theme={() => boot.theme}
        shortcuts={shortcuts}
        computerSnapshot={computerSnap}
      />
    ) : null}
  </>
));
