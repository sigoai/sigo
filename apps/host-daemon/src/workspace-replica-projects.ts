import type { SqliteExecutor } from "@sigo/sqlite-store";
import {
  CREATE_PROJECT_MUTATION,
  PROJECTS_COLLECTION,
  UPDATE_PROJECT_MUTATION,
  createWorkspaceProject,
  matchingWorkspaceProjects,
  projectMutationResultSchema,
  sortWorkspaceProjects,
  updateWorkspaceProject,
  workspaceProjectSchema,
  type Workspace,
} from "@sigo/workspaces/contract";
import { z } from "zod";

import type { ReplicaProjectOperation, ReplicaProjectsRead } from "./workspace-replica-contract.ts";
import { mutationOverlay } from "./workspace-replica-outbox.ts";

const dataRow = z.object({
  data: z.string().transform((value): unknown => JSON.parse(value)),
});

export function readProjectedProjects(
  tx: SqliteExecutor,
  scope: string,
  accountId: string,
  workspace: Workspace,
  checkpoint: { readonly seq: number; readonly synced_at: number },
  input: ReplicaProjectOperation,
): ReplicaProjectsRead | undefined {
  const rows = tx
    .all(
      "SELECT data FROM replica_entities WHERE scope_id = ? AND workspace_id = ? AND collection = ?",
      scope,
      workspace.id,
      PROJECTS_COLLECTION,
    )
    .map((row) => workspaceProjectSchema.parse(dataRow.parse(row).data));
  const projected = new Map(rows.map((project) => [project.id, project]));
  const overlay =
    workspace.role === "guest" ? [] : mutationOverlay(tx, scope, workspace.id, checkpoint.seq);
  for (const entry of overlay) {
    const { mutation } = entry;
    if (mutation.type !== CREATE_PROJECT_MUTATION && mutation.type !== UPDATE_PROJECT_MUTATION)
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
    } else if (mutation.type === UPDATE_PROJECT_MUTATION && existing) {
      projected.set(id, updateWorkspaceProject(existing, mutation.payload, entry.queued_at));
    }
  }
  const projects = [...projected.values()];
  const cache = {
    syncedAt: checkpoint.synced_at,
    ageMs: Math.max(0, Date.now() - checkpoint.synced_at),
  };
  if (input.action === "project_list") {
    return { type: "project_list", workspace, projects: sortWorkspaceProjects(projects), cache };
  }
  const [project, another] = matchingWorkspaceProjects(projects, input.reference);
  if (project && !another) return { type: "project_view", workspace, project, cache };
}
