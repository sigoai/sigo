import { once } from "node:events";
import { homedir } from "node:os";
import { isAbsolute } from "node:path";

import { LOCAL_TOKEN_TTL_MS } from "@sigo/access/server";
import { describeHostDaemonHolder, type CoreReport } from "@sigo/environment/contract";
import { startHostDaemon } from "@sigo/host-daemon/daemon";
import { z } from "zod";

import cli from "../package.json" with { type: "json" };
import type { CliContext } from "./context.ts";
import { CliFailure } from "./output.ts";
import { selectedRuntime } from "./runtime-store.ts";
import { updateLocalRuntime } from "./update-command.ts";

const next = "sigo daemon run";
const socketPaths = z.array(z.string().refine(isAbsolute));

function readSockets(): readonly string[] | undefined {
  const socket = process.env.HC_SOCKET;
  let additional: unknown;
  try {
    additional = JSON.parse(process.env.SIGO_CORE_SOCKETS || "[]");
  } catch {
    throw new CliFailure(
      "usage",
      "SIGO_CORE_SOCKETS must be a JSON array of absolute socket paths.",
      next,
    );
  }
  const sockets = socketPaths.safeParse(additional);
  if (!sockets.success)
    throw new CliFailure(
      "usage",
      "SIGO_CORE_SOCKETS must be a JSON array of absolute socket paths.",
      next,
    );
  if (socket && !isAbsolute(socket))
    throw new CliFailure("usage", "HC_SOCKET must be absolute.", next);
  if (sockets.data.length && !socket)
    throw new CliFailure("usage", "Set HC_SOCKET when using SIGO_CORE_SOCKETS.", next);
  return socket && sockets.data.length ? [socket, ...sockets.data] : undefined;
}

function describeCore(report: CoreReport): string {
  const names = {
    explicit: "HC_SOCKET",
    selected: "saved desktop selection",
    scanned: "local scan",
  };
  const source = names[report.source.kind];
  if (report.state === "reachable") return `Connected to core (${source}).`;
  if (report.source.sockets.length === 0)
    return `No local core found (${source}). Will scan again on demand.`;
  return `Could not connect to core (${source}). Will retry on demand.`;
}

export async function foreground(context: CliContext): Promise<void> {
  const { output, runtime, stateDirectory } = context;
  const coreSockets = readSockets();
  const port = Number(process.env.SIGO_PORT || 0);
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new CliFailure("usage", "Invalid SIGO_PORT. Use a port between 0 and 65535.", next);
  const snooze = process.env.SIGO_INBOX_SNOOZE_MS;
  const inboxSnoozeMs = snooze ? Number(snooze) : undefined;
  if (inboxSnoozeMs !== undefined && !(Number.isInteger(inboxSnoozeMs) && inboxSnoozeMs > 0))
    throw new CliFailure("usage", "Invalid SIGO_INBOX_SNOOZE_MS. Use a positive integer.", next);

  const shutdown = new AbortController();
  const stopping = once(shutdown.signal, "abort");
  const requestStop = () => shutdown.abort();

  process.on("SIGTERM", requestStop);
  process.on("SIGINT", requestStop);
  let workbench: Awaited<ReturnType<NonNullable<typeof runtime.stageWorkbench>>> | undefined;
  try {
    workbench = await runtime.stageWorkbench?.();
    if (shutdown.signal.aborted) return;
    const result = await startHostDaemon({
      host: "cli",
      ...(runtime.compiledExecutable && {
        workers: {
          executable: runtime.compiledExecutable,
          replica: true,
          currentExecutable: () => selectedRuntime(homedir()).catch(() => undefined),
          watchCurrent: Boolean(runtime.release?.key) || process.env.SIGO_DAEMON_MANAGED === "1",
        },
      }),
      adoptDesktopState: process.env.SIGO_DAEMON_MANAGED === "1",
      appVersion: runtime.release?.version ?? cli.version,
      allowRemoteWrites: (process.env.SIGO_ALLOW_REMOTE_WRITES ?? "1") === "1",
      ...(runtime.release?.key && { updateRuntime: () => updateLocalRuntime(context) }),
      stateDirectory,
      chatBridgeCommand: runtime.chatCommand,
      ...(runtime.openBotStore && { openBotStore: runtime.openBotStore }),
      ...(workbench && { webAssets: workbench.directory }),
      ...(coreSockets && { coreSockets }),
      port,
      ...(process.env.SIGO_EXPO_PUSH_ORIGIN && { pushOrigin: process.env.SIGO_EXPO_PUSH_ORIGIN }),
      ...(process.env.SIGO_EXPO_ACCESS_TOKEN && {
        pushAccessToken: process.env.SIGO_EXPO_ACCESS_TOKEN,
      }),
      ...(inboxSnoozeMs !== undefined && { inboxSnoozeMs }),
      ...(output.json && { log: (message) => output.progress(message) }),
    }).catch((error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error);
      throw new CliFailure("failed", `Could not start the Computer service. ${reason}`, next);
    });
    if (result.kind === "already_running")
      throw new CliFailure(
        "failed",
        `Computer service is already running on this computer: ${describeHostDaemonHolder(result.holder).detail}. Stop it first before starting.`,
        "sigo status",
      );

    const { hostDaemon } = result;
    const upgrade = () => {
      void hostDaemon.upgradeWorkers?.().catch((error: unknown) => output.progress(String(error)));
    };
    process.on("SIGHUP", upgrade);
    const reportReady = async () => {
      if (shutdown.signal.aborted) return;
      if (process.env.SIGO_DAEMON_MANAGED === "1") {
        output.progress(describeCore(await hostDaemon.core()));
        return;
      }
      const url = hostDaemon.localWorkbenchUrl();
      if (!output.json)
        process.stdout.write(
          `Local workbench (open within ${LOCAL_TOKEN_TTL_MS / 60_000} min; use sigo open later to reopen):\n${url.href}\n`,
        );
      const core = await hostDaemon.core();
      if (!shutdown.signal.aborted)
        await output.result(
          { type: "daemon_ready", origin: url.origin, workbenchUrl: url.href, core },
          describeCore(core),
        );
    };
    try {
      await Promise.race([stopping, reportReady().then(() => stopping)]);
    } finally {
      process.off("SIGHUP", upgrade);
      await hostDaemon.stop();
    }
  } finally {
    process.off("SIGTERM", requestStop);
    process.off("SIGINT", requestStop);
    await workbench?.dispose();
  }
  // A peer can still leave a socket open after the daemon releases the lock and closes its stores.
  process.exit(0);
}
