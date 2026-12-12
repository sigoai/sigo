import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

import {
  readTrustedDeviceCount,
  issueLocalOwnerToken,
  LOCAL_TOKEN_TTL_MS,
  localWorkbenchUrl,
  readLocalCredential,
} from "@sigo/access/server";
import { describeHostDaemonHolder, environmentHello } from "@sigo/environment/contract";
import { EnvironmentUpdateRequired } from "@sigo/environment/protocol-session";
import {
  checkAccountLink,
  readAccountLinkSnapshot,
  type AccountLinkState,
} from "@sigo/environment/server";
import { cachedAgentsSchema, localAgentCacheFile, readCliCache } from "@sigo/host-daemon/cli-cache";
import { readInstanceHolder } from "@sigo/host-daemon/instance-lock";
import { unlinkedNotice } from "@sigo/host-daemon/notices";

import cli from "../package.json" with { type: "json" };
import type { CliContext } from "./context.ts";
import { CliFailure } from "./output.ts";
import { referenceControlCharacters } from "./reference-grammar.ts";

function localLink(directory: string): AccountLinkState {
  const link = readAccountLinkSnapshot(directory)?.link;
  if (!link) return { kind: "not_linked" };
  if (link.unlinkedAt) return { kind: "unlinked", link: { ...link, unlinkedAt: link.unlinkedAt } };
  return { kind: "linked", link };
}

async function localStatus(context: CliContext, live: boolean): Promise<void> {
  const { stateDirectory, output } = context;
  let holder = (await readInstanceHolder(stateDirectory, { waitForHolder: live })) ?? null;
  if (live && holder) {
    try {
      const { readNativeDaemonStatus } = await import("@sigo/host-daemon/protocol-client");
      holder = await readNativeDaemonStatus(
        stateDirectory,
        environmentHello(context.runtime.release?.version ?? cli.version),
        AbortSignal.timeout(1500),
      );
    } catch (error: unknown) {
      if (error instanceof EnvironmentUpdateRequired)
        throw new CliFailure(
          "failed",
          error.message,
          error.action === "update_client"
            ? "Install the latest Sigo CLI."
            : "Update Sigo on this computer and restart the Computer service.",
        );
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        throw new CliFailure(
          "failed",
          "The running Computer service does not support this Sigo CLI. Update the Computer service.",
          "Update Sigo on this computer and restart the Computer service.",
        );
      throw new CliFailure(
        "computer_offline",
        "Could not reach the Computer service.",
        "Check the Computer service and retry sigo status.",
      );
    }
  }
  const state: AccountLinkState = live
    ? existsSync(join(stateDirectory, "environment.sqlite"))
      ? await checkAccountLink(stateDirectory)
      : { kind: "not_linked" }
    : localLink(stateDirectory);
  const trustedDevices = readTrustedDeviceCount(stateDirectory);
  const service = state.kind === "not_linked" ? null : state.link.service;
  const data = { holder, link: state.kind, service, trustedDevices };
  const daemonText = holder
    ? `Computer service is running: ${describeHostDaemonHolder(holder).detail}.`
    : "Computer service is not running.";
  const accountText =
    state.kind === "not_linked"
      ? "This computer is not linked to an account. Run sigo computer link to link your account."
      : state.kind === "unlinked"
        ? unlinkedNotice(state.link.service, trustedDevices)
        : `This computer is linked to an account (${state.link.service}). ${trustedDevices} trusted ${trustedDevices === 1 ? "device" : "devices"}.`;
  if (state.kind === "unknown") {
    if (!output.json) process.stdout.write(`${daemonText}\n`);
    throw new CliFailure(
      "failed",
      `Could not reach ${state.link.service} to check whether this computer is still linked to an account.`,
      "sigo status",
    );
  }
  if (live) {
    await output.result({ type: "status", ...data }, `${accountText}\n${daemonText}`);
    return;
  }
  const snapshot = readCliCache(stateDirectory, localAgentCacheFile, cachedAgentsSchema);
  const linkTime =
    state.kind === "linked" || state.kind === "unlinked"
      ? (state.link.unlinkedAt ?? state.link.linkedAt).getTime()
      : null;
  const timestamp = snapshot?.observedAt ?? linkTime;
  const cacheUpdatedAt = timestamp === null ? null : new Date(timestamp).toISOString();
  const cacheAgeMs = timestamp === null ? null : Math.max(0, Date.now() - timestamp);
  const needsYou = snapshot?.agents.filter((agent) => agent.needsYou).map((agent) => agent.name);
  const displayed = needsYou
    ?.slice(0, 5)
    .map(
      (name) =>
        "  " + Array.from(name.replaceAll(referenceControlCharacters, " ")).slice(0, 64).join(""),
    );
  const agentLines = !needsYou
    ? ["No cached Agent state."]
    : needsYou.length
      ? [
          "Needs you (" + needsYou.length + ")",
          ...(displayed ?? []),
          ...(needsYou.length > 5 ? ["  See sigo inbox for more."] : []),
        ]
      : ["No agents need you in the cached Inbox."];
  await output.result(
    { type: "overview", ...data, cacheAgeMs, cacheUpdatedAt, needsYou: needsYou ?? null },
    [
      accountText,
      daemonText,
      cacheUpdatedAt === null
        ? "No cached update yet."
        : "Cached " + (snapshot ? "Inbox" : "account link") + " updated " + cacheUpdatedAt + ".",
      "",
      ...agentLines,
      "",
      "sigo inbox   sigo status   sigo daemon run   sigo open   sigo --help",
    ].join("\n"),
  );
}

export async function status(context: CliContext): Promise<void> {
  if (context.runtime.release?.key)
    await (await import("./update-command.ts")).updateOlderLocalDaemon(context);
  await localStatus(context, true);
}

export async function overview(context: CliContext): Promise<void> {
  await localStatus(context, false);
}

export function openInBrowser(url: URL): void {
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

export async function readLocalWorkbenchUrl(
  stateDirectory: string,
  { owner = true }: { owner?: boolean } = {},
): Promise<URL> {
  const holder = await readInstanceHolder(stateDirectory);
  const credential = holder && readLocalCredential(stateDirectory);
  if (!credential)
    throw new CliFailure("computer_offline", "Computer service is not running.", "sigo daemon run");
  return owner
    ? localWorkbenchUrl(credential, issueLocalOwnerToken(credential))
    : credential.origin;
}

export async function open(context: CliContext, { print }: { print: boolean }): Promise<void> {
  const { stateDirectory, output } = context;
  if (context.runtime.release?.key)
    await (await import("./update-command.ts")).updateOlderLocalDaemon(context);
  const url = await readLocalWorkbenchUrl(stateDirectory);
  await output.result(
    { type: "open", url: url.href },
    `Local workbench (open within ${LOCAL_TOKEN_TTL_MS / 60_000} min; single-use link):\n${url.href}`,
  );
  if (!print) openInBrowser(url);
}
