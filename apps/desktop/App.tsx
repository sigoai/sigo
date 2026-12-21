import { computed, effect, mount, setColorScheme, signal } from "nsh";
import { Application, Window } from "nsh/desktop";
import {
  SigoAccount,
  SigoComputer,
  SigoComputers,
  SigoLayout,
  SigoProjection,
  SigoScratch,
  SigoShell,
  SigoShortcuts,
  SigoUpdater,
  SigoWebSurface,
} from "sigo-native";

import { SensitiveActionDialog, SensitiveActionPresenter } from "./src/account/index.ts";
import { DesktopShell } from "./src/DesktopShell.tsx";
import { NativeTrayBridge } from "./src/platform/index.ts";
import { openSettings, SettingsWindow } from "./src/settings/index.ts";
import { DesktopShortcutsBootstrap } from "./src/shortcuts/index.ts";

const snapshot = await SigoShell.snapshot();
const windowChrome = await SigoProjection.windowChrome();
const sidebarSpaces = await SigoProjection.sidebarSpaces();
const sidebarBots = await SigoProjection.sidebarBots();
const sidebarInbox = await SigoProjection.sidebarInbox();
const tabBar = await SigoProjection.tabBar();
const paletteIndex = await SigoProjection.paletteIndex();
const filesRail = await SigoProjection.filesRail();
const filePeek = await SigoProjection.filePeek();
const layout = await SigoLayout.snapshot();
const account = await SigoAccount.snapshot();
const computers = await SigoComputers.snapshot();
const updaterSnapshot = await SigoUpdater.snapshot();
const computerSnapshot = await SigoComputer.snapshot();
const shortcuts = await SigoShortcuts.snapshot();
const scratch = await SigoScratch.snapshot();
const webSurface = await SigoWebSurface.snapshot();

const mainWindowOpen = signal(true);
const windowWidth = signal(1280);
const isFullScreen = signal(false);
const theme = computed(() => (webSurface().resolvedTheme === "light" ? "light" : "dark"));
const confirmationWindow = signal("main");

Application.setQuitMode("platform");
Application.on("reopen", () => {
  const existing = Window.get("main");
  if (existing) {
    existing.focus();
  } else {
    mainWindowOpen.set(true);
  }
});

mount(() => (
  <>
    <AppearanceSync />
    <SensitiveActionPresenter
      account={account}
      onTargetWindow={(id) => confirmationWindow.set(id)}
    />
    <DesktopShortcutsBootstrap shortcuts={shortcuts} layout={layout} scratch={scratch} />
    <Window
      id="main"
      open={mainWindowOpen()}
      onOpenChange={(event) => {
        mainWindowOpen.set(event.open);
      }}
      title={windowChrome().windowTitle || snapshot().windowTitle}
      titleBar={{ style: "hidden", height: 44, controlsOffset: { x: 18, y: 15 } }}
      defaultSize={{ width: 1280, height: 900 }}
      defaultPosition="center"
      minSize={{ width: 640, height: 420 }}
      restoreBounds
      onBoundsChange={(event) => {
        windowWidth.set(event.bounds.size.width);
      }}
      onModeChange={(event) => {
        // Never mutate `closable` during full-screen transitions (workaround for longbridge/nsh#6743).
        const nextFullScreen = event.mode === "fullScreen";
        isFullScreen.set(nextFullScreen);
        void SigoLayout.dispatch(
          JSON.stringify({ type: "setFullScreen", fullScreen: nextFullScreen }),
        );
      }}
    >
      {() => (
        <>
          <NativeTrayBridge
            computerSnapshot={computerSnapshot}
            updaterSnapshot={updaterSnapshot}
            account={account}
            onOpenWindow={() => mainWindowOpen.set(true)}
            onOpenSettings={() => openSettings()}
          />
          <DesktopShell
            snapshot={snapshot}
            windowChrome={windowChrome}
            sidebarSpaces={sidebarSpaces}
            sidebarBots={sidebarBots}
            sidebarInbox={sidebarInbox}
            tabBar={tabBar}
            paletteIndex={paletteIndex}
            filesRail={filesRail}
            filePeek={filePeek}
            layout={layout}
            account={account}
            computers={computers}
            updaterSnapshot={updaterSnapshot}
            computerSnapshot={computerSnapshot}
            shortcuts={shortcuts}
            scratch={scratch}
            webSurface={webSurface}
            windowOpen={mainWindowOpen}
            windowWidth={windowWidth}
            fullScreen={isFullScreen}
          />
          <SensitiveActionDialog
            account={account}
            active={() => confirmationWindow() === "main" || !shortcuts().settingsOpen}
          />
        </>
      )}
    </Window>
    <SettingsWindow
      theme={theme}
      snapshot={snapshot}
      layout={layout}
      account={account}
      computers={computers}
      sidebarBots={sidebarBots}
      updaterSnapshot={updaterSnapshot}
      computerSnapshot={computerSnapshot}
      shortcuts={shortcuts}
      webSurface={webSurface}
      confirmationActive={() => confirmationWindow() === "settings" || !mainWindowOpen()}
    />
  </>
));

function AppearanceSync() {
  effect(() => {
    const preference = webSurface().theme;
    if (preference === "system" || preference === "light" || preference === "dark") {
      setColorScheme(preference);
    }
  });
  return null;
}
