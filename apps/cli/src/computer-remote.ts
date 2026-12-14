import { environmentHello } from "@sigo/environment/contract";
import { EnvironmentUpdateRequired } from "@sigo/environment/protocol-session";
import {
  NativeRemoteComputerUnavailable,
  NativeWorkbenchUnavailable,
  requestNativeRemoteComputer,
  type RemoteComputerAction,
  type RemoteComputerRouting,
  type RemoteComputerRejection,
  type RemoteComputerResult,
  type RemoteComputerError,
} from "@sigo/host-daemon/protocol-client";

import cli from "../package.json" with { type: "json" };
import { removeRemoteAgentNames } from "./completion-cache.ts";
import {
  computerCatalog,
  computerName,
  linkChanged,
  requireGeneration,
  selectComputer,
  type ComputerCatalog,
} from "./computer-catalog.ts";
import type { CliContext } from "./context.ts";
import { operationApprovalFailure } from "./operation-approval.ts";
import { CliFailure } from "./output.ts";
import { compareRuntimeVersions, runtimeVersionSchema } from "./runtime-manifest.ts";

export class RemoteComputerAccessUnconfirmed extends CliFailure {
  constructor() {
    super("failed", "Could not confirm access to the selected Computer.", "sigo computer list");
  }
}

export class LocalRemoteComputerUnavailable extends CliFailure {
  constructor() {
    super(
      "computer_offline",
      "Could not confirm the request with the local Computer service.",
      "sigo status",
    );
  }
}

export function reportRemoteFailure(code: RemoteComputerError, id: string): never {
  switch (code) {
    case "caller_identity_unavailable":
    case "approval_unavailable":
      throw operationApprovalFailure({ kind: "error", code });
    case "account_mismatch":
      throw new CliFailure(
        code,
        "Both Computers must be linked to the same Sigo account and Service.",
        "sigo computer link",
      );
    case "sign_in_required":
      throw new CliFailure(code, "Sign in to your Sigo account.", "sigo login");
    case "link_changed":
      linkChanged();
    case "computer_offline":
      throw new CliFailure(code, "The selected Computer is offline.", "sigo computer list");
    case "device_revoked":
      throw new CliFailure(
        "failed",
        "This Computer's access was revoked or denied by the selected Computer.",
        "Restore this device on the selected Computer before reconnecting.",
      );
    case "remote_write_disabled":
      throw new CliFailure(
        code,
        "Cross-Computer writes are disabled by a Computer service.",
        "Run sigo update on the selected Computer.",
      );
    case "update_client":
      throw new CliFailure(
        "failed",
        "This Sigo CLI is too old for the selected Computer service.",
        "sigo update",
      );
    case "update_daemon":
      throw new CliFailure(
        "failed",
        "Update this computer. The selected Computer service is too old to connect.",
        "Run sigo update on that Computer and restart its Host daemon. If it still runs the old version, install the latest signed Sigo package locally and start the service again.",
      );
    case "computer_version_unknown":
      throw new CliFailure(
        "failed",
        "Could not verify the selected Computer's channel identity or version.",
        `Wait for the Computer to finish connecting, then retry sigo computer connect ${id}.`,
      );
    case "update_unavailable":
      throw new CliFailure(
        "failed",
        "The selected Computer service has no compatible signed remote updater.",
        "Run sigo update on the selected Computer.",
      );
    case "unlink_pending":
      throw new CliFailure(
        "failed",
        "The Service is still disconnecting this Computer from the Relay.",
        `sigo computer unlink ${id} --yes`,
      );
    case "unconfirmed":
      throw new CliFailure(
        "failed",
        "Could not confirm whether the selected Computer started its signed update.",
        `Run sigo computer connect ${id} to check its version.`,
      );
    case "failed":
      throw new RemoteComputerAccessUnconfirmed();
  }
}

export function requireRemoteRouting(
  catalog: ComputerCatalog,
  selected: ComputerCatalog["entries"][number],
): RemoteComputerRouting {
  if (!catalog.link)
    throw new CliFailure(
      "account_mismatch",
      "Link this Computer to the account before connecting to another Computer.",
      "sigo computer link",
    );
  return {
    service: catalog.service.origin,
    id: selected.computer.id,
    generation: requireGeneration(selected.generation),
    bearer: catalog.credential.bearer,
  };
}

export function rejectRemoteComputer(reply: RemoteComputerRejection, id: string): never {
  if (reply.kind === "approval_required") throw operationApprovalFailure(reply);
  if (reply.kind === "error") reportRemoteFailure(reply.code, id);
  throw new CliFailure(
    "approval_required",
    `Approve this Computer on the selected Computer. Verification code ${reply.code}.`,
    `In the selected Computer's Devices settings or sigo device list, check the verification code and approve this Computer. Then run sigo computer connect ${id}.`,
  );
}

export async function remoteComputer(
  context: CliContext,
  catalog: ComputerCatalog,
  selected: ComputerCatalog["entries"][number],
  action: RemoteComputerAction,
  signal = AbortSignal.timeout(16_000),
): Promise<Exclude<RemoteComputerResult, RemoteComputerRejection>> {
  const routing = requireRemoteRouting(catalog, selected);
  const reply = await requestNativeRemoteComputer(
    context.stateDirectory,
    environmentHello(context.runtime.release?.version ?? cli.version),
    { ...action, ...routing },
    signal,
  ).catch((error: unknown) => {
    if (error instanceof NativeWorkbenchUnavailable)
      throw new CliFailure(
        "failed",
        "The local Computer service does not support Terminal and Space reads.",
        "Update Sigo and restart the local Computer service.",
      );
    if (
      error instanceof EnvironmentUpdateRequired ||
      error instanceof NativeRemoteComputerUnavailable
    )
      throw new CliFailure(
        "failed",
        "The local Computer service and this Sigo CLI could not negotiate remote Computer access.",
        error instanceof EnvironmentUpdateRequired && error.action === "update_client"
          ? "sigo update"
          : "Update Sigo and restart the local Computer service.",
      );
    throw new LocalRemoteComputerUnavailable();
  });
  if (
    reply.kind === "error" &&
    reply.code === "unconfirmed" &&
    (action.action === "rename" || action.action === "unlink")
  )
    throw new CliFailure(
      "failed",
      "Could not confirm the change to the selected Computer.",
      "Run sigo computer list to check the current account link.",
    );
  if (
    reply.kind === "pending" ||
    (reply.kind === "error" && (reply.code === "device_revoked" || reply.code === "link_changed"))
  ) {
    if (catalog.completionScope) {
      try {
        removeRemoteAgentNames(
          context.stateDirectory,
          catalog.completionScope,
          routing.id,
          routing.generation,
        );
      } catch {
        // Still report the authoritative Access result if the old cache cannot be removed.
      }
    }
  }
  if (reply.kind === "error" || reply.kind === "pending" || reply.kind === "approval_required")
    rejectRemoteComputer(reply, routing.id);
  return reply;
}

export async function connectComputer(
  context: CliContext,
  _flags: Record<string, never>,
  ref: string,
): Promise<void> {
  const catalog = await computerCatalog(context);
  const selected = await selectComputer(catalog, ref, "sigo computer connect");
  if (selected.computer.local)
    throw new CliFailure(
      "usage",
      "Select another Computer to connect over Relay.",
      "sigo computer list",
    );
  const reply = await remoteComputer(context, catalog, selected, { action: "connect" });
  if (reply.kind !== "connected") throw new Error("Unexpected Computer connection reply.");
  const remote = runtimeVersionSchema.safeParse(reply.version);
  const local = runtimeVersionSchema.safeParse(context.runtime.release?.version ?? cli.version);
  const updateAvailable =
    remote.success && local.success && compareRuntimeVersions(remote.data, local.data) < 0;
  const { id } = selected.computer;
  const next = updateAvailable
    ? `The Computer service is older. Run sigo computer update ${id} to request a signed update.`
    : "";
  await context.output.result(
    { type: "computer_connect", id, version: reply.version, updateAvailable },
    [`Connected to ${computerName(selected.computer)} (Sigo ${reply.version}).`, next]
      .filter(Boolean)
      .join("\n"),
  );
}

export async function updateComputer(
  context: CliContext,
  _flags: Record<string, never>,
  ref: string,
): Promise<void> {
  const catalog = await computerCatalog(context);
  const selected = await selectComputer(catalog, ref, "sigo computer update");
  if (selected.computer.local)
    throw new CliFailure("usage", "Update this Computer with sigo update.", "sigo update");
  const reply = await remoteComputer(context, catalog, selected, { action: "update" });
  if (reply.kind !== "update_started") throw new Error("Unexpected Computer update reply.");
  const { id } = selected.computer;
  await context.output.result(
    { type: "computer_update", id },
    `Signed update requested on ${computerName(selected.computer)}. Run sigo computer connect ${id} to check its version.`,
  );
}

export async function readRemoteDevices(context: CliContext, ref: string | undefined) {
  if (ref === undefined) return;
  const catalog = await computerCatalog(context);
  const selected = await selectComputer(catalog, ref, "sigo device list");
  if (selected.computer.local) return;
  const reply = await remoteComputer(context, catalog, selected, { action: "devices" });
  if (reply.kind !== "devices") throw new Error("Unexpected Computer device list.");
  return reply.state;
}
