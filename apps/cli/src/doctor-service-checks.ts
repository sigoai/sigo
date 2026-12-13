import { homedir } from "node:os";
import { basename, dirname } from "node:path";

import {
  inspectNativeDaemonSocket,
  UnsafeNativeSocket,
} from "@sigo/host-daemon/protocol-client";
import { readStartupHealth } from "@sigo/host-daemon/startup-health";

import type { DoctorCheck } from "./contract.ts";
import { daemonRegistration, missing } from "./daemon-registration.ts";
import { fail, pass, skip } from "./doctor-check.ts";
import { compareRuntimeVersions, runtimeVersionSchema } from "./runtime-manifest.ts";
import { currentRuntime } from "./runtime-store.ts";
import { serviceManager, systemdLinger } from "./service-manager.ts";

export const timeoutMs = 1500;
export const install = "sigo daemon install";
export const start = "sigo daemon start";
export const logs = "sigo daemon logs";
export const update = "sigo update";
export const doctorAgain = "sigo doctor";

export async function runtimeCheck(release: string | undefined): Promise<DoctorCheck> {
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

export function startupCheck(directory: string): DoctorCheck {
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

export async function registrationCheck(directory: string): Promise<DoctorCheck> {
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

export function permissionsCheck(directory: string, startCommand: string): DoctorCheck {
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

export async function lingerCheck(): Promise<DoctorCheck | undefined> {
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
