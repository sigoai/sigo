import { mkdir } from "node:fs/promises";

import { AccountSessionExpired } from "@sigo/accounts/client";
import { computerBrowserPath, environmentHello } from "@sigo/environment/contract";
import { EnvironmentUpdateRequired } from "@sigo/environment/protocol-session";
import { loadEnvironmentId } from "@sigo/environment/server";
import { runWithOfflineInstanceLock } from "@sigo/host-daemon/instance-lock";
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
import { environmentRenameSchema } from "@sigo/relay/contract";
import { assertPrivateStateDirectory } from "@sigo/sqlite-store";

import cli from "../package.json" with { type: "json" };
import { checkLocalAccount, resolveAccount } from "./account-session.ts";
import {
  removeRemoteAgentNames,
  saveCompletionComputers,
  type CompletionScope,
} from "./completion-cache.ts";
import type { CliContext } from "./context.ts";
import { credentialReceipt } from "./credential-store.ts";
import { operationApprovalFailure } from "./operation-approval.ts";
import { CliFailure } from "./output.ts";
import { confirmChange } from "./prompt.ts";
import { requireReference } from "./reference-command.ts";
import { referenceControlCharacters, referencePart } from "./reference-grammar.ts";
import { openResourceWeb, type WebFlags } from "./resource-web.ts";
import { compareRuntimeVersions, runtimeVersionSchema } from "./runtime-manifest.ts";
import { table } from "./table.ts";

function accountFailure(error: unknown): never {
  if (error instanceof AccountSessionExpired)
    throw new CliFailure("sign_in_required", "Sign in to your Sigo account.", "sigo login");
  throw new CliFailure(
    "failed",
    "The Service could not complete the Computer request.",
    "sigo computer list",
  );
}

export async function computerCatalog(context: CliContext): Promise<ComputerCatalog> {
  const { api, service, account, credential, source } = await resolveAccount(context);
  const link = checkLocalAccount(context, service, account.id);
  const localId = link ? loadEnvironmentId(context.stateDirectory) : undefined;
  const { quota, environments } = await api.readEnvironments().catch(accountFailure);
  const completionScope =
    source === "stored" && "accountId" in credential
      ? {
          service: service.origin,
          accountId: account.id,
          receiptId: credentialReceipt(credential),
          ...(link && { localLinkAt: link.linkedAt.getTime() }),
        }
      : undefined;
  if (completionScope) {
    try {
      saveCompletionComputers(
        context.stateDirectory,
        completionScope,
        environments.map(({ id, name, generation }) => ({
          id,
          name,
          generation,
          local: id === localId,
        })),
      );
    } catch {
      // The live catalog still works if its private offline snapshot cannot be written.
    }
  }
  return {
    api,
    service,
    credential,
    completionScope,
    link,
    quota,
    entries: environments.map(
      ({ id, name, online, latencyMs, linkedAt, lastSeenAt, generation }) => ({
        generation,
        computer: {
          id,
          name,
          local: id === localId,
          online,
          latencyMs,
          linkedAt: linkedAt.toISOString(),
          lastSeenAt: lastSeenAt?.toISOString() ?? null,
        },
      }),
    ),
  };
}

export interface ComputerCatalog {
  api: Awaited<ReturnType<typeof resolveAccount>>["api"];
  service: URL;
  credential: Awaited<ReturnType<typeof resolveAccount>>["credential"];
  completionScope: CompletionScope | undefined;
  link: ReturnType<typeof checkLocalAccount>;
  quota: number;
  entries: {
    generation: string | undefined;
    computer: {
      id: string;
      name: string;
      local: boolean;
      online: boolean;
      latencyMs: number | null;
      linkedAt: string;
      lastSeenAt: string | null;
    };
  }[];
}
type Computer = ComputerCatalog["entries"][number]["computer"];

export async function selectComputer(
  { entries }: ComputerCatalog,
  ref: string | undefined,
  command: string,
): Promise<ComputerCatalog["entries"][number]> {
  const local = entries.find(({ computer }) => computer.local);
  const selector = ref ?? (local && referencePart(local.computer.id, /[%:/]/gu));
  const { computerId } = await requireReference({
    kind: "computer",
    catalog: entries.map(({ computer: { id, name } }) => ({ id, name, targets: [] })),
    ...(selector !== undefined && { selector }),
    command,
  });
  const selected = entries.find(({ computer }) => computer.id === computerId);
  if (!selected) throw new CliFailure("failed", "Computer link unavailable.", "sigo computer list");
  return selected;
}

function computerName(computer: Computer): string {
  return computer.name.replaceAll(referenceControlCharacters, " ");
}

function connection(computer: Computer): string {
  if (computer.online)
    return computer.latencyMs === null ? "Online" : `Online (${computer.latencyMs} ms)`;
  return computer.lastSeenAt ? `Offline (last online ${computer.lastSeenAt})` : "Offline";
}

export async function listComputers(context: CliContext): Promise<void> {
  const { entries, quota } = await computerCatalog(context);
  const computers = entries.map(({ computer }) => computer);
  const rows = computers.map((computer) => [
    computerName(computer),
    computer.id,
    connection(computer),
    computer.local ? "This computer" : "",
  ]);
  await context.output.result(
    { type: "computer_list", computers, quota },
    [
      `Computers linked to your account (${computers.length}/${quota})`,
      ...table(rows),
      computers.length
        ? "Run sigo computer view <computer> for details."
        : "Run sigo computer link to link this computer.",
    ].join("\n"),
    true,
  );
}

export async function viewComputer(
  context: CliContext,
  { web }: WebFlags,
  ref?: string,
): Promise<void> {
  const catalog = await computerCatalog(context);
  const { computer } = await selectComputer(catalog, ref, "sigo computer view");
  if (web)
    return openResourceWeb(context, {
      path: computerBrowserPath(computer.id),
      service: catalog.service,
      localOwner: computer.local,
    });
  await context.output.result(
    { type: "computer_view", computer },
    [
      `${computerName(computer)}${computer.local ? " (This computer)" : ""}`,
      `  ID: ${computer.id}`,
      `  Status: ${connection(computer)}`,
      `  Linked: ${computer.linkedAt}`,
    ].join("\n"),
  );
}

function requireComputerWrite(computer: Computer): void {
  if (!computer.local && process.env.SIGO_ALLOW_REMOTE_WRITES !== "1")
    throw new CliFailure(
      "remote_write_disabled",
      "Cross-Computer writes are disabled.",
      "Run the command on the selected Computer.",
    );
}

function requireGeneration(generation: string | undefined): string {
  if (generation) return generation;
  throw new CliFailure(
    "failed",
    "This Service does not report Computer link generations.",
    "Update the Service and run sigo computer list.",
  );
}

function linkChanged(): never {
  throw new CliFailure(
    "failed",
    "The Computer's account link changed before the operation completed.",
    "Run sigo computer list and confirm the current link.",
  );
}

async function mutateComputer(
  context: CliContext,
  catalog: ComputerCatalog,
  selected: ComputerCatalog["entries"][number],
  operation: Extract<RemoteComputerAction, { action: "rename" | "unlink" }>,
) {
  const { computer, generation } = selected;
  await mkdir(context.stateDirectory, { recursive: true, mode: 0o700 });
  assertPrivateStateDirectory(context.stateDirectory);
  const instance = await runWithOfflineInstanceLock(context.stateDirectory, async () => {
    if (!computer.local || operation.action === "unlink")
      throw new CliFailure(
        "computer_offline",
        "Start the local Computer service to request approval for this change.",
        computer.local ? "sigo daemon start or sigo unlink" : "sigo daemon start",
      );
    const result = await catalog.api
      .renameEnvironment(
        computer.id,
        requireGeneration(generation),
        operation.name,
        AbortSignal.timeout(15_000),
      )
      .catch(accountFailure);
    if (result === "link_changed") linkChanged();
  });
  if (instance.kind === "offline") return;
  const result = await remoteComputer(context, catalog, selected, operation);
  if (result.kind !== "renamed" && result.kind !== "unlinked")
    reportRemoteFailure("unconfirmed", computer.id);
}

export async function renameComputer(
  context: CliContext,
  _flags: Record<string, never>,
  computerOrName: string,
  name?: string,
): Promise<void> {
  const rename = environmentRenameSchema.safeParse({ name: name ?? computerOrName });
  if (!rename.success)
    throw new CliFailure(
      "usage",
      "Enter a name of 1 to 64 characters on a single line.",
      "sigo computer rename --help",
    );
  const catalog = await computerCatalog(context);
  const selected = await selectComputer(
    catalog,
    name === undefined ? undefined : computerOrName,
    "sigo computer rename",
  );
  const { computer } = selected;
  await mutateComputer(context, catalog, selected, { action: "rename", name: rename.data.name });
  await context.output.result(
    { type: "computer_rename", id: computer.id, name: rename.data.name },
    `Renamed ${computerName(computer)} to ${rename.data.name}. Run sigo computer list to see your Computers.`,
  );
}

export async function unlinkComputer(
  context: CliContext,
  { yes }: { yes: boolean },
  ref?: string,
): Promise<void> {
  const catalog = await computerCatalog(context);
  const selected = await selectComputer(catalog, ref, "sigo computer unlink");
  const { computer } = selected;
  const command = `sigo computer unlink ${computer.id}`;
  await confirmChange(yes, `Unlink ${computerName(computer)} from your account?`, command);
  await mutateComputer(context, catalog, selected, { action: "unlink" });
  await context.output.result(
    { type: "computer_unlink", id: computer.id },
    `Unlinked ${computerName(computer)} from your account. Run sigo computer list to see your Computers.`,
  );
}

export async function requireLocalDeviceComputer(
  context: CliContext,
  ref: string | undefined,
  action: string,
): Promise<void> {
  if (ref === undefined) return;
  const { computer } = await selectComputer(
    await computerCatalog(context),
    ref,
    `sigo device ${action}`,
  );
  if (computer.local) return;
  if (action !== "list") requireComputerWrite(computer);
  throw new CliFailure(
    "failed",
    "Device management requires access to the selected Computer.",
    `Run sigo device ${action} on ${computerName(computer)}.`,
  );
}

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

function reportRemoteFailure(code: RemoteComputerError, id: string): never {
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
