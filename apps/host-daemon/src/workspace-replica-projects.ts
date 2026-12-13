import type { SqliteExecutor } from "@sigo/sqlite-store";
import {
  CREATE_PROJECT_MUTATION,
  DELETE_PROJECT_MUTATION,
  RESTORE_PROJECT_MUTATION,
  PROJECTS_COLLECTION,
  UPDATE_PROJECT_MUTATION,
  canRestoreProject,
  createWorkspaceProject,
  matchingWorkspaceProjects,
  projectMutationResultSchema,
  sortWorkspaceProjects,
  updateWorkspaceProject,
  workspaceProjectSchema,
  type Workspace,
  type WorkspaceProject,
} from "@sigo/workspaces/contract";
import { z } from "zod";

import type { ReplicaProjectOperation, ReplicaProjectsRead } from "./workspace-replica-contract.ts";
import { mutationOverlay } from "./workspace-replica-outbox.ts";

const dataRow = z.object({
  data: z.string().transform((value): unknown => JSON.parse(value)),
});

export function readProjectedProjectRows(
  tx: SqliteExecutor,
  scope: string,
  accountId: string,
  workspace: Workspace,
  checkpoint: { readonly seq: number; readonly synced_at: number },
  projectId?: string,
): WorkspaceProject[] {
  const rows = tx
    .all(
      `SELECT data FROM replica_entities WHERE scope_id = ? AND workspace_id = ? AND collection = ?${projectId === undefined ? "" : " AND id = ?"}`,
      scope,
      workspace.id,
      PROJECTS_COLLECTION,
      ...(projectId === undefined ? [] : [projectId]),
    )
    .map((row) => workspaceProjectSchema.parse(dataRow.parse(row).data));
  const projected = new Map(rows.map((project) => [project.id, project]));
  const overlay =
    workspace.role === "guest" ? [] : mutationOverlay(tx, scope, workspace.id, checkpoint.seq);
  for (const entry of overlay) {
    const { mutation } = entry;
    if (projectId !== undefined && mutation.payload.id !== projectId) continue;
    if (
      mutation.type !== CREATE_PROJECT_MUTATION &&
      mutation.type !== UPDATE_PROJECT_MUTATION &&
      mutation.type !== DELETE_PROJECT_MUTATION &&
      mutation.type !== RESTORE_PROJECT_MUTATION
    )
      continue;
    const accepted = projectMutationResultSchema.safeParse(entry.result);
    if (accepted.success) {
      projected.set(accepted.data.project.id, accepted.data.project);
      continue;
    }
    const { id } = mutation.payload;
    const existing = projected.get(id);
    if (mutation.type === CREATE_PROJECT_MUTATION && !existing) {
      projected.set(id, createWorkspaceProject(mutation.payload, accountId, entry.queued_at));
    } else if (mutation.type === UPDATE_PROJECT_MUTATION && existing?.deletedAt === null) {
      projected.set(id, updateWorkspaceProject(existing, mutation.payload, entry.queued_at));
    } else if (mutation.type === DELETE_PROJECT_MUTATION && existing?.deletedAt === null) {
      projected.set(id, {
        ...existing,
        deletedAt: entry.queued_at,
        deletedBy: accountId,
        deletedByName: null,
        updatedAt: entry.queued_at,
      });
    } else if (
      mutation.type === RESTORE_PROJECT_MUTATION &&
      existing &&
      canRestoreProject({
        project: existing,
        accountId,
        role: workspace.role,
        now: entry.queued_at,
      })
    ) {
      projected.set(id, {
        ...existing,
        deletedAt: null,
        deletedBy: null,
        deletedByName: null,
        updatedAt: entry.queued_at,
      });
    }
  }
  return [...projected.values()];
}

export function readProjectedProjects(
  tx: SqliteExecutor,
  scope: string,
  accountId: string,
  workspace: Workspace,
  checkpoint: { readonly seq: number; readonly synced_at: number },
  input: ReplicaProjectOperation,
): ReplicaProjectsRead | undefined {
  const projects = readProjectedProjectRows(tx, scope, accountId, workspace, checkpoint);
  const cache = {
    syncedAt: checkpoint.synced_at,
    ageMs: Math.max(0, Date.now() - checkpoint.synced_at),
  };
  if (input.action === "project_list") {
    return {
      type: "project_list",
      workspace,
      projects: sortWorkspaceProjects(projects.filter(({ deletedAt }) => deletedAt === null)),
      cache,
    };
  }
  const [project, another] = matchingWorkspaceProjects(projects, input.reference);
  if (project && !another) return { type: "project_view", workspace, project, cache };
}
