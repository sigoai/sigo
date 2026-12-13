import { setTimeout as delay } from "node:timers/promises";

import {
  CloudRequestError,
  fetchCloudEnvironmentStatus,
  wakeCloudEnvironment,
} from "@sigo/cloud-environments/client";
import type { CliWorkbenchCatalog } from "@sigo/host-daemon/protocol-client";

import {
  LocalRemoteComputerUnavailable,
  RemoteComputerAccessUnconfirmed,
  requireRemoteRouting,
  type ComputerCatalog,
} from "./computers.ts";
import type { CliContext } from "./context.ts";
import { CliFailure } from "./output.ts";

const readinessWaitMs = 30_000;
const probeWaitMs = 2_000;
const retryIntervalMs = 1_250;

export function cloudTerminalTimeout() {
  return new CliFailure(
    "cloud_wake_failed",
    "The selected Terminal did not become ready after the Cloud wake request.",
    "Check the Computer's connection and the Terminal reference with sigo terminal list, then retry attach.",
  );
}

function quotaFailure() {
  return new CliFailure(
    "cloud_wake_failed",
    "The account has used its daily Cloud runtime.",
    "Check your Cloud plan or retry attach after the daily allowance resets.",
  );
}

function unavailable(error: unknown): error is CliFailure {
  return (
    error instanceof RemoteComputerAccessUnconfirmed ||
    (error instanceof CliFailure &&
      error.error.code === "computer_offline" &&
      !(error instanceof LocalRemoteComputerUnavailable))
  );
}

function progress(context: CliContext, state: "waking" | "waiting_for_terminal", message: string) {
  context.output.progress(message);
  if (context.output.json)
    context.output.record({ schemaVersion: 1, type: "terminal_attach_status", state, message });
}

export async function prepareCloudAttachment(
  context: CliContext,
  account: ComputerCatalog,
  entry: ComputerCatalog["entries"][number],
  read: (signal?: AbortSignal, requireTerminal?: boolean) => Promise<CliWorkbenchCatalog>,
  cancellation: AbortSignal,
): Promise<{ catalog: CliWorkbenchCatalog; deadline?: AbortSignal }> {
  const initial = entry.computer.online
    ? AbortSignal.any([cancellation, AbortSignal.timeout(16_000)])
    : undefined;
  const original = await read(initial).catch((error: unknown) => {
    if (!unavailable(error)) throw error;
    return error;
  });
  if (!(original instanceof Error)) return { catalog: original };
  cancellation.throwIfAborted();
  const { id } = entry.computer;
  const options = { serviceOrigin: account.service.origin, bearerToken: account.credential.bearer };
  const deadline = AbortSignal.timeout(readinessWaitMs);
  const lifetime = AbortSignal.any([cancellation, deadline]);
  const probe = () => AbortSignal.any([lifetime, AbortSignal.timeout(probeWaitMs)]);
  const verifyStatus = async () => {
    const status = await fetchCloudEnvironmentStatus(options, id, probe());
    if (status.environmentId !== id) throw new Error("Unexpected Cloud Computer status.");
    return status;
  };
  let status = await verifyStatus().catch((error: unknown) => {
    if (error instanceof CloudRequestError && error.status === 404) return;
    cancellation.throwIfAborted();
    throw new CliFailure(
      "cloud_wake_failed",
      "Could not check the selected Cloud Computer with the Service.",
      "Check your Service connection and account with sigo whoami, then retry attach.",
    );
  });
  if (!status) throw original;
  const { generation } = requireRemoteRouting(account, entry);

  try {
    if (!entry.computer.online) {
      // Negotiate remote access with the originating daemon before spending Cloud runtime.
      const alreadyReady = await read(probe(), true).catch((error: unknown) => {
        if (!unavailable(error)) throw error;
      });
      if (alreadyReady) return { catalog: alreadyReady };
    }
    if (status.state === "hibernated") {
      progress(context, "waking", "Waking Cloud Computer...");
      const wake = await wakeCloudEnvironment(options, id, "terminal_attach", {
        signal: lifetime,
        linkGeneration: generation,
      });
      if (!wake.ok) throw quotaFailure();
      if (wake.status.environmentId !== id) throw new Error("Unexpected Cloud wake response.");
      status = wake.status;
    }

    progress(context, "waiting_for_terminal", "Waiting for the selected Terminal...");
    while (!lifetime.aborted) {
      if (status.quotaExhausted) throw quotaFailure();
      if (status.state === "hibernated")
        throw new Error("The Cloud Computer stopped before the Terminal became ready.");
      if (status.state === "running") {
        const attempt = probe();
        const catalog = await read(attempt, true).catch((error: unknown) => {
          if (
            !attempt.aborted &&
            !unavailable(error) &&
            !(error instanceof LocalRemoteComputerUnavailable)
          )
            throw error;
        });
        if (catalog && !lifetime.aborted) return { catalog, deadline };
      }
      await delay(retryIntervalMs, undefined, { signal: lifetime });
      status = await verifyStatus();
    }
    throw cloudTerminalTimeout();
  } catch (error: unknown) {
    cancellation.throwIfAborted();
    if (deadline.aborted) throw cloudTerminalTimeout();
    if (error instanceof CliFailure) throw error;
    if (error instanceof CloudRequestError && error.status === 412)
      throw new CliFailure(
        "cloud_wake_failed",
        "The selected Cloud Computer link changed before it could wake.",
        "Check the current link with sigo computer list, then retry attach.",
      );
    throw new CliFailure(
      "cloud_wake_failed",
      "The Service could not wake the selected Cloud Computer.",
      "Check your Cloud plan and the Computer in the Workbench, then retry attach.",
    );
  }
}
