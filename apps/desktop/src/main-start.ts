import { app } from "electron";

import { routeDesktopDeepLink } from "./deep-links.ts";
import { watchPresence } from "./desktop-presence.ts";
import { launchedAtLogin } from "./login-item.ts";
import { agentSignIn, announceAgent, type AgentRuntime } from "./main-agent.ts";
import { workbenchUrl } from "./main-constants.ts";
import { receiveDeepLink, setDeepLinkHandler, findDeepLink } from "./main-deep-links.ts";
import { createWorkbenchIpcGuard } from "./main-ipc-guard.ts";
import { registerDesktopIpc } from "./main-ipc.ts";
import { createDesktopServices } from "./main-services.ts";
import type { UpdateUiState } from "./main-types.ts";
import { createDesktopUpdatesController } from "./main-updates.ts";
import { createDesktopWindowController } from "./main-window.ts";
import { managedTrayStatus, SigoTray, trayStatus } from "./tray.ts";

export type { AgentRuntime };

export async function start(
  agentRuntime: AgentRuntime | undefined,
  devContext: ReturnType<typeof import("./dev-workbench.ts").readDevWorkbench>,
): Promise<void> {
  const agentAccount = agentRuntime ? await agentSignIn(agentRuntime) : undefined;
  if (agentRuntime && !agentAccount) return;

  const updateUi: UpdateUiState = {
    resumeTab: undefined,
    resumeFrame: undefined,
    installedReleaseNotes: undefined,
  };
  let tray: SigoTray | undefined;
  let trayRevision = 0;
  let windowController: ReturnType<typeof createDesktopWindowController> | undefined;
  let updatesController: ReturnType<typeof createDesktopUpdatesController> | undefined;
  let pendingJoinUrl: string | undefined;
  let initialWindowOpened = false;

  // Tray status depends on both HostDaemonManager state and Account state; Account state is async, so apply only the latest refresh.
  async function refreshTray() {
    const services = currentServices;
    if (!tray || !services) return;
    const revision = ++trayRevision;
    const computer = services.managedHost?.computerService;
    const immediate = managedTrayStatus(computer);
    if (immediate) {
      tray.show(immediate, computer);
      return;
    }
    if (computer) tray.show(tray.status, computer);
    try {
      const accountState = await services.account.state();
      if (revision !== trayRevision) return;
      const status =
        computer && accountState.kind === "signed_in" && accountState.link !== "linked"
          ? { kind: "attention" as const }
          : trayStatus(services.hostDaemon.state, accountState);
      tray.show(status, computer);
    } catch (error: unknown) {
      console.error(error);
    }
  }

  let currentServices: Awaited<ReturnType<typeof createDesktopServices>> | undefined;
  const services = await createDesktopServices({
    dev: devContext,
    agentRuntime,
    agentAccount,
    getWindow: () => windowController?.getWindow(),
    getTray: () => tray,
    getUpdates: () => updatesController?.desktopUpdates,
    refreshTray: () => void refreshTray(),
  });
  currentServices = services;

  updatesController = createDesktopUpdatesController({
    services,
    getWindow: () => windowController?.getWindow(),
    getTray: () => tray,
    showWindow: () => windowController?.showWindow(),
    guard: createWorkbenchIpcGuard(() => windowController?.getWindow()),
    updateUi,
  });
  windowController = createDesktopWindowController({
    services,
    updateHandoff: updatesController.updateHandoff,
    shortcutMenu: updatesController.shortcutMenu,
    updateUi,
  });

  const guard = createWorkbenchIpcGuard(() => windowController?.getWindow());
  registerDesktopIpc({ services, guard, getWindow: () => windowController?.getWindow() });

  // Handoff: the window reports the last focused Terminal via API; computer away state comes from powerMonitor and is reported by the main process via API.
  // watchPresence reports once at startup using the actual idle/locked state, then only on transitions. Host daemon uses this to distinguish "Desktop present" from
  // "CLI host / unattended" and decide whether to push Done notifications (only notify when away from computer).
  const stopPresence = watchPresence(
    (report) => services.reportPresence(report),
    (event, at) => services.reportCorePower(event, at),
  );

  setDeepLinkHandler((url) => {
    routeDesktopDeepLink(url, workbenchUrl, {
      openJoin(target) {
        if (initialWindowOpened) windowController?.openJoinWindow(target);
        else pendingJoinUrl = target;
      },
      openResource(target) {
        if (initialWindowOpened) windowController?.openJoinWindow(target);
        else pendingJoinUrl = target;
      },
      handleAccount: (target) => void services.account.handleDeepLink(target),
    });
  });

  app.on("activate", () => windowController?.showWindow());
  app.on("second-instance", (_event, argv) => {
    windowController?.showWindow();
    const link = findDeepLink(argv);
    if (link) receiveDeepLink(link);
  });
  // Stay in the tray, or apply an already downloaded update without opening a new window.
  app.on("window-all-closed", () => updatesController?.trySilentUpdate());
  // Account state may take a moment from the Account service; initialize the tray as restarting, then refresh immediately with the actual status.
  tray = new SigoTray(
    { kind: "restarting" },
    {
      open: () => windowController?.showWindow(),
      quit: () => app.quit(),
      ...(services.managedHost && {
        computer: (action) => void services.managedHost?.change(action),
      }),
    },
  );
  updatesController.syncTrayUpdate();
  void refreshTray();
  app.once("will-quit", () => {
    services.managedHost?.detach();
    services.unixHost?.detach();
    stopPresence();
    updatesController?.dispose();
    services.quitGuard.dispose();
  });

  // Do not open a window on login launch: only Host daemon runs in the background; open the workbench later from the Dock or tray.
  initialWindowOpened = true;
  if (pendingJoinUrl) {
    windowController.openWindow(pendingJoinUrl);
    pendingJoinUrl = undefined;
  } else if (!launchedAtLogin(process.argv)) {
    windowController.openWindow();
  }
  if (agentRuntime && agentAccount)
    await announceAgent(services.account, agentRuntime.service, agentAccount);
}
