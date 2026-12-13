import { readInstanceHolder } from "@sigo/host-daemon/instance-lock";
import {
  isWorkspaceReplicaOffline,
  requestWorkspaceReplica,
} from "@sigo/host-daemon/workspace-replica-client";
import type {
  ReplicaMutation,
  ReplicaMutationReply,
  WorkspaceOperation,
} from "@sigo/host-daemon/workspace-replica-contract";
import type { Workspace } from "@sigo/workspaces/contract";
import stringWidth from "string-width";

import { accountService } from "./account-session.ts";
import type { CliContext } from "./context.ts";
import { CliFailure } from "./output.ts";
import { canChooseReference, chooseReference } from "./reference-command.ts";
import { referenceControlCharacters } from "./reference-grammar.ts";
import { openWorkspaceWeb, type WebFlags } from "./resource-web.ts";
import { readWorkspaceHttp, type WorkspaceReply } from "./workspace-http.ts";
import { preferredWorkspace } from "./workspace-reference.ts";

export type WorkspaceFlags = { workspace: string | undefined };
export type Catalog = Extract<WorkspaceReply, { type: "catalog" }>;

export async function workspaceRequest(context: CliContext, action: WorkspaceOperation) {
  const service = accountService();
  const token = process.env.SIGO_TOKEN;
  const reply: WorkspaceReply = await requestWorkspaceReplica(context.stateDirectory, {
    ...action,
    service: service.origin,
    ...(token !== undefined && { token }),
  }).catch(async (error: unknown) => {
    if (isWorkspaceReplicaOffline(error)) {
      if (!(await readInstanceHolder(context.stateDirectory)))
        return readWorkspaceHttp(context, action);
      throw new CliFailure(
        "computer_offline",
        "The Workspace replica is unavailable. Wait for the Computer service and retry.",
        "sigo daemon status",
      );
    }
    if (action.action === "mutate")
      throw new CliFailure(
        "failed",
        "Could not confirm the local Workspace write. Check current data before retrying.",
        "sigo task list",
        action.mutation.mutationId,
      );
    throw new CliFailure("failed", "Could not read the local Workspace replica.", "sigo status");
  });
  if (reply.type === "error") {
    const code = reply.code === "sync_pending" ? "failed" : reply.code;
    const next =
      code === "account_mismatch"
        ? "sigo unlink"
        : code === "sign_in_required"
          ? "sigo login"
          : "sigo workspace list";
    const projectWrite = action.action === "mutate" && action.mutation.type.startsWith("projects.");
    throw new CliFailure(
      code,
      reply.message.replaceAll(referenceControlCharacters, " "),
      projectWrite && code === "usage" ? "sigo project list" : next,
    );
  }
  return reply;
}

export async function submitWorkspaceMutation(
  context: CliContext,
  workspaceId: string,
  mutation: ReplicaMutation,
  { wait }: { readonly wait: boolean },
): Promise<ReplicaMutationReply> {
  const reply = await workspaceRequest(context, {
    action: "mutate",
    id: workspaceId,
    mutation,
    wait,
  });
  if (reply.type === "mutation" && reply.mutationId === mutation.mutationId) return reply;
  throw new CliFailure(
    "failed",
    "Could not confirm the Workspace write.",
    "sigo task list",
    mutation.mutationId,
  );
}

export async function readCatalog(context: CliContext): Promise<Catalog> {
  const catalog = await workspaceRequest(context, { action: "catalog" });
  if (catalog.type !== "catalog")
    throw new CliFailure("failed", "Could not read your Workspaces.", "sigo workspace list");
  return catalog;
}

function displayName(entry: Workspace) {
  return entry.name.replaceAll(referenceControlCharacters, " ");
}

function normalized(value: string) {
  return value.trim().toLocaleLowerCase();
}

function chooseByName(entries: readonly Workspace[], selector: string) {
  const value = normalized(selector);
  if (!value) return [];
  const id = entries.find((entry) => entry.id === selector);
  if (id) return [id];
  const exact = entries.filter(
    (entry) => normalized(entry.key) === value || normalized(entry.name) === value,
  );
  if (exact.length) return exact;
  return entries.filter((entry) =>
    [entry.id, entry.key, entry.name].some((candidate) => normalized(candidate).startsWith(value)),
  );
}

export async function selectWorkspace(
  context: CliContext,
  catalog: Catalog,
  selector?: string,
): Promise<Workspace> {
  const { workspaces } = catalog;
  if (selector !== undefined) {
    const matches = chooseByName(workspaces, selector);
    const [entry, second] = matches;
    if (entry && !second) return entry;
    if (entry)
      throw new CliFailure(
        "usage",
        `Workspace reference is ambiguous. Matches: ${matches.map((match) => `${match.key} (${match.id})`).join(", ")}.`,
        "sigo workspace list",
      );
    throw new CliFailure("usage", "No Workspace matches that reference.", "sigo workspace list");
  }
  if (workspaces.length && canChooseReference(context.output.json)) {
    const id = await chooseReference(
      "Workspace",
      workspaces.map((entry) => ({
        value: entry.id,
        label: `${entry.key}  ${displayName(entry)}`,
      })),
      "sigo workspace list",
    );
    const entry = workspaces.find((workspace) => workspace.id === id);
    if (entry) return entry;
  }
  throw new CliFailure(
    "usage",
    "Select a Workspace key with --workspace or save a default Workspace.",
    "sigo workspace use <key>",
  );
}

export function workspaceSelector(catalog: Catalog, flags: WorkspaceFlags) {
  return preferredWorkspace({
    flag: flags.workspace,
    environment: process.env.SIGO_WORKSPACE,
    stored: catalog.defaultId ?? undefined,
  });
}

export function cacheText(cache: Catalog["cache"]) {
  if (!cache) return "Live data from the Service.";
  return `Local replica as of ${new Date(cache.syncedAt).toISOString()} (${Math.floor(cache.ageMs / 1000)}s ago).`;
}

export function workspaceRoleText(entry: Workspace) {
  if (entry.role === "guest") return "Guest (can view only)";
  return entry.role === "owner" ? "Owner" : "Member";
}

function pad(value: string, width: number) {
  return value + " ".repeat(width - stringWidth(value));
}

export async function workspaceList(context: CliContext): Promise<void> {
  const { workspaces, defaultId, cache } = await readCatalog(context);
  const sorted = [...workspaces].sort(
    (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
  );
  const keyWidth = Math.max(3, ...sorted.map((entry) => stringWidth(entry.key)));
  const nameWidth = Math.max(4, ...sorted.map((entry) => stringWidth(displayName(entry))));
  const lines = sorted.map(
    (entry) =>
      `${pad(entry.key, keyWidth)}  ${pad(displayName(entry), nameWidth)}  ${workspaceRoleText(entry)}${entry.id === defaultId ? " (default)" : ""}`,
  );
  const table = lines.length
    ? [`${pad("Key", keyWidth)}  ${pad("Name", nameWidth)}  Role`, ...lines]
    : ["No Workspaces."];
  await context.output.result(
    { type: "workspace_list", workspaces: sorted, defaultId, cache },
    [...table, "", cacheText(cache), "sigo workspace use <key>"].join("\n"),
    true,
  );
}

export async function workspaceView(
  context: CliContext,
  flags: WorkspaceFlags & WebFlags,
  selector?: string,
) {
  const catalog = await readCatalog(context);
  const workspace = await selectWorkspace(
    context,
    catalog,
    selector ?? workspaceSelector(catalog, flags),
  );
  if (flags.web) return openWorkspaceWeb(context, workspace.id);
  await context.output.result(
    { type: "workspace_view", workspace, cache: catalog.cache },
    `${displayName(workspace)} (${workspace.key})\n${workspaceRoleText(workspace)}\n${cacheText(catalog.cache)}\n\nsigo workspace list`,
  );
}

export async function workspaceUse(context: CliContext, flags: WorkspaceFlags, selector?: string) {
  const catalog = await readCatalog(context);
  const workspace = await selectWorkspace(
    context,
    catalog,
    selector ?? workspaceSelector(catalog, flags),
  );
  await workspaceRequest(context, { action: "select", id: workspace.id });
  await context.output.result(
    { type: "workspace_use", workspace, cache: catalog.cache },
    `Default Workspace is ${displayName(workspace)} (${workspace.key}).\n${workspaceRoleText(workspace)}\n\nsigo workspace view`,
  );
}
