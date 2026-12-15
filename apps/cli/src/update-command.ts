import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { readLocalCredential } from "@sigo/access/server";
import { environmentHello, type HostDaemonHolder } from "@sigo/environment/contract";
import { EnvironmentUpdateRequired } from "@sigo/environment/protocol-session";
import { DEFAULT_UPGRADE_DRAIN_MS } from "@sigo/host-daemon/daemon";
import { readInstanceHolder } from "@sigo/host-daemon/instance-lock";
import { readNativeDaemonVersion } from "@sigo/host-daemon/protocol-client";

import { installCommandShim } from "./command-shim.ts";
import type { CliContext } from "./context.ts";
import { daemonRegistration, hasDefinition, withRegistrationLock } from "./daemon-registration.ts";
import { refreshInactiveDaemonDefinition } from "./daemon-service.ts";
import { CliFailure } from "./output.ts";
import {
  activateWithFullRestart,
  spawnDetachedRuntimeCutover,
  swapSymlink,
} from "./runtime-cutover.ts";
import { compareRuntimeVersions, runtimeVersionSchema } from "./runtime-manifest.ts";
import {
  createCandidateMigrationRunner,
  rehearseStoreMigrationsOnCopy,
} from "./runtime-migration-rehearsal.ts";
import { currentRuntime, verifyRuntimeSignature } from "./runtime-store.ts";
import {
  installBundledRuntime,
  installRuntimeRelease,
  withRuntimeStore,
} from "./runtime-update.ts";
import { ensureInteractiveDefinition, serviceManager } from "./service-manager.ts";

const next = "sigo update";
const VERSION_LINK_PATTERN = /^versions\/[A-Za-z0-9][A-Za-z0-9.+_-]*$/;

function sameDaemon(left: HostDaemonHolder, right: HostDaemonHolder): boolean {
  return left.pid === right.pid && left.startedAt === right.startedAt && left.host === right.host;
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") return false;
    return true;
  }
}

async function stopProcessGracefully(pid: number, timeoutMs: number): Promise<void> {
  if (!processAlive(pid)) return;
  try {
    process.kill(pid, "SIGTERM");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") return;
    throw error;
  }
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!processAlive(pid)) return;
    await delay(50);
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Process exited just before SIGKILL.
  }
  const killDeadline = Date.now() + 2_000;
  while (Date.now() < killDeadline) {
    if (!processAlive(pid)) return;
    await delay(50);
  }
}

async function waitForDaemonVersion(
  context: Pick<CliContext, "stateDirectory" | "runtime">,
  version: string,
  timeoutMs = 30_000,
  earlyAbort?: AbortSignal,
): Promise<void> {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const deadline = earlyAbort ? AbortSignal.any([timeoutSignal, earlyAbort]) : timeoutSignal;
  while (!deadline.aborted) {
    const status = await readNativeDaemonVersion(
      context.stateDirectory,
      environmentHello(context.runtime.release?.version ?? "0.0.0"),
      AbortSignal.any([deadline, AbortSignal.timeout(1000)]),
    ).catch(() => undefined);
    if (status?.appVersion === version) return;
    await delay(100, undefined, { signal: deadline }).catch(() => undefined);
  }
  throw new Error(`The restarted Host daemon did not activate Sigo ${version}.`);
}

async function managedRestartActivator(
  context: Pick<CliContext, "stateDirectory" | "runtime">,
): Promise<((version: string) => Promise<void>) | undefined> {
  try {
    const registration = await daemonRegistration(context.stateDirectory);
    if (!(await hasDefinition(registration))) return undefined;
    const manager = serviceManager(registration);
    const current = await manager.status();
    if (current.state !== "running") return undefined;
    return async (version: string) => {
      // The restart registers the service again, so it picks up the refreshed definition. A failed
      // refresh only keeps the earlier scheduling priority and must not fail the update.
      await withRegistrationLock(registration, () =>
        ensureInteractiveDefinition(registration),
      ).catch(() => undefined);
      await manager.restart();
      await waitForDaemonVersion(context, version, 30_000);
    };
  } catch {
    // Non-managed or unsupported service manager environments use standalone full-restart handoff.
    return undefined;
  }
}

function standaloneRestartActivator(
  context: Pick<CliContext, "stateDirectory" | "runtime">,
  holder: HostDaemonHolder,
  env: NodeJS.ProcessEnv = process.env,
): (version: string) => Promise<void> {
  const previousPort = readLocalCredential(context.stateDirectory)?.origin.port;
  let lastKnownPid: number | undefined = holder.pid;

  return async (version: string) => {
    const liveHolder = await readInstanceHolder(context.stateDirectory, { waitForHolder: false });
    const pidToStop = liveHolder?.pid ?? lastKnownPid;
    if (pidToStop !== undefined && pidToStop !== process.pid) {
      await stopProcessGracefully(pidToStop, DEFAULT_UPGRADE_DRAIN_MS + 7_000);
    }
    const executable = await currentRuntime(homedir());
    const child = spawn(executable, ["daemon", "run"], {
      detached: true,
      stdio: "ignore",
      env: {
        ...env,
        SIGO_STATE_DIR: context.stateDirectory,
        ...(previousPort && { SIGO_PORT: previousPort }),
      },
    });
    const earlyExit = new AbortController();
    child.once("exit", () => earlyExit.abort());
    child.once("error", () => earlyExit.abort());
    child.unref();
    lastKnownPid = child.pid;
    await waitForDaemonVersion(context, version, 20_000, earlyExit.signal);
  };
}

async function resolveRestartActivator(
  context: Pick<CliContext, "stateDirectory" | "runtime">,
  holder: HostDaemonHolder,
  env: NodeJS.ProcessEnv = process.env,
): Promise<(version: string) => Promise<void>> {
  return (
    (await managedRestartActivator(context)) ?? standaloneRestartActivator(context, holder, env)
  );
}

async function liveCliHolder(stateDirectory: string) {
  const observed = await readInstanceHolder(stateDirectory);
  return observed?.host === "cli" ? observed : undefined;
}

function rehearseWithCandidate(
  context: Pick<CliContext, "stateDirectory"> & Partial<Pick<CliContext, "output">>,
  candidateExecutable: string,
) {
  return rehearseStoreMigrationsOnCopy({
    stateDirectory: context.stateDirectory,
    ...(context.output && { onProgress: (msg) => context.output?.progress(msg) }),
    runCandidateMigration: createCandidateMigrationRunner(candidateExecutable),
  });
}

/** Use the local upgrade path for a trusted caller. Remote authorization belongs to the caller. */
export async function updateLocalRuntime(
  context: Pick<CliContext, "stateDirectory" | "runtime"> & Partial<Pick<CliContext, "output">>,
) {
  const release = context.runtime.release;
  if (!release?.key)
    throw new CliFailure(
      "failed",
      "This Sigo build has no release signing key.",
      "Use an official Sigo installer.",
    );
  const holder = await liveCliHolder(context.stateDirectory);
  const restartAndConfirm = holder ? await resolveRestartActivator(context, holder) : undefined;
  try {
    return await installRuntimeRelease({
      home: homedir(),
      key: release.key,
      origin: new URL(release.origin),
      minimumVersion: release.version,
      verifyPlatform: verifyRuntimeSignature,
      rehearse: (candidateExecutable) => rehearseWithCandidate(context, candidateExecutable),
      ...(restartAndConfirm && { restartAndConfirm }),
      ...(context.runtime.compiledExecutable && {
        bundledExecutable: context.runtime.compiledExecutable,
      }),
    });
  } catch (error) {
    throw new CliFailure(
      "failed",
      error instanceof Error ? error.message : "Could not verify the Sigo release.",
      next,
    );
  }
}

/**
 * Remote daemon-initiated update (ADR-0067): downloads, verifies signature/digest/codesign, and
 * rehearses candidate store migrations on a copy BEFORE returning or spawning the detached
 * full-restart cutover helper.
 */
export async function updateRemoteRuntime(
  context: Pick<CliContext, "stateDirectory" | "runtime"> & Partial<Pick<CliContext, "output">>,
  env: NodeJS.ProcessEnv = process.env,
) {
  const release = context.runtime.release;
  if (!release?.key)
    throw new CliFailure(
      "failed",
      "This Sigo build has no release signing key.",
      "Use an official Sigo installer.",
    );
  const helperExecutable = context.runtime.compiledExecutable;
  if (!helperExecutable) return updateLocalRuntime(context);
  try {
    return await installRuntimeRelease({
      home: homedir(),
      key: release.key,
      origin: new URL(release.origin),
      minimumVersion: release.version,
      verifyPlatform: verifyRuntimeSignature,
      rehearse: (candidateExecutable) => rehearseWithCandidate(context, candidateExecutable),
      handoffCutover: (handoff) => {
        spawnDetachedRuntimeCutover(helperExecutable, handoff.version, handoff.previous, env);
      },
      bundledExecutable: helperExecutable,
    });
  } catch (error) {
    throw new CliFailure(
      "failed",
      error instanceof Error ? error.message : "Could not verify the Sigo release.",
      next,
    );
  }
}

/** Execute the detached full-restart cutover phase spawned by `updateRemoteRuntime`. */
export async function runInternalRuntimeCutover(
  args: readonly string[],
  context: Pick<CliContext, "stateDirectory" | "runtime">,
): Promise<void> {
  const version = runtimeVersionSchema.parse(args[0]);
  const previous = args[1];
  if (previous !== undefined && !VERSION_LINK_PATTERN.test(previous)) {
    throw new Error("Invalid previous runtime link for cutover.");
  }
  const target = join("versions", version);
  await withRuntimeStore(homedir(), async (root, _versions, scratch) => {
    const holder = await liveCliHolder(context.stateDirectory);
    if (!holder) {
      await swapSymlink(scratch, target, join(root, "current"));
      return;
    }
    const restartAndConfirm = await resolveRestartActivator(context, holder, process.env);
    await activateWithFullRestart({
      root,
      scratch,
      target,
      previous,
      restartAndConfirm,
    });
  });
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
    const restartAndConfirm = holder ? await resolveRestartActivator(context, holder) : undefined;
    return await installBundledRuntime({
      home: homedir(),
      executable: compiledExecutable,
      version: release.version,
      verifyPlatform: verifyRuntimeSignature,
      rehearse: (candidateExecutable) => rehearseWithCandidate(context, candidateExecutable),
      ...(restartAndConfirm && { restartAndConfirm }),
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
