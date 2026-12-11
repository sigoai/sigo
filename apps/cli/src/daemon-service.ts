import type { CliContext } from "./context.ts";
import { daemonRegistration, hasDefinition, withRegistrationLock } from "./daemon-registration.ts";
import { CliFailure } from "./output.ts";
import { bootstrapRuntime, currentRuntime, verifyRuntimeSignature } from "./runtime-store.ts";
import { serviceLogs, serviceManager, writeDefinition } from "./service-manager.ts";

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
      if (action === "install") {
        if (!installed) {
          const bootstrap = process.env.SIGO_DAEMON_BOOTSTRAP;
          const compiled = context.runtime.compiledExecutable;
          const desktopTeam =
            process.platform === "darwin" && bootstrap && /^[A-Z0-9]{10}$/.test(bootstrap)
              ? bootstrap
              : undefined;
          if (compiled && (desktopTeam || (process.platform === "linux" && bootstrap === "1"))) {
            await verifyRuntimeSignature(compiled, desktopTeam);
            await bootstrapRuntime(registration.home, compiled);
          }
          const executable = await currentRuntime(registration.home);
          await verifyRuntimeSignature(executable, desktopTeam);
          await writeDefinition(registration, executable);
        }
        await manager.install();
        return;
      }
      if (action === "uninstall") {
        const current = await manager.status();
        if (current.state !== "not_installed") await manager.uninstall();
        return;
      }
      if (!installed)
        throw new CliFailure(
          "failed",
          "The Host daemon service is not installed.",
          "sigo daemon install",
        );
      await manager[action]();
    });
  }

  const status = await manager.status();
  await output.result({ type: "daemon_service", ...identity, ...status }, messages[status.state]);
}
