import { homedir } from "node:os";
import { basename, dirname } from "node:path";

import { environmentHello, type HostDaemonDiagnostics } from "@sigo/environment/contract";
import { EnvironmentUpdateRequired } from "@sigo/environment/protocol-session";
import {
  inspectNativeDaemonSocket,
  readNativeDaemonStatus,
  UnsafeNativeSocket,
} from "@sigo/host-daemon/protocol-client";
import { readStartupHealth } from "@sigo/host-daemon/startup-health";

import cli from "../package.json" with { type: "json" };
import { exitCodes } from "./codes.ts";
import type { CliContext } from "./context.ts";
import type { DoctorCheck } from "./contract.ts";
import { daemonRegistration, missing } from "./daemon-registration.ts";
import { accountChecks } from "./doctor-account.ts";
import { fail, pass, skip } from "./doctor-check.ts";
import { compareRuntimeVersions, runtimeVersionSchema } from "./runtime-manifest.ts";
import { currentRuntime } from "./runtime-store.ts";
import { serviceManager, systemdLinger } from "./service-manager.ts";

const timeoutMs = 1500;
const install = "sigo daemon install";
const start = "sigo daemon start";
const logs = "sigo daemon logs";
const update = "sigo update";
const doctorAgain = "sigo doctor";

const labels: Record<DoctorCheck["id"], string> = {
  daemon_registration: "Service registration",
  daemon: "Host daemon",
  core: "herdr-core",
  relay: "Relay",
  account: "Account sign-in",
  link: "Computer link",
  permissions: "Socket permissions",
  version: "Protocol and version",
  linger: "Linux linger",
  runtime: "Runtime selection",
  startup: "Service startup",
};

async function runtimeCheck(release: string | undefined): Promise<DoctorCheck> {
  const id = "runtime";
  if (!release)
    return skip(id, "development_build", "This Sigo build does not use the runtime store.", update);
  let selected: string;
  try {
    selected = basename(dirname(await currentRuntime(homedir())));
  } catch {
    return fail(id, "runtime_unavailable", "No usable Sigo runtime is selected.", update);
  }
  const parsed = runtimeVersionSchema.safeParse(selected);
  if (!parsed.success)
    return fail(
      id,
      "runtime_unavailable",
      "The selected Sigo runtime has no valid version.",
      update,
    );
  if (compareRuntimeVersions(parsed.data, release) < 0)
    return fail(
      id,
      "runtime_outdated",
      `The Host daemon runs Sigo ${parsed.data}, older than this CLI (${release}).`,
      update,
    );
  return pass(id, "runtime_current", `The Host daemon runs Sigo ${parsed.data}.`);
}

function startupCheck(directory: string): DoctorCheck {
  const id = "startup";
  let health: ReturnType<typeof readStartupHealth>;
  try {
    health = readStartupHealth(directory);
  } catch {
    return fail(id, "startup_unreadable", "The startup record could not be read.", logs);
  }
  if (!health)
    return skip(id, "no_record", "No managed Host daemon start has been recorded.", start);
  if (health.outcome === "serving")
    return pass(id, "serving", `Sigo ${health.version} started successfully.`);
  const since = new Date(health.firstFailureAt).toISOString();
  return fail(
    id,
    "startup_failing",
    `Sigo ${health.version} failed to start ${health.consecutiveFailures} times since ${since}: ${health.message}`,
    logs,
  );
}

async function registrationCheck(directory: string): Promise<DoctorCheck> {
  const id = "daemon_registration";
  try {
    const registration = await daemonRegistration(directory);
    const status = await serviceManager(registration).status(timeoutMs);
    if (!status.installed)
      return fail(id, "not_registered", "The Host daemon has no registered user service.", install);
    if (status.state === "running")
      return pass(id, "registered_running", "The registered user service is running.");
    if (status.state === "failed")
      return fail(
        id,
        "service_failed",
        "The registered user service failed. Inspect its recent logs before restarting it.",
        logs,
      );
    if (status.state === "starting")
      return fail(
        id,
        "service_starting",
        "The registered user service is starting. Give it a moment and retry.",
        doctorAgain,
      );
    if (status.state === "stopping")
      return fail(
        id,
        "service_stopping",
        "The registered user service is stopping. Wait for it to stop before starting it again.",
        start,
      );
    return fail(id, "service_stopped", "The registered user service is stopped.", start);
  } catch {
    return process.platform === "linux"
      ? fail(
          id,
          "registration_unverified",
          "Could not check registration. Verify your systemd user session and Service configuration.",
          "systemctl --user status",
        )
      : fail(
          id,
          "registration_unverified",
          "Could not check registration. Run from the macOS desktop session and verify your Service configuration.",
          'launchctl print "gui/$(id -u)"',
        );
  }
}

function permissionsCheck(directory: string, startCommand: string): DoctorCheck {
  const id = "permissions";
  try {
    inspectNativeDaemonSocket(directory);
    return pass(id, "private_socket", "The native socket and its directory are owner-only.");
  } catch (error) {
    if (missing(error))
      return skip(
        id,
        "socket_missing",
        "The Host daemon has no native socket to check.",
        startCommand,
      );
    if (error instanceof UnsafeNativeSocket) {
      const path = error.path; // Native paths contain only the OS user ID and a hexadecimal state directory hash.
      if (error.reason === "mode")
        return fail(
          id,
          "unsafe_mode",
          "The socket or its directory lacks the required private permissions.",
          `chmod ${error.mode} '${path}'`,
        );
      if (error.reason === "owner")
        return fail(
          id,
          "wrong_owner",
          "The socket or its directory belongs to another user. Verify its owner before restoring ownership.",
          `ls -ld '${path}'`,
        );
      return fail(
        id,
        "unexpected_file",
        "An unexpected filesystem entry blocks the native socket. Inspect it and move it aside before starting the daemon.",
        `ls -ld '${path}'`,
      );
    }
    return fail(
      id,
      "socket_unreadable",
      "Could not inspect the native socket. Check access to the state and temporary directories.",
      logs,
    );
  }
}

function coreCheck(core: HostDaemonDiagnostics["core"], managed: boolean): DoctorCheck {
  if (core.state === "reachable")
    return pass("core", "reachable", "The Host daemon can reach herdr-core.");
  if (core.state === "not_found")
    return fail(
      "core",
      "not_found",
      "The Host daemon found no herdr-core socket. Start herdr-core or configure the daemon to use an existing socket.",
      "hc server start",
    );
  if (core.state === "unknown")
    return fail(
      "core",
      "core_unverified",
      "The Host daemon could not resolve its core configuration.",
      logs,
    );
  if (core.source === "explicit")
    return fail(
      "core",
      "unreachable",
      managed
        ? "The Host daemon could not connect to its configured HC_SOCKET. Correct its configuration and restart the service."
        : "The Host daemon could not connect to its configured HC_SOCKET. Stop the foreground daemon and start it with a working socket.",
      managed ? "sigo daemon restart" : "sigo daemon run",
    );
  if (core.source === "selected")
    return fail(
      "core",
      "unreachable",
      "The saved core is unreachable. Open the local workbench and select a running core.",
      "sigo open",
    );
  return fail(
    "core",
    "unreachable",
    "Discovered herdr-core sockets did not respond. Check or start herdr-core.",
    "hc server start",
  );
}

function relayCheck(relay: HostDaemonDiagnostics["relay"]): DoctorCheck {
  if (relay === "connected")
    return pass("relay", "connected", "The Host daemon has an authenticated Relay connection.");
  if (relay === "unknown")
    return fail(
      "relay",
      "relay_unverified",
      "The Relay worker could not confirm its connection state. Check the Host daemon logs.",
      logs,
    );
  if (relay === "unconfigured")
    return fail(
      "relay",
      "unconfigured",
      "The Host daemon has no Service configured for Relay. Link this computer to an account.",
      "sigo computer link",
    );
  return fail(
    "relay",
    "disconnected",
    "The Host daemon is not connected to Relay. Check its logs for Service discovery or network failures.",
    logs,
  );
}

async function nativeChecks(
  directory: string,
  registration: DoctorCheck,
  cliVersion: string,
): Promise<[DoctorCheck, DoctorCheck, DoctorCheck, DoctorCheck, DoctorCheck]> {
  const startCommand =
    registration.code === "service_stopped"
      ? start
      : registration.code === "registered_running"
        ? "sigo daemon restart"
        : registration.code === "service_failed"
          ? logs
          : install;
  const permissions = permissionsCheck(directory, startCommand);
  const unavailable = (
    daemon: DoctorCheck,
    version: DoctorCheck,
  ): ReturnType<typeof unavailableChecks> =>
    unavailableChecks(daemon, version, permissions, startCommand);
  if (permissions.status !== "pass")
    return unavailable(
      permissions.status === "fail"
        ? skip(
            "daemon",
            "blocked_by_permissions",
            "Could not contact the Host daemon until socket access is repaired.",
            permissions.next,
          )
        : fail(
            "daemon",
            "not_running",
            "The Host daemon is not available on its native socket.",
            startCommand,
          ),
      skip(
        "version",
        "daemon_unavailable",
        "Could not negotiate with the Host daemon.",
        permissions.next,
      ),
    );

  try {
    const status = await readNativeDaemonStatus(
      directory,
      environmentHello(cliVersion),
      AbortSignal.timeout(timeoutMs),
      { diagnostics: true },
    );
    const daemon = pass("daemon", "running", "The Host daemon responded on its native socket.");
    const version =
      status.appVersion === cliVersion
        ? pass(
            "version",
            "compatible",
            `CLI and Host daemon builds match with protocol ${status.protocolVersion}.`,
          )
        : fail(
            "version",
            "version_mismatch",
            `Protocol ${status.protocolVersion} works, but the CLI and Host daemon builds differ.`,
            update,
          );
    const health = status.diagnostics;
    if (!health) {
      const next = health === null ? logs : update;
      const code = health === null ? "diagnostics_unavailable" : "diagnostics_unsupported";
      const message =
        health === null
          ? "The Host daemon did not return health information."
          : "The Host daemon build does not offer health diagnostics.";
      return [
        daemon,
        fail("core", code, message, next),
        fail("relay", code, message, next),
        permissions,
        version,
      ];
    }
    return [
      daemon,
      coreCheck(health.core, registration.code === "registered_running"),
      relayCheck(health.relay),
      permissions,
      version,
    ];
  } catch (error) {
    if (error instanceof EnvironmentUpdateRequired)
      return unavailable(
        pass("daemon", "running", "The Host daemon responded to its native handshake."),
        fail(
          "version",
          error.action,
          error.action === "update_client"
            ? "Update the CLI to negotiate with the Host daemon."
            : "Update the Host daemon to negotiate with the CLI.",
          update,
        ),
      );
    return unavailable(
      fail(
        "daemon",
        "unresponsive",
        "The native socket did not return a valid Host daemon status. Inspect the logs before restarting.",
        logs,
      ),
      skip("version", "daemon_unavailable", "Could not negotiate with the Host daemon.", logs),
    );
  }
}

function unavailableChecks(
  daemon: DoctorCheck,
  version: DoctorCheck,
  permissions: DoctorCheck,
  startCommand: string,
): [DoctorCheck, DoctorCheck, DoctorCheck, DoctorCheck, DoctorCheck] {
  const next =
    version.status === "fail"
      ? version.next
      : daemon.status === "pass"
        ? startCommand
        : daemon.next;
  return [
    daemon,
    skip(
      "core",
      "daemon_unavailable",
      "Core reachability could not be checked through the Host daemon.",
      next,
    ),
    skip(
      "relay",
      "daemon_unavailable",
      "The Host daemon's Relay connection could not be checked.",
      next,
    ),
    permissions,
    version,
  ];
}

async function lingerCheck(): Promise<DoctorCheck | undefined> {
  if (process.platform !== "linux" || !process.getuid) return;
  const uid = process.getuid();
  const enabled = await systemdLinger(uid, timeoutMs).catch(() => undefined);
  if (enabled === true)
    return pass(
      "linger",
      "enabled",
      "systemd can keep the Host daemon running after you sign out.",
    );
  if (enabled === false)
    return fail(
      "linger",
      "disabled",
      "systemd may stop the Host daemon when you sign out. Enable linger for this user.",
      `loginctl enable-linger ${uid}`,
    );
  return fail(
    "linger",
    "unverified",
    "Could not read linger from systemd-logind. Check that it is running and can see your user session.",
    `loginctl show-user ${uid} --property=Linger`,
  );
}

export async function doctor(
  context: CliContext,
  { offline }: { offline: boolean },
): Promise<void> {
  const registration = registrationCheck(context.stateDirectory);
  const [[account, link], [daemon, core, relay, permissions, version], linger, registered] =
    await Promise.all([
      accountChecks(context, offline),
      registration.then((check) =>
        nativeChecks(
          context.stateDirectory,
          check,
          context.runtime.release?.version ?? cli.version,
        ),
      ),
      lingerCheck(),
      registration,
    ]);
  const runtime = await runtimeCheck(context.runtime.release?.version);
  const startup = startupCheck(context.stateDirectory);
  const checks = [
    registered,
    runtime,
    startup,
    daemon,
    core,
    relay,
    account,
    link,
    permissions,
    version,
    ...(linger ? [linger] : []),
  ];
  const text = checks
    .map(
      (check) =>
        `${check.status.toUpperCase()}  ${labels[check.id]}  ${check.message}` +
        (check.status === "pass" ? "" : `\n      ${check.next}`),
    )
    .join("\n");
  await context.output.result({ type: "doctor", checks }, text);
  if (checks.some((check) => check.status === "fail")) context.process.exitCode = exitCodes.failed;
}
