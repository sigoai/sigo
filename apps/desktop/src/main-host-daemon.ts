import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { readInstanceHolder } from "@sigo/host-daemon/instance-lock";
import { app } from "electron";

import { changeComputerService, computerServicePreferences } from "./computer-service.ts";
import type { DaemonProtocol } from "./daemon-protocol.ts";
import { findServingHostDaemon } from "./host-daemon-client.ts";
import { HostDaemonManager } from "./host-daemon-manager.ts";
import { installHostDaemon } from "./install-host-daemon.ts";
import type { LoginItem } from "./login-item.ts";
import { ManagedHostDaemon } from "./managed-host-daemon.ts";
import { officialService } from "./official-service.ts";
import type { DesktopProcessLog } from "./process-log.ts";
import { DesktopUnixDaemonConnection } from "./unix-daemon-connection.ts";
import { UnixHostDaemon } from "./unix-host-daemon.ts";

export interface CreateDesktopHostDaemonOptions {
  readonly protocolMode: DaemonProtocol;
  readonly stateDirectory: string;
  readonly isDev: boolean;
  readonly restartDelayMs: number | undefined;
  readonly loginItem: LoginItem;
  readonly processLog: DesktopProcessLog;
  readonly onHostDaemonChange: () => void;
  readonly notifyLoginItemChanged: () => void;
}

export interface DesktopHostDaemonBundle {
  readonly bundledRuntime: string;
  readonly hasBundledRuntime: boolean;
  readonly unixConnection: DesktopUnixDaemonConnection | undefined;
  readonly unixHost: UnixHostDaemon | undefined;
  readonly managedHost: ManagedHostDaemon | undefined;
  readonly legacy: HostDaemonManager | undefined;
  readonly hostDaemon: ManagedHostDaemon | HostDaemonManager | UnixHostDaemon;
}

/**
 * Selects and constructs the active Desktop Host daemon controller:
 * - Packaged or `SIGO_DESKTOP_DAEMON_MODE=external`: `ManagedHostDaemon` managing the OS service.
 * - Unpackaged `proto` mode: `UnixHostDaemon` over the Rust daemon's Unix domain socket.
 * - Default unpackaged `orpc` mode: legacy in-process Electron utility `HostDaemonManager`.
 */
export async function createDesktopHostDaemon(
  options: CreateDesktopHostDaemonOptions,
): Promise<DesktopHostDaemonBundle> {
  const { protocolMode, stateDirectory, isDev, restartDelayMs, loginItem, processLog } = options;
  const isProto = protocolMode === "proto";
  const bundledRuntime = join(process.resourcesPath, "host-daemon", "sigo");
  // Windows and unpackaged builds retain their existing foreground lifecycle. Unsigned macOS
  // preview packages omit the runtime and exercise the same baseline.
  const hasBundledRuntime =
    app.isPackaged && process.platform !== "win32" && existsSync(bundledRuntime);
  const attachToForeground =
    !isDev && !app.isPackaged && process.env.SIGO_DESKTOP_DAEMON_MODE === "external";
  const managed = hasBundledRuntime || attachToForeground;
  const protoInstalledRuntime = join(
    process.env.SIGO_RUNTIME_DIR || join(homedir(), ".sigo-host", "runtime"),
    "current",
    "sigo",
  );
  const legacyInstalledRuntime = join(homedir(), ".sigo", "runtime", "current", "sigo");
  const installedRuntime =
    isProto && existsSync(protoInstalledRuntime) ? protoInstalledRuntime : legacyInstalledRuntime;
  const controlExecutable = hasBundledRuntime
    ? bundledRuntime
    : attachToForeground && existsSync(installedRuntime)
      ? installedRuntime
      : undefined;
  const computerPreferences = controlExecutable
    ? await computerServicePreferences(app.getPath("userData"), stateDirectory)
    : undefined;
  const installManagedService = (signal: AbortSignal) =>
    hasBundledRuntime
      ? installHostDaemon({
          executable: bundledRuntime,
          stateDirectory,
          service: officialService(),
          signal,
        })
      : Promise.resolve();
  const probe = (signal: AbortSignal) =>
    findServingHostDaemon(stateDirectory, signal, app.getVersion(), protocolMode);
  const readHolder = () =>
    isProto
      ? findServingHostDaemon(stateDirectory, AbortSignal.timeout(1_500), app.getVersion(), "proto")
      : readInstanceHolder(stateDirectory);

  const unixConnection = isProto
    ? new DesktopUnixDaemonConnection({ stateDirectory, appVersion: app.getVersion() })
    : undefined;
  const foregroundProtoExecutable =
    isProto && !managed && !isDev
      ? [process.env.SIGO_HOST_DAEMON_BIN, process.env.SIGO_TEST_CLI].find(
          (candidate): candidate is string => Boolean(candidate && existsSync(candidate)),
        )
      : undefined;
  const unixHost =
    unixConnection && !managed
      ? new UnixHostDaemon({
          connection: unixConnection,
          onChange: options.onHostDaemonChange,
          probe,
          ...(foregroundProtoExecutable && {
            spawnDaemon: {
              executable: foregroundProtoExecutable,
              stateDirectory,
              ...(restartDelayMs !== undefined && { restartDelayMs }),
            },
          }),
        })
      : undefined;
  const legacy =
    isProto || managed
      ? undefined
      : new HostDaemonManager(fileURLToPath(new URL("./host-daemon-process.js", import.meta.url)), {
          appVersion: app.getVersion(),
          onStateChange: options.onHostDaemonChange,
          onDiagnostic: (event) => processLog.recordHostDaemon(event),
          probe,
          ...(restartDelayMs !== undefined && { restartDelayMs }),
        });
  const managedHost = managed
    ? new ManagedHostDaemon({
        probe,
        readHolder,
        install: installManagedService,
        onChange: options.onHostDaemonChange,
        ...(controlExecutable &&
          computerPreferences && {
            controls: {
              ...computerPreferences,
              async command(action, signal) {
                if (action === "uninstall") {
                  loginItem.set(false);
                  options.notifyLoginItemChanged();
                }
                await changeComputerService({
                  executable: controlExecutable,
                  stateDirectory,
                  service: officialService(),
                  action,
                  signal,
                });
              },
              ...(!hasBundledRuntime && {
                start: (signal) =>
                  changeComputerService({
                    executable: controlExecutable,
                    stateDirectory,
                    service: officialService(),
                    action: "start",
                    signal,
                  }),
              }),
            },
          }),
      })
    : undefined;
  const hostDaemon = managedHost ?? unixHost ?? legacy!;
  return {
    bundledRuntime,
    hasBundledRuntime,
    unixConnection,
    unixHost,
    managedHost,
    legacy,
    hostDaemon,
  };
}
