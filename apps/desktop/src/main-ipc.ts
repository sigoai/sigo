import { randomUUID } from "node:crypto";

import { readLocalCredential } from "@sigo/access/server";
import { terminalReferenceSchema } from "@sigo/terminals/contract";
import { BrowserWindow, clipboard, ipcMain, session, shell } from "electron";
import { z } from "zod";

import { clipboardFileId, terminalClipboardMode } from "./clipboard-files.ts";
import { computerServiceActionSchema } from "./computer-service.ts";
import { registerDaemonProtoIpc } from "./daemon-ipc.ts";
import { externalLinkTarget } from "./external-links.ts";
import {
  openLocalFileInEditor,
  openLocalFolder,
  revealLocalFileInFolder,
} from "./local-file-actions.ts";
import { accountChannels, loginItemChannels, relayChannels } from "./main-constants.ts";
import type { WorkbenchIpcGuard } from "./main-ipc-guard.ts";
import type { DesktopServices, DesktopWindow } from "./main-services.ts";
import { issueRelayGrant, readRelayCredential } from "./relay-account.ts";
import { stageScreenshotDrop } from "./screenshot-drop.ts";
import {
  conversationsChannels,
  filesChannels,
  secureChannels,
  terminalRecordsChannels,
} from "./terminal-records.ts";

export interface DesktopIpcDeps {
  services: DesktopServices;
  guard: WorkbenchIpcGuard;
  getWindow(): DesktopWindow | undefined;
}

export function registerDesktopIpc(deps: DesktopIpcDeps): void {
  const { services, guard } = deps;
  const { environment, records } = services;

  ipcMain.handle("workbench-clipboard-read", (event, mode: unknown) =>
    guard.focusedWorkbench(event).terminalClipboard.read(terminalClipboardMode.parse(mode)),
  );
  ipcMain.handle("workbench-clipboard-read-file", (event, selection: unknown, item: unknown) =>
    guard
      .focusedWorkbench(event)
      .terminalClipboard.readFile(clipboardFileId.parse(selection), clipboardFileId.parse(item)),
  );
  ipcMain.handle("workbench-clipboard-read-text", (event) => {
    guard.focusedWorkbench(event);
    return clipboard.readText();
  });
  ipcMain.handle("workbench-clipboard-write-text", (event, value: unknown) => {
    const current = guard.focusedWorkbench(event);
    const text = z.string().parse(value);
    current.terminalClipboard.invalidate();
    return clipboard.writeText(text);
  });
  const screenshotRequestId = z.uuid();
  ipcMain.handle(
    "workbench-stage-screenshot",
    async (event, target: unknown, path: unknown, request: unknown) => {
      guard.assertWorkbench(event);
      const current = deps.getWindow();
      if (!current || current.lifetime.signal.aborted)
        throw new Error("Workbench window is closed.");
      const id = screenshotRequestId.parse(request);
      if (current.screenshotRequests.has(id)) throw new Error("Screenshot request already exists.");
      const controller = new AbortController();
      current.screenshotRequests.set(id, controller);
      try {
        return await stageScreenshotDrop(
          environment,
          terminalReferenceSchema.parse(target),
          z.string().min(1).max(4096).parse(path),
          AbortSignal.any([current.lifetime.signal, controller.signal, AbortSignal.timeout(15000)]),
        );
      } finally {
        current.screenshotRequests.delete(id);
      }
    },
  );
  ipcMain.on("workbench-cancel-screenshot", (event, request: unknown) => {
    try {
      guard.assertWorkbench(event);
    } catch {
      // Renderer cancellation may arrive after the Workbench has navigated or closed.
      return;
    }
    const id = screenshotRequestId.safeParse(request);
    if (id.success) deps.getWindow()?.screenshotRequests.get(id.data)?.abort();
  });
  const windowControl = z.enum(["minimize", "toggle-maximize", "close"]);
  ipcMain.on("workbench-window-control", (event, raw: unknown) => {
    try {
      guard.assertWorkbench(event);
    } catch {
      return;
    }
    const action = windowControl.safeParse(raw);
    const view = deps.getWindow()?.view;
    if (!action.success || !view) return;
    if (action.data === "minimize") view.minimize();
    else if (action.data === "close") view.close();
    else if (view.isMaximized()) view.unmaximize();
    else view.maximize();
  });
  ipcMain.handle("workbench-window-maximized", (event) => {
    guard.assertWorkbench(event);
    return deps.getWindow()?.view.isMaximized() ?? false;
  });
  ipcMain.handle("workbench-window-full-screen", (event) => {
    guard.assertWorkbench(event);
    return deps.getWindow()?.view.isFullScreen() ?? false;
  });
  ipcMain.on(secureChannels.connect, (event, raw: unknown) => {
    try {
      guard.assertWorkbench(event);
    } catch {
      return;
    }
    const current = deps.getWindow();
    const request = z.guid().safeParse(raw);
    if (!current || !request.success) return;
    void records.connectSecureChannel(
      {
        contents: current.view.webContents,
        owner: current.hostDaemon,
        lifetime: current.lifetime.signal,
      },
      request.data,
    );
  });
  for (const [channel, method] of [
    [terminalRecordsChannels.connect, "connect"],
    [filesChannels.connect, "connectFiles"],
    [conversationsChannels.connect, "connectConversations"],
  ] as const) {
    ipcMain.on(channel, (event) => {
      try {
        guard.assertWorkbench(event);
      } catch (error: unknown) {
        console.error(error);
        return;
      }
      const current = deps.getWindow();
      if (!current) return;
      void records[method]({
        contents: current.view.webContents,
        owner: current.hostDaemon,
        lifetime: current.lifetime.signal,
      });
    });
  }
  ipcMain.handle("desktop-file-open", (event, rawPath: unknown) => {
    guard.assertWorkbench(event);
    return openLocalFileInEditor(rawPath, shell);
  });
  ipcMain.handle("desktop-file-reveal", (event, rawPath: unknown) => {
    guard.assertWorkbench(event);
    return revealLocalFileInFolder(rawPath, shell);
  });
  ipcMain.handle("desktop-folder-open", (event, rawPath: unknown) => {
    guard.assertWorkbench(event);
    return openLocalFolder(rawPath, shell);
  });
  ipcMain.handle(accountChannels.state, (event) => {
    guard.assertWorkbench(event);
    return services.account.state();
  });
  ipcMain.handle(accountChannels.signIn, (event, provider?: unknown) => {
    guard.assertWorkbench(event);
    return services.account.signIn(provider);
  });
  ipcMain.handle(accountChannels.openBrowserAgain, (event) => {
    guard.assertWorkbench(event);
    return services.account.openBrowserAgain();
  });
  ipcMain.handle(accountChannels.cancel, (event) => {
    guard.assertWorkbench(event);
    services.account.cancelSignIn();
  });
  ipcMain.handle(accountChannels.signOut, (event) => {
    guard.assertWorkbench(event);
    return services.account.signOut();
  });
  ipcMain.on(accountChannels.serviceOrigin, (event) => {
    const current = deps.getWindow();
    if (
      !current ||
      event.sender !== current.view.webContents ||
      event.senderFrame !== event.sender.mainFrame
    ) {
      event.returnValue = null;
      return;
    }
    event.returnValue = services.account.service?.origin ?? null;
  });
  ipcMain.handle(accountChannels.setService, async (event, address?: unknown) => {
    guard.assertWorkbench(event);
    services.setSwitchingService(true);
    let result;
    try {
      result = await services.account.setService(address);
    } finally {
      services.setSwitchingService(false);
    }
    // Reload the workbench window when the active Service origin changes so the page receives the
    // rebuilt CSP `connect-src` header and fresh preload `service` origin without restarting Electron.
    const current = deps.getWindow();
    if (result.ok && result.changed && current) {
      const contents = current.view.webContents;
      const started = new Promise<void>((resolve) => {
        contents.once("did-start-loading", () => resolve());
        contents.once("destroyed", () => resolve());
      });
      contents.reload();
      await started;
    }
    return result;
  });
  ipcMain.handle(accountChannels.environments, (event) => {
    guard.assertWorkbench(event);
    return services.account.environments();
  });
  const removeEnvironmentSchema = z.object({
    environmentId: z.uuid(),
    generation: z.string().min(1).max(128),
  });
  ipcMain.handle(accountChannels.removeEnvironment, async (event, input: unknown) => {
    guard.assertWorkbench(event);
    const { environmentId, generation } = removeEnvironmentSchema.parse(input);
    return (await services.account.removeEnvironment(environmentId, generation)) ?? "signed_out";
  });
  // Account material needed by the renderer to open other Environments under the Account via Relay (SIGO-167):
  // Bearer never leaves the main process; only expose the discovered Relay origin, a short-lived JWT for Relay admission, and a one-time grant signed for the renderer's device public key.
  ipcMain.handle(relayChannels.origin, async (event) => {
    guard.assertWorkbench(event);
    return (await services.discoveredRelay())?.origin ?? null;
  });
  ipcMain.handle(relayChannels.credential, (event) => {
    guard.assertWorkbench(event);
    return readRelayCredential(services.account);
  });
  ipcMain.handle(relayChannels.grant, (event, environmentId: unknown, key: unknown) => {
    guard.assertWorkbench(event);
    return issueRelayGrant(services.account, environmentId, key);
  });
  const cloudRequestSchema = z.object({
    method: z.enum(["GET", "POST", "PUT", "DELETE"]),
    path: z.string().min(1),
    body: z.string().optional(),
  });
  ipcMain.handle(relayChannels.cloudRequest, (event, raw: unknown) => {
    guard.assertWorkbench(event);
    const parsed = cloudRequestSchema.safeParse(raw);
    if (!parsed.success) return undefined;
    return services.account.cloudRequest(parsed.data);
  });
  // One-time login handoff credential for "Add phone": the Account session stays in the main process (Host capability), while tickets are requested from Host daemon via API by the window.
  // Returns undefined when signed out or when this Environment is not linked to an Account.
  ipcMain.handle(accountChannels.issueAddDeviceLogin, async (event) => {
    guard.assertWorkbench(event);
    const owner = await services.account.addDeviceAccount();
    const login = owner && (await services.account.issueAddDeviceLogin());
    if (!owner || !login) return undefined;
    return {
      service: owner.service.origin,
      account: owner.name,
      ...(owner.provider && { provider: owner.provider }),
      ...login,
    };
  });
  ipcMain.handle(accountChannels.cancelAddDeviceLogin, (event, token: unknown) => {
    guard.assertWorkbench(event);
    if (typeof token !== "string") throw new Error("Invalid add-device login.");
    return services.account.cancelAddDeviceLogin(token);
  });

  const livePreviewRequestSchema = z.object({
    title: z.string().trim().min(1).max(200),
    grantToken: z.string().min(16).max(512),
    redeemUrl: z.string().url().max(2048).optional(),
  });
  ipcMain.handle("desktop-open-live-preview", async (event, raw: unknown) => {
    guard.assertWorkbench(event);
    const parsed = livePreviewRequestSchema.parse(raw);
    let redeemUrl: string;
    let allowedOrigin: string;
    let allowedPrefix: string;
    if (parsed.redeemUrl) {
      const target = new URL(parsed.redeemUrl);
      const isLoopback =
        target.protocol === "http:" &&
        (target.hostname === "127.0.0.1" || target.hostname === "localhost") &&
        target.pathname === "/preview/redeem";
      // Proxied previews are only redeemed on the Relay origin from Service discovery (ADR-0040), never another host.
      const isRelayPreview =
        !isLoopback &&
        target.origin === (await services.discoveredRelay())?.origin &&
        /^\/v1\/environments\/[^/]+\/preview\/redeem$/.test(target.pathname);
      if (!isLoopback && !isRelayPreview) {
        throw new Error("Invalid Live Preview redeem URL.");
      }
      redeemUrl = target.href;
      allowedOrigin = target.origin;
      allowedPrefix = isLoopback ? "/preview/" : target.pathname.replace(/\/redeem$/, "/");
    } else {
      const credential = readLocalCredential(services.stateDirectory);
      if (!credential) throw new Error("This computer is unavailable for Live Preview.");
      allowedOrigin = credential.origin.origin;
      allowedPrefix = "/preview/";
      redeemUrl = `${allowedOrigin}/preview/redeem?grant=${encodeURIComponent(parsed.grantToken)}`;
    }
    const previewSession = session.fromPartition(`live-preview-${randomUUID()}`, { cache: false });
    const previewWindow = new BrowserWindow({
      title: parsed.title,
      width: 1120,
      height: 760,
      webPreferences: {
        session: previewSession,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    });
    previewWindow.webContents.setWindowOpenHandler(({ url }) => {
      const target = externalLinkTarget(url);
      if (target) void shell.openExternal(target).catch(() => undefined);
      return { action: "deny" };
    });
    previewWindow.webContents.on("will-navigate", (navEvent, url) => {
      const parsedNav = URL.parse(url);
      if (!parsedNav) {
        navEvent.preventDefault();
        return;
      }
      const matchesAllowed =
        parsedNav.origin === allowedOrigin && parsedNav.pathname.startsWith(allowedPrefix);
      // Host daemon's main loopback origin redirects `/preview/redeem` to its dedicated isolated loopback preview origin.
      const matchesIsolatedLoopback =
        allowedPrefix === "/preview/" &&
        parsedNav.protocol === "http:" &&
        parsedNav.hostname === "127.0.0.1" &&
        parsedNav.pathname.startsWith("/preview/");
      if (!matchesAllowed && !matchesIsolatedLoopback) {
        navEvent.preventDefault();
      }
    });
    void previewWindow.loadURL(redeemUrl).catch((error: unknown) => {
      console.error(error);
    });
  });

  ipcMain.handle("desktop-process-log", (event) => {
    guard.assertWorkbench(event);
    return services.processLog.entries();
  });
  registerDaemonProtoIpc(deps);
  ipcMain.handle("computer-service-state", (event) => {
    guard.assertWorkbench(event);
    return services.managedHost?.computerService ?? null;
  });
  ipcMain.handle("computer-service-action", (event, raw: unknown) => {
    guard.assertWorkbench(event);
    const action = computerServiceActionSchema.safeParse(raw);
    return action.success ? (services.managedHost?.change(action.data) ?? false) : false;
  });
  ipcMain.handle(loginItemChannels.state, (event) => {
    guard.assertWorkbench(event);
    return services.loginItem.state();
  });
  ipcMain.handle(loginItemChannels.set, (event, openAtLogin: unknown) => {
    guard.assertWorkbench(event);
    return services.loginItem.set(openAtLogin);
  });
}
