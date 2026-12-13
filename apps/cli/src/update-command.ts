import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { environmentHello, type HostDaemonHolder } from "@sigo/environment/contract";
import { EnvironmentUpdateRequired } from "@sigo/environment/protocol-session";
import { readInstanceHolder } from "@sigo/host-daemon/instance-lock";
import { readNativeDaemonVersion } from "@sigo/host-daemon/protocol-client";

import { installCommandShim } from "./command-shim.ts";
import type { CliContext } from "./context.ts";
import { refreshInactiveDaemonDefinition } from "./daemon-service.ts";
import { CliFailure } from "./output.ts";
import { compareRuntimeVersions, runtimeVersionSchema } from "./runtime-manifest.ts";
import { verifyRuntimeSignature } from "./runtime-store.ts";
import {
  installBundledRuntime,
  installRuntimeRelease,
  RuntimeConfirmationUnavailable,
} from "./runtime-update.ts";

const next = "sigo update";

function sameDaemon(left: HostDaemonHolder, right: HostDaemonHolder): boolean {
  return left.pid === right.pid && left.startedAt === right.startedAt && left.host === right.host;
}

async function confirmActivation(
  context: Pick<CliContext, "stateDirectory" | "runtime">,
  holder: HostDaemonHolder,
  version: string,
) {
  const deadline = AbortSignal.timeout(30_000);
  while (!deadline.aborted) {
    const status = await readNativeDaemonVersion(
      context.stateDirectory,
      environmentHello(context.runtime.release?.version ?? "0.0.0"),
      AbortSignal.any([deadline, AbortSignal.timeout(1000)]),
    ).catch(() => undefined);
    if (status?.appVersion === version && sameDaemon(holder, status.holder)) return;
    // A crashed or restarted daemon will select the new current release when it starts.
    const live =
      status?.holder ??
      (await readInstanceHolder(context.stateDirectory, { waitForHolder: false }));
    if (!live || !sameDaemon(holder, live)) throw new RuntimeConfirmationUnavailable();
    await delay(125, undefined, { signal: deadline }).catch(() => undefined);
  }
  throw new Error("The Host daemon did not activate the signed release.");
}

async function liveCliHolder(stateDirectory: string) {
  const observed = await readInstanceHolder(stateDirectory);
  return observed?.host === "cli" ? observed : undefined;
}

/** Use the local upgrade path for a trusted caller. Remote authorization belongs to the caller. */
export async function updateLocalRuntime(context: Pick<CliContext, "stateDirectory" | "runtime">) {
  const release = context.runtime.release;
  if (!release?.key)
    throw new CliFailure(
      "failed",
      "This Sigo build has no release signing key.",
      "Use an official Sigo installer.",
    );
  const holder = await liveCliHolder(context.stateDirectory);
  try {
    const result = await installRuntimeRelease({
      home: homedir(),
      key: release.key,
      origin: new URL(release.origin),
      minimumVersion: release.version,
      verifyPlatform: verifyRuntimeSignature,
      ...(holder && { confirm: (version: string) => confirmActivation(context, holder, version) }),
      ...(context.runtime.compiledExecutable && {
        bundledExecutable: context.runtime.compiledExecutable,
      }),
    });
    return result;
  } catch (error) {
    throw new CliFailure(
      "failed",
      error instanceof Error ? error.message : "Could not verify the Sigo release.",
      next,
    );
  }
}

export async function updateOlderLocalDaemon(context: CliContext) {
  const release = context.runtime.release;
  if (!release?.key) return;
  const observed = await readInstanceHolder(context.stateDirectory);
  if (observed?.host !== "cli") return;
  let version: string | undefined;
  try {
    const status = await readNativeDaemonVersion(
      context.stateDirectory,
      environmentHello(release.version),
      AbortSignal.timeout(1000),
    );
    if (!sameDaemon(observed, status.holder)) return;
    version = status.appVersion;
  } catch (error) {
    if (!(error instanceof EnvironmentUpdateRequired) || error.action !== "update_daemon") return;
    version = error.daemonVersion;
    if (!version) {
      context.output.progress("Updating the Host daemon.");
      await updateLocalRuntime(context);
      return;
    }
  }
  const parsed = runtimeVersionSchema.safeParse(version);
  if (!parsed.success || compareRuntimeVersions(parsed.data, release.version) >= 0) return;
  context.output.progress("Updating the Host daemon.");
  await updateLocalRuntime(context);
}

async function bootstrapLocalRuntime(context: CliContext) {
  const { compiledExecutable, release } = context.runtime;
  if (!compiledExecutable || !release)
    throw new CliFailure(
      "failed",
      "This Sigo installer has no bundled runtime.",
      "Use an official Sigo installer.",
    );
  try {
    // A distribution channel authenticates this executable before starting it.
    await verifyRuntimeSignature(compiledExecutable);
    const holder = await liveCliHolder(context.stateDirectory);
    return await installBundledRuntime({
      home: homedir(),
      executable: compiledExecutable,
      version: release.version,
      verifyPlatform: verifyRuntimeSignature,
      ...(holder && { confirm: (version: string) => confirmActivation(context, holder, version) }),
    });
  } catch (error) {
    throw new CliFailure(
      "failed",
      error instanceof Error ? error.message : "Could not install the bundled runtime.",
      next,
    );
  }
}

export async function updateCommand(
  context: CliContext,
  flags: { bootstrap: boolean; installCommand: boolean; binDir: string | undefined },
) {
  if (flags.binDir && !flags.installCommand)
    throw new CliFailure("usage", "--bin-dir requires --install-command.", next);
  const shim = context.runtime.release?.shim;
  if (flags.installCommand && !shim)
    throw new CliFailure(
      "failed",
      "This Sigo build has no installable command.",
      "Use an official Sigo installer.",
    );
  const result = flags.bootstrap
    ? await bootstrapLocalRuntime(context)
    : await updateLocalRuntime(context);
  if (!flags.bootstrap && !result.active && shim) {
    try {
      await refreshInactiveDaemonDefinition(context.stateDirectory, shim);
    } catch {
      context.output.progress(
        "Could not refresh the registered service. Use sigo daemon start to check it.",
      );
    }
  }
  let commandPath: string | undefined;
  if (flags.installCommand && shim) {
    try {
      commandPath = await installCommandShim(
        shim,
        flags.binDir ?? join(homedir(), ".local", "bin"),
      );
    } catch (error) {
      throw new CliFailure(
        "failed",
        error instanceof Error ? error.message : "Could not install the Sigo command.",
        "Choose an unused directory with sigo update --install-command --bin-dir.",
      );
    }
  }
  const message = result.active
    ? `Sigo ${result.version} is active.`
    : `Sigo ${result.version} is ready for the next Host daemon start.`;
  await context.output.result(
    { type: "runtime_update", ...result, ...(commandPath && { commandPath }) },
    commandPath ? `${message}\nCommand installed at ${commandPath}.` : message,
  );
}
