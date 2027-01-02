import { computed, effect, mount, setColorScheme, signal, untracked } from "nsh";
import { Application, Window } from "nsh/desktop";
import {
  SigoAccount,
  SigoComputer,
  SigoComputers,
  SigoExplainerReady,
  SigoInbox,
  SigoLayout,
  SigoLivePreview,
  SigoProjection,
  SigoScratch,
  SigoShell,
  SigoShortcuts,
  SigoSidebarChrome,
  SigoUpdater,
  SigoWebSurface,
  SigoWindow,
} from "sigo-native";

import { SensitiveActionDialog, SensitiveActionPresenter } from "./src/account/index.ts";
import { ComputerPlaceNotice } from "./src/computer-place/index.ts";
import { DesktopShell } from "./src/DesktopShell.tsx";
import { connectReadyExplainers } from "./src/explainer-ready/index.ts";
import { LivePreviewWindows } from "./src/live-preview/index.ts";
import { AgentNotifications } from "./src/notifications/index.ts";
import { PaletteVisitRecorder } from "./src/palette/index.ts";
import { NativeTrayBridge } from "./src/platform/index.ts";
import { openSettings, SettingsWindow } from "./src/settings/index.ts";
import { resolveBarLine } from "./src/shell/index.ts";
import { createTabKeys, DesktopShortcutsBootstrap } from "./src/shortcuts/index.ts";
import { dialogOverMain, OutOfFocus } from "./src/ui/index.ts";
import { UpdateHandoff } from "./src/updater/UpdateHandoff.tsx";
import { UpdateNotices } from "./src/updater/UpdateNotices.tsx";
import { WebDialogView } from "./src/web-surface/index.ts";

const snapshot = {
  window: await SigoShell.window(),
  connection: await SigoShell.connection(),
  terminal: await SigoShell.terminal(),
  panes: await SigoShell.panes(),
};
const windowChrome = await SigoProjection.windowChrome();
const sidebarChrome = await SigoSidebarChrome.snapshot();
const tabBar = await SigoProjection.tabBar();
const paneOverview = await SigoProjection.paneOverview();
const sidebarSpaces = await SigoProjection.sidebarSpaces();
const sidebarBots = await SigoProjection.sidebarBots();
const sidebarInbox = await SigoProjection.sidebarInbox();
const paletteIndex = await SigoProjection.paletteIndex();
const filesRail = await SigoProjection.filesRail();
const filePeek = await SigoProjection.filePeek();
const layout = await SigoLayout.snapshot();
const account = await SigoAccount.snapshot();
const computers = await SigoComputers.snapshot();
const updaterSnapshot = await SigoUpdater.snapshot();
const computerSnapshot = await SigoComputer.snapshot();
const trayProjection = await SigoComputer.trayProjection();
const shortcuts = await SigoShortcuts.snapshot();
const terminalCommands = await SigoShortcuts.terminalCommands();
const tabKeys = createTabKeys(await SigoShortcuts.commandHold(), shortcuts);
const commandTwice = await SigoShortcuts.commandTwice();
const scratch = await SigoScratch.snapshot();
const webSurface = await SigoWebSurface.snapshot();
const livePreviews = await SigoLivePreview.snapshot();
connectReadyExplainers({ cards: await SigoExplainerReady.snapshot(), shortcuts });

const mainWindowOpen = signal(true);
const mainWindowFocused = signal(false);
/** Where the shell stands its top row, which the window controls are part of. */
const barLine = signal(resolveBarLine(true, true));
/** Height of the red, yellow and green buttons of macOS. */
const WINDOW_CONTROL_SIZE = 14;
const windowWidth = signal(1280);
const isFullScreen = signal(false);
// Creating the menu bar item takes main-thread time that the first window needs more. NSH shows a
// new window within 250 ms at the latest, so the item follows then. Without a window it is not held.
const trayHeld = signal(computerSnapshot().windowOpen);
setTimeout(() => trayHeld.set(false), 250);
const theme = computed(() => (windowChrome().theme === "light" ? "light" : "dark"));
const confirmationWindow = signal("main");

Application.setQuitMode("platform");
function reportWindowDemand(open: boolean) {
  try {
    SigoWindow.setOpen(open);
  } catch {
    // Standalone NSH shell component tests can render without the native window lifecycle module.
  }
}
function openMainWindow() {
  reportWindowDemand(true);
  mainWindowOpen.set(true);
  const existing = Window.get("main");
  if (existing) {
    existing.focus();
  }
}
Application.on("reopen", openMainWindow);
effect(() => {
  const open = computerSnapshot().windowOpen;
  // Only a change on the native side counts. Right after the person closed the window it still says
  // open, and following that would open the window again.
  if (open !== untracked(mainWindowOpen)) {
    mainWindowOpen.set(open);
  }
});

mount(() => (
  <>
    <AppearanceSync />
    <SensitiveActionPresenter
      account={account}
      onTargetWindow={(id) => confirmationWindow.set(id)}
    />
    <DesktopShortcutsBootstrap
      shortcuts={shortcuts}
      layout={layout}
      scratch={scratch}
      webSurface={webSurface}
      sidebarChrome={sidebarChrome}
      updater={updaterSnapshot}
      terminalCommands={terminalCommands}
    />
    <PaletteVisitRecorder
      shortcuts={shortcuts}
      layout={layout}
      sidebarSpaces={sidebarSpaces}
      webSurface={webSurface}
      paletteIndex={paletteIndex}
      signedIn={() => account().phase === "signedIn"}
    />
    <NativeTrayBridge
      trayProjection={trayProjection}
      held={trayHeld}
      onOpenWindow={openMainWindow}
    />
    <UpdateHandoff layout={layout} webSurface={webSurface} />
    <UpdateNotices updater={updaterSnapshot} mainWindowFocused={mainWindowFocused} />
    <AgentNotifications inbox={sidebarInbox} onOpenWindow={openMainWindow} />
    <ComputerPlaceNotice
      computers={computers}
      mainWindowFocused={mainWindowFocused}
      onOpenDevices={() => openSettings("devices")}
    />
    <Window
      id="main"
      open={mainWindowOpen() && computerSnapshot().windowOpen}
      onOpenChange={(event) => {
        mainWindowOpen.set(event.open);
        reportWindowDemand(event.open);
      }}
      title={windowChrome().windowTitle || snapshot.window().windowTitle}
      titleBar={{
        style: "hidden",
        height: 2 * barLine(),
        controlsOffset: { x: 18, y: barLine() - WINDOW_CONTROL_SIZE / 2 },
      }}
      defaultSize={{ width: 1280, height: 900 }}
      defaultPosition="center"
      minSize={{ width: 640, height: 420 }}
      restoreBounds
      onBoundsChange={(event) => {
        windowWidth.set(event.bounds.size.width);
      }}
      onFocusChange={({ focused }) => {
        mainWindowFocused.set(focused);
      }}
      onModeChange={(event) => {
        // Never mutate `closable` during full-screen transitions (workaround for longbridge/nsh#6743).
        const nextFullScreen = event.mode === "fullScreen";
        isFullScreen.set(nextFullScreen);
        void SigoLayout.dispatch({ type: "setFullScreen", fullScreen: nextFullScreen });
      }}
    >
      {() => (
        <>
          <OutOfFocus active={() => dialogOverMain() || webSurface().dialog}>
            <DesktopShell
              snapshot={snapshot}
              onBarLine={(line) => barLine.set(line)}
              windowChrome={windowChrome}
              sidebarChrome={sidebarChrome}
              tabBar={tabBar}
              paneOverview={paneOverview}
              commandTwice={commandTwice}
              sidebarSpaces={sidebarSpaces}
              sidebarBots={sidebarBots}
              sidebarInbox={sidebarInbox}
              paletteIndex={paletteIndex}
              filesRail={filesRail}
              filePeek={filePeek}
              loadDeviceApprovals={() => SigoInbox.deviceApprovals()}
              layout={layout}
              account={account}
              computers={computers}
              updaterSnapshot={updaterSnapshot}
              computerSnapshot={computerSnapshot}
              shortcuts={shortcuts}
              tabKeys={tabKeys}
              scratch={scratch}
              webSurface={webSurface}
              windowWidth={windowWidth}
              fullScreen={isFullScreen}
            />
          </OutOfFocus>
          <WebDialogView webSurface={webSurface} />
          <SensitiveActionDialog
            account={account}
            active={() => confirmationWindow() === "main" || !shortcuts().dialogs.settingsOpen}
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
      windowChrome={windowChrome}
      confirmationActive={() => confirmationWindow() === "settings" || !mainWindowOpen()}
    />
    <LivePreviewWindows previews={livePreviews} onOpenMainWindow={openMainWindow} />
  </>
));

function AppearanceSync() {
  effect(() => {
    const preference = windowChrome().themePreference;
    if (preference === "system" || preference === "light" || preference === "dark") {
      setColorScheme(preference);
    }
  });
  return null;
}
