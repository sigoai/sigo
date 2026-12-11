#!/usr/bin/env node
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  Access,
  issueLocalOwnerToken,
  LOCAL_TOKEN_TTL_MS,
  localWorkbenchUrl,
  readLocalCredential,
} from "@sigo/access/server";
import { formatUserCode, type DeviceCode } from "@sigo/accounts/contract";
import { chatBridgeMain } from "@sigo/conversations/server";
import { describeHostDaemonHolder } from "@sigo/environment/contract";
import {
  checkAccountLink,
  environmentName,
  loginEnvironment,
  loginEnvironmentWithToken,
  unlinkEnvironmentFromAccount,
  type AccountLinkState,
  type CoreReport,
  type LoginOutcome,
  type UnlinkOutcome,
} from "@sigo/environment/server";
import { readRelayOrigin } from "@sigo/relay/contract";

import { startHostDaemon, unlinkedNotice } from "./daemon.ts";
import { runDevicesCommand } from "./devices-command.ts";
import { readInstanceHolder } from "./instance-lock.ts";
import {
  readLoginCredential,
  readTokenFromStdin,
  reportTokenFailure,
  warnTokenExpiry,
} from "./login-command.ts";

const stateDirectory = process.env.SIGO_STATE_DIR || join(homedir(), ".sigo");

/** Output for `sigo login`; returns 0 on success, 1 otherwise. */
function reportLogin(outcome: LoginOutcome): number {
  switch (outcome.kind) {
    case "linked":
      console.log(
        `This computer is linked to account ${outcome.account.name} (${outcome.account.email}).`,
      );
      return 0;
    case "denied":
      console.error("Sign-in was denied. This computer was not linked to an account.");
      return 1;
    case "expired":
      console.error("Device code expired. Run sigo login again.");
      return 1;
    case "quota_reached":
      console.error(
        `Account ${outcome.account.name} has reached its computer limit (${outcome.quota} / ${outcome.quota}). This computer was not linked. ` +
          "Phones and browsers do not count toward the limit.",
      );
      return 1;
    case "environment_taken":
      console.error(
        outcome.reason === "key_changed"
          ? `Account ${outcome.account.name} still has an old record of this computer with a different key. ` +
              "Remove it from My computers, then run sigo login again."
          : `This computer is already linked to another account and was not moved to ${outcome.account.name}.`,
      );
      return 1;
  }
}

function showDeviceCode(code: DeviceCode, action: string): void {
  console.log(
    `Open the URL below on your phone or browser and confirm Device code ${formatUserCode(code.user_code)}${action}:`,
  );
  console.log(code.verification_uri_complete);
  console.log(`Waiting for confirmation... (expires in ${Math.round(code.expires_in / 60)} min)`);
}

function reportUnlink(outcome: UnlinkOutcome): number {
  switch (outcome.kind) {
    case "unlinked":
      console.log("This computer is unlinked.");
      return 0;
    case "wrong_account":
      console.error("Sign in with the account linked to this computer and run sigo unlink again.");
      return 1;
    case "link_changed":
      console.error(
        "This computer's account link changed. Run sigo unlink again to confirm the new link.",
      );
      return 1;
    case "denied":
      console.error("Unlinking was denied.");
      return 1;
    case "expired":
      console.error("Device code expired. Run sigo unlink again.");
      return 1;
  }
}

/** Output for `sigo status`; returns 1 when the account link could not be verified. */
function reportAccountLink(state: AccountLinkState, trustedDevices: number): number {
  switch (state.kind) {
    case "not_linked":
      console.log("This computer is not linked to an account. Run sigo login to sign in.");
      return 0;
    case "linked":
      console.log(
        `This computer is linked to an account (${state.link.service}). ${trustedDevices} trusted ${trustedDevices === 1 ? "device" : "devices"}.`,
      );
      return 0;
    case "unlinked":
      console.log(unlinkedNotice(state.link.service, trustedDevices));
      return 0;
    case "unknown":
      console.error(
        `Could not reach ${state.link.service} to check whether this computer is still linked to an account.`,
      );
      return 1;
  }
}

const coreSourceNames = {
  explicit: "HC_SOCKET",
  selected: "saved desktop selection",
  scanned: "local scan",
} as const;

/** One-line core status printed after `sigo start`; omits socket paths. */
function describeCore(report: CoreReport): string {
  const source = coreSourceNames[report.source.kind];
  if (report.state === "reachable") return `Connected to core (${source}).`;
  if (report.source.sockets.length === 0)
    return `No local core found (${source}). Will scan again on demand.`;
  return `Could not connect to core (${source}). Will retry on demand.`;
}

/** Open URL in the system default browser; failing in headless environments (e.g. over SSH) is non-fatal since the URL is already printed. */
function openInBrowser(url: URL): void {
  const [command, ...args] =
    process.platform === "darwin"
      ? ["open", url.href]
      : process.platform === "win32"
        ? ["cmd", "/c", "start", "", url.href]
        : ["xdg-open", url.href];
  if (!command) return;
  const child = spawn(command, args, { stdio: "ignore", detached: true });
  child.on("error", () => undefined);
  child.unref();
}

/** `sigo open`: reads local credentials, signs a single-use token, prints it, and opens the Local workbench in a browser. */
async function openLocalWorkbench(printOnly: boolean): Promise<number> {
  const holder = await readInstanceHolder(stateDirectory);
  const credential = holder && readLocalCredential(stateDirectory);
  if (!credential) {
    console.error(
      "Computer service is not running. Run sigo start (or open the desktop app) before running sigo open.",
    );
    return 1;
  }
  const url = localWorkbenchUrl(credential, issueLocalOwnerToken(credential));
  console.log(`Local workbench (open within ${LOCAL_TOKEN_TTL_MS / 60_000} min; single-use link):`);
  console.log(url.href);
  if (!printOnly) openInBrowser(url);
  return 0;
}

/** `sigo login`: Device code by default, or a Personal access token from `--token`, stdin, or `SIGO_TOKEN`. */
async function runLogin(args: readonly string[]): Promise<number> {
  const credential = readLoginCredential(args, process.env.SIGO_TOKEN || undefined);
  if (credential.kind === "usage_error") {
    console.error(`${credential.message}\n\n${usage}`);
    return 1;
  }
  const token = credential.kind === "stdin" ? await readTokenFromStdin() : undefined;
  if (credential.kind === "stdin" && !token) {
    console.error("No token on stdin. Pipe a personal access token into sigo login --token.");
    return 1;
  }
  const service = readRelayOrigin(process.env.SIGO_SERVICE_ORIGIN);
  if (!service) throw new Error("Set SIGO_SERVICE_ORIGIN to the Sigo service origin.");
  const name = environmentName();
  if (credential.kind === "device_code")
    return reportLogin(
      await loginEnvironment({
        service,
        stateDirectory,
        name,
        onCode: (code) => showDeviceCode(code, ""),
      }),
    );
  const outcome = await loginEnvironmentWithToken({
    service,
    token: credential.kind === "token" ? credential.token : (token ?? ""),
    stateDirectory,
    name,
  });
  if (
    outcome.kind === "invalid_token" ||
    outcome.kind === "token_rejected" ||
    outcome.kind === "rate_limited"
  )
    return reportTokenFailure(outcome);
  if (outcome.kind === "linked") warnTokenExpiry(outcome.tokenExpiresAt);
  return reportLogin(outcome);
}

const usage = `Usage: sigo <command>

  sigo login               Link this computer to a Sigo account (requires SIGO_SERVICE_ORIGIN)
  sigo login --token [tok] Link with a personal access token instead of a Device code (no value: read stdin; or set SIGO_TOKEN)
  sigo unlink              Unlink this computer from its Sigo account
  sigo start               Start the computer service in the foreground, print the local workbench URL, and connect to the account's relay
  sigo open [--print]      Open the local workbench in a browser (--print prints the URL only)
  sigo status              Show account link status and whether the computer service is running
  sigo devices [subcmd]    List, confirm, revoke, restore, or approve devices accessing this computer
  sigo chat agy            Run Antigravity in this terminal with Sigo Chat (the create menu starts it)
  sigo help                Show this help message

core discovery order: HC_SOCKET -> saved desktop selection -> local scan; state directory: SIGO_STATE_DIR (default ~/.sigo).`;

const command = process.argv[2];
if (command === "help" || command === "--help" || command === "-h") {
  console.log(usage);
} else if (command === undefined) {
  // Do not treat no-argument invocation as start: mistyped service flags should fail and exit instead of silently starting a Host daemon.
  console.error(usage);
  process.exitCode = 1;
} else if (command === "login") {
  process.exitCode = await runLogin(process.argv.slice(3));
} else if (command === "unlink") {
  const outcome = await unlinkEnvironmentFromAccount({
    stateDirectory,
    onCode: (code) => showDeviceCode(code, " to unlink this computer"),
  });
  process.exitCode = reportUnlink(outcome);
} else if (command === "status") {
  const state = await checkAccountLink(stateDirectory);
  const access = new Access(stateDirectory);
  try {
    process.exitCode = reportAccountLink(state, access.trustedDeviceIds().length);
  } finally {
    access.close();
  }
  const holder = await readInstanceHolder(stateDirectory);
  console.log(
    holder
      ? `Computer service is running: ${describeHostDaemonHolder(holder).detail}.`
      : "Computer service is not running.",
  );
} else if (command === "open") {
  process.exitCode = await openLocalWorkbench(process.argv.slice(3).includes("--print"));
} else if (command === "devices") {
  process.exitCode = runDevicesCommand(stateDirectory, process.argv.slice(3));
} else if (command === "chat") {
  process.exit(await chatBridgeMain(process.argv.slice(3), join(stateDirectory, "chat-bridges")));
} else if (command === "start") {
  // Resolve core in order: HC_SOCKET -> saved selection -> local scan, matching desktop;
  // SIGO_CORE_SOCKETS appends extra sockets after HC_SOCKET for multi-core mode, requiring HC_SOCKET to be set.
  const additionalSockets: unknown = JSON.parse(process.env.SIGO_CORE_SOCKETS || "[]");
  if (
    !Array.isArray(additionalSockets) ||
    !additionalSockets.every((path): path is string => typeof path === "string" && isAbsolute(path))
  )
    throw new Error("SIGO_CORE_SOCKETS must be a JSON array of absolute socket paths.");
  const socketPath = process.env.HC_SOCKET;
  if (socketPath && !isAbsolute(socketPath)) throw new Error("HC_SOCKET must be absolute.");
  if (additionalSockets.length && !socketPath)
    throw new Error("Set HC_SOCKET when using SIGO_CORE_SOCKETS.");
  const coreSockets =
    socketPath && additionalSockets.length ? [socketPath, ...additionalSockets] : undefined;

  // Local loopback port for Local workbench page, APIs, and Relay tunnel; defaults to OS-assigned.
  const port = Number(process.env.SIGO_PORT || 0);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid SIGO_PORT.");
  // Snooze duration in milliseconds (default 1 hour); shortened only to observe scheduled re-pushes during acceptance.
  const snooze = process.env.SIGO_INBOX_SNOOZE_MS;
  const inboxSnoozeMs = snooze ? Number(snooze) : undefined;
  if (inboxSnoozeMs !== undefined && !(Number.isInteger(inboxSnoozeMs) && inboxSnoozeMs > 0))
    throw new Error("Invalid SIGO_INBOX_SNOOZE_MS.");
  const result = await startHostDaemon({
    host: "cli",
    stateDirectory,
    // The create menu's Antigravity runs this same CLI as `sigo chat agy`.
    chatBridgeCommand: [process.execPath, fileURLToPath(import.meta.url), "chat"],
    ...(coreSockets && { coreSockets }),
    port,
    ...(process.env.SIGO_EXPO_PUSH_ORIGIN && {
      pushOrigin: process.env.SIGO_EXPO_PUSH_ORIGIN,
    }),
    ...(process.env.SIGO_EXPO_ACCESS_TOKEN && {
      pushAccessToken: process.env.SIGO_EXPO_ACCESS_TOKEN,
    }),
    ...(inboxSnoozeMs !== undefined && { inboxSnoozeMs }),
  });
  if (result.kind === "already_running") {
    console.error(
      `Computer service is already running on this computer: ${describeHostDaemonHolder(result.holder).detail}. Stop it first before starting.`,
    );
    process.exitCode = 1;
  } else {
    const { hostDaemon } = result;
    // Exit directly after stop() closes storage and releases the lock so a stalled relay close frame
    // cannot keep the process alive; process exit closes the TCP socket and marks the computer offline.
    const stop = () => void hostDaemon.stop().then(() => process.exit());
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
    console.log(
      `Local workbench (open within ${LOCAL_TOKEN_TTL_MS / 60_000} min; use sigo open later to reopen):`,
    );
    console.log(hostDaemon.localWorkbenchUrl().href);
    console.log(describeCore(await hostDaemon.core()));
  }
} else {
  console.error(`Unknown command: ${command}\n\n${usage}`);
  process.exitCode = 1;
}
