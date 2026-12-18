import { ipcMain } from "electron";

import { serializeDaemonState } from "./daemon-connection-state.ts";
import { daemonStateChannels } from "./main-constants.ts";
import type { DesktopIpcDeps } from "./main-ipc.ts";
import type { DaemonStatusResponse } from "./unix-daemon-connection.ts";

function serializeDaemonDescriptor(descriptor: DaemonStatusResponse["daemon"]) {
  if (!descriptor) return undefined;
  return {
    environmentId: descriptor.environmentId,
    appVersion: descriptor.appVersion,
    protocolVersions: descriptor.protocolVersions,
    features: descriptor.features,
    pid: descriptor.pid,
    startedAtMs: descriptor.startedAtMs,
    host: descriptor.host,
  };
}

function serializeDegraded(degraded: DaemonStatusResponse["degraded"]) {
  return degraded.map((item) => ({
    module: item.module,
    code: item.code,
    message: item.message,
    recoveryAction: item.recoveryAction,
  }));
}

function ipcSignal(deps: DesktopIpcDeps): AbortSignal {
  const current = deps.getWindow();
  return current
    ? AbortSignal.any([current.lifetime.signal, AbortSignal.timeout(10_000)])
    : AbortSignal.timeout(10_000);
}

/**
 * Registers main-process IPC handlers that bridge renderer `hello`, `status`, and `diagnostics`
 * calls onto Desktop's shared Unix socket mux (ADR-0072).
 */
export function registerDaemonProtoIpc(deps: DesktopIpcDeps): void {
  const { services, guard } = deps;

  ipcMain.handle(daemonStateChannels.state, (event) => {
    guard.assertWorkbench(event);
    return serializeDaemonState(services.unixConnection.state);
  });

  ipcMain.handle("desktop-daemon-hello", async (event) => {
    guard.assertWorkbench(event);
    const result = await services.unixConnection.hello(ipcSignal(deps));
    return {
      protocolVersion: result.raw.protocolVersion,
      appVersion: result.raw.appVersion,
      features: result.raw.features,
      daemon: serializeDaemonDescriptor(result.raw.daemon),
      degraded: serializeDegraded(result.raw.degraded),
    };
  });

  ipcMain.handle("desktop-daemon-status", async (event) => {
    guard.assertWorkbench(event);
    const status = await services.unixConnection.status(ipcSignal(deps));
    return {
      daemon: serializeDaemonDescriptor(status.daemon),
      linkState: status.linkState,
      serviceOrigin: status.serviceOrigin,
      trustedDevices: status.trustedDevices,
      workbenchOrigin: status.workbenchOrigin,
      degraded: serializeDegraded(status.degraded),
    };
  });

  ipcMain.handle("desktop-daemon-diagnostics", async (event) => {
    guard.assertWorkbench(event);
    const diag = await services.unixConnection.diagnostics(ipcSignal(deps));
    return {
      daemon: serializeDaemonDescriptor(diag.daemon),
      core: diag.core ? { state: diag.core.state, source: diag.core.source } : undefined,
      relay: diag.relay,
      degraded: serializeDegraded(diag.degraded),
    };
  });
}
