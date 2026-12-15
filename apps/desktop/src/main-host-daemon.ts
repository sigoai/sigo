import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { app } from "electron";

import { changeComputerService, computerServicePreferences } from "./computer-service.ts";
import { findServingHostDaemon } from "./host-daemon-client.ts";
import { installHostDaemon } from "./install-host-daemon.ts";
import type { LoginItem } from "./login-item.ts";
import { ManagedHostDaemon } from "./managed-host-daemon.ts";
import { officialService } from "./official-service.ts";
import { DesktopUnixDaemonConnection } from "./unix-daemon-connection.ts";
import { UnixHostDaemon } from "./unix-host-daemon.ts";

export interface CreateDesktopHostDaemonOptions {
  readonly stateDirectory: string;
  readonly isDev: boolean;
  readonly restartDelayMs: number | undefined;
  readonly loginItem: LoginItem;
  readonly onHostDaemonChange: () => void;
  readonly notifyLoginItemChanged: () => void;
}

export interface DesktopHostDaemonBundle {
  readonly bundledRuntime: string;
  readonly hasBundledRuntime: boolean;
  readonly unixConnection: DesktopUnixDaemonConnection;
  readonly unixHost: UnixHostDaemon | undefined;
  readonly managedHost: ManagedHostDaemon | undefined;
  readonly hostDaemon: ManagedHostDaemon | UnixHostDaemon;
}

/**
 * Selects and constructs the active Desktop Host daemon controller over the Rust daemon Unix socket:
 * - Packaged or `SIGO_DESKTOP_DAEMON_MODE=external`: `ManagedHostDaemon` managing the OS service.
 * - Unpackaged foreground / dev mode: `UnixHostDaemon` over the Rust daemon's Unix domain socket.
 */
export async function createDesktopHostDaemon(
  options: CreateDesktopHostDaemonOptions,
): Promise<DesktopHostDaemonBundle> {
  const { stateDirectory, isDev, restartDelayMs, loginItem } = options;
  const bundledRuntime = join(process.resourcesPath, "host-daemon", "sigo");
  // Windows and unpackaged builds retain their foreground lifecycle. Unsigned macOS
  // preview packages omit the runtime and exercise the same baseline.
  const hasBundledRuntime =
    app.isPackaged && process.platform !== "win32" && existsSync(bundledRuntime);
  const attachToForeground =
    !isDev && !app.isPackaged && process.env.SIGO_DESKTOP_DAEMON_MODE === "external";
  const managed = hasBundledRuntime || attachToForeground;
  const installedRuntime = join(
    process.env.SIGO_RUNTIME_DIR || join(homedir(), ".sigo-host", "runtime"),
    "current",
    "sigo",
  );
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
    findServingHostDaemon(stateDirectory, signal, app.getVersion());
  const readHolder = () =>
    findServingHostDaemon(stateDirectory, AbortSignal.timeout(1_500), app.getVersion());

  const unixConnection = new DesktopUnixDaemonConnection({
    stateDirectory,
    appVersion: app.getVersion(),
  });
  const foregroundProtoExecutable =
    !managed && !isDev
      ? [process.env.SIGO_HOST_DAEMON_BIN, process.env.SIGO_TEST_CLI].find(
          (candidate): candidate is string => Boolean(candidate && existsSync(candidate)),
        )
      : undefined;
  const unixHost = !managed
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
  const hostDaemon = managedHost ?? unixHost!;
  return {
    bundledRuntime,
    hasBundledRuntime,
    unixConnection,
    unixHost,
    managedHost,
    hostDaemon,
  };
}
