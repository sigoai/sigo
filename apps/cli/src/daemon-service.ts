import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { installCommandShim } from "./command-shim.ts";
import type { CliContext } from "./context.ts";
import {
  daemonRegistration,
  hasDefinition,
  withRegistrationLock,
  type DaemonRegistration,
} from "./daemon-registration.ts";
import { CliFailure } from "./output.ts";
import { currentRuntime, runtimeStore, verifyRuntimeSignature } from "./runtime-store.ts";
import {
  ensureInteractiveDefinition,
  hasVersionedDefinition,
  serviceLogs,
  serviceManager,
  writeDefinition,
} from "./service-manager.ts";

export type DaemonAction =
  | "install"
  | "uninstall"
  | "start"
  | "stop"
  | "restart"
  | "status"
  | "logs";

const messages = {
  not_installed: "The Host daemon service is not installed. Use sigo daemon install.",
  stopped: "The Host daemon service is stopped. Use sigo daemon start.",
  starting: "The Host daemon service is starting.",
  running: "The Host daemon service is running.",
  stopping: "The Host daemon service is stopping.",
  failed: "The Host daemon service failed. Use sigo daemon logs.",
};

function installDaemonLauncher(registration: DaemonRegistration, shim: string) {
  return installCommandShim(shim, join(runtimeStore(registration.home), "daemon"));
}

/** Refresh the boot definition after the updater selects a signed runtime without a live holder. */
export async function refreshInactiveDaemonDefinition(
  stateDirectory: string,
  shim: string,
): Promise<void> {
  const registration = await daemonRegistration(stateDirectory);
  if (!(await hasDefinition(registration))) return;
  await withRegistrationLock(registration, async () => {
    if (!(await hasDefinition(registration))) return;
    await ensureInteractiveDefinition(registration);
    if (!(await hasVersionedDefinition(registration))) return;
    const launcher = await installDaemonLauncher(registration, shim);
    await writeDefinition(registration, launcher);
    await serviceManager(registration).reloadDefinition?.();
  });
}

export async function manageDaemon(context: CliContext, action: DaemonAction): Promise<void> {
  const { output, stateDirectory } = context;
  const registration = await daemonRegistration(stateDirectory);
  const manager = serviceManager(registration);
  const identity = { manager: registration.manager, label: registration.label };
  if (action === "logs") {
    const text = await serviceLogs(registration);
    await output.result(
      { type: "daemon_logs", ...identity, text },
      text || "No recent logs.",
      true,
    );
    return;
  }

  if (action !== "status") {
    await withRegistrationLock(registration, async () => {
      const installed = await hasDefinition(registration);
      if (action === "uninstall") {
        const current = await manager.status();
        if (current.state !== "not_installed") await manager.uninstall();
        return;
      }
      if (!installed && action !== "install")
        throw new CliFailure(
          "failed",
          "The Host daemon service is not installed.",
          "sigo daemon install",
        );
      if (action === "stop") return manager.stop();
      if (installed) await ensureInteractiveDefinition(registration);

      let migrate = false;
      if (installed && (await hasVersionedDefinition(registration))) {
        const { state } = await manager.status();
        migrate = action === "restart" || state === "stopped" || state === "failed";
      }
      if (!installed || migrate) {
        const executable = await currentRuntime(registration.home);
        await verifyRuntimeSignature(executable);
        const shim =
          context.runtime.release?.shim ??
          (await readFile(new URL("../shim/sigo", import.meta.url), "utf8"));
        const launcher = await installDaemonLauncher(registration, shim);
        if (migrate) await manager.stop();
        await writeDefinition(registration, launcher);
        if (action === "restart") {
          await manager.reloadDefinition?.();
          return manager.start();
        }
      }
      if (installed && action !== "install") await manager.reloadDefinition?.();
      await manager[action]();
    });
  }

  const status = await manager.status();
  await output.result({ type: "daemon_service", ...identity, ...status }, messages[status.state]);
}
