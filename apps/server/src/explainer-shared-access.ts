import type { ExplainerHistoryDays, SharedExplainerSummary } from "@sigo/explainers/contract";
import { listMemberWorkspaceRosters } from "@sigo/workspaces/server";
import { z } from "zod";

import type { Database } from "./database.ts";
import { explainerWorkspaceMembership } from "./explainer-departures.ts";
import type { ExplainerStore } from "./explainer-store.ts";
import {
  WORKSPACE_EXPLAINERS_QUERY,
  workspaceExplainerEntrySchema,
  type WorkspaceExplainerEntry,
} from "./workspace-explainer-sharing.ts";
import type { WorkspaceStore } from "./workspace-store.ts";

export interface SharingDeps {
  db: Database;
  stores: DurableObjectNamespace<ExplainerStore>;
  workspaceStore: DurableObjectNamespace<WorkspaceStore>;
  accountId: string;
  historyDays: (accountId: string) => Promise<ExplainerHistoryDays>;
}

export async function workspaceEntries(
  deps: SharingDeps,
  workspaceId: string,
  rosterVersion: number,
  entryId: string | null,
): Promise<WorkspaceExplainerEntry[]> {
  const json = await deps.workspaceStore.getByName(workspaceId).queryJson({
    workspaceId,
    accountId: deps.accountId,
    expectedRosterVersion: rosterVersion,
    type: WORKSPACE_EXPLAINERS_QUERY,
    payloadJson: JSON.stringify(entryId),
  });
  return (
    z
      .array(workspaceExplainerEntrySchema)
      .nullable()
      .parse(JSON.parse(json) as unknown) ?? []
  );
}

export async function workspaceRoster(deps: SharingDeps, workspaceId: string) {
  return (await listMemberWorkspaceRosters(deps.db, deps.accountId)).find(
    ({ id }) => id === workspaceId,
  );
}

export function ownerStub(deps: SharingDeps, authorId: string) {
  return deps.stores.getByName(authorId);
}

export async function liveAuthor(
  deps: SharingDeps,
  workspaceId: string,
  entry: WorkspaceExplainerEntry,
) {
  const generation = entry.generation ?? 0;
  const membership = await explainerWorkspaceMembership(
    deps.db.$client,
    entry.authorId,
    workspaceId,
    generation,
  );
  return membership?.role &&
    !membership.deleting &&
    membership.deletedAt === null &&
    membership.generation === generation
    ? membership.profileName || "Workspace member"
    : undefined;
}

export async function reconcileDepartedExplainerEntry(
  deps: SharingDeps,
  workspaceId: string,
  rosterVersion: number,
  entry: WorkspaceExplainerEntry,
): Promise<WorkspaceExplainerEntry | "pending" | undefined> {
  try {
    await ownerStub(deps, entry.authorId).retainDepartedShares(workspaceId);
    const [current] = await workspaceEntries(deps, workspaceId, rosterVersion, entry.entryId);
    if (current?.copyState === "retained") return current;
    if (current?.copyState === "pending") return "pending";
  } catch {
    // Keep an authorized reader on a retryable copy while the durable handoff finishes.
    if (await workspaceRoster(deps, workspaceId)) return "pending";
  }
}

export async function readSharedExplainerSummary(
  deps: SharingDeps,
  workspaceId: string,
  entry: WorkspaceExplainerEntry,
): Promise<SharedExplainerSummary | undefined> {
  const { entryId, projectId, authorId, id } = entry;
  const target = { entryId, workspaceId, projectId };
  if (entry.copyState === "pending") return;
  if (entry.copyState === "retained") {
    const roster = await workspaceRoster(deps, workspaceId);
    if (!roster) return;
    const [current] = await workspaceEntries(deps, workspaceId, roster.rosterVersion, entryId);
    if (current?.copyState !== "retained" || !(await workspaceRoster(deps, workspaceId))) return;
    const { title, version, updatedAt, thumbnail, retainedAuthorName } = current;
    return {
      ...target,
      projectId: current.projectId,
      title,
      version,
      updatedAt,
      thumbnail,
      authorName: retainedAuthorName || "Workspace member",
      formerMember: true,
    };
  }
  const summary = await ownerStub(deps, authorId).sharedSummary(id, workspaceId, entryId);
  if (!summary) return;
  const authorName = await liveAuthor(deps, workspaceId, entry);
  if (!authorName || !(await workspaceRoster(deps, workspaceId))) return;
  const { title, version, updatedAt, thumbnail } = summary;
  return { ...target, title, version, updatedAt, thumbnail, authorName };
}
