import { environmentHello, type HostDaemonDiagnostics } from "@sigo/environment/contract";
import { EnvironmentUpdateRequired } from "@sigo/environment/protocol-session";
import { readNativeDaemonStatus } from "@sigo/host-daemon/protocol-client";

import type { DoctorCheck } from "./contract.ts";
import { fail, pass, skip } from "./doctor-check.ts";
import {
  install,
  logs,
  permissionsCheck,
  start,
  timeoutMs,
  update,
} from "./doctor-service-checks.ts";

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
      "The Host daemon could not confirm its Relay connection state. Check the Host daemon logs.",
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

export async function nativeChecks(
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
