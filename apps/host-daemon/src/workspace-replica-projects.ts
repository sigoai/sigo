import type { SqliteExecutor } from "@sigo/sqlite-store";
import {
  CREATE_TASK_MUTATION,
  UPDATE_TASK_MUTATION,
  TASKS_COLLECTION,
  TASK_STATUSES_COLLECTION,
  effectiveTaskProjectId,
  taskRowSchema,
  taskStatusRowSchema,
  type TaskRow,
} from "@sigo/tasks/contract";
import {
  CREATE_PROJECT_MUTATION,
  DELETE_PROJECT_MUTATION,
  RESTORE_PROJECT_MUTATION,
  PROJECTS_COLLECTION,
  UPDATE_PROJECT_MUTATION,
  applyProjectOverlay,
  canRestoreProject,
  createWorkspaceProject,
  matchingWorkspaceProjects,
  projectMutationResultSchema,
  sortWorkspaceProjects,
  workspaceProjectSchema,
  type Workspace,
  type WorkspaceProject,
} from "@sigo/workspaces/contract";
import { z } from "zod";

import type { ReplicaProjectOperation, ReplicaProjectsRead } from "./workspace-replica-contract.ts";
import { optimisticTaskRows } from "./workspace-replica-optimistic.ts";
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
  let statuses: ReturnType<typeof taskStatusRowSchema.parse>[] | undefined;
  const taskRows = new Map<string, TaskRow | undefined>();
  function findTask(id: string): TaskRow | undefined {
    if (!taskRows.has(id)) {
      const raw = tx.get(
        "SELECT data FROM replica_entities WHERE scope_id = ? AND workspace_id = ? AND collection = ? AND id = ?",
        scope,
        workspace.id,
        TASKS_COLLECTION,
        id,
      );
      taskRows.set(id, raw ? taskRowSchema.parse(dataRow.parse(raw).data) : undefined);
    }
    return taskRows.get(id);
  }

  for (const entry of overlay) {
    const { mutation } = entry;
    if (mutation.type === CREATE_TASK_MUTATION || mutation.type === UPDATE_TASK_MUTATION) {
      statuses ??= tx
        .all(
          "SELECT data FROM replica_entities WHERE scope_id = ? AND workspace_id = ? AND collection = ?",
          scope,
          workspace.id,
          TASK_STATUSES_COLLECTION,
        )
        .map((raw) => taskStatusRowSchema.parse(dataRow.parse(raw).data));
      const previous = findTask(mutation.payload.id);
      const next = optimisticTaskRows(previous ? [previous] : [], statuses, [entry], accountId)[0];
      if (!next) continue;
      taskRows.set(next.id, next);
      const starts =
        next.deletedAt === null &&
        statuses.find((status) => status.id === previous?.statusId)?.category !== "started" &&
        statuses.find((status) => status.id === next.statusId)?.category === "started";
      if (starts) {
        const id = effectiveTaskProjectId(next, findTask);
        const project = id === null ? undefined : projected.get(id);
        if (project) {
          projected.set(
            project.id,
            applyProjectOverlay(project, {
              kind: "auto_start",
              id: project.id,
              now: next.updatedAt,
            }),
          );
        }
      }
      continue;
    }
    if (projectId !== undefined && mutation.payload.id !== projectId) continue;
    if (
      mutation.type !== CREATE_PROJECT_MUTATION &&
      mutation.type !== UPDATE_PROJECT_MUTATION &&
      mutation.type !== DELETE_PROJECT_MUTATION &&
      mutation.type !== RESTORE_PROJECT_MUTATION
    )
      continue;
    const result = projectMutationResultSchema.safeParse(entry.result);
    const accepted = result.success ? result.data.project : undefined;
    const { id } = mutation.payload;
    const existing = projected.get(id);
    const now = accepted?.updatedAt ?? entry.queued_at;
    if (mutation.type === CREATE_PROJECT_MUTATION && !existing) {
      projected.set(id, accepted ?? createWorkspaceProject(mutation.payload, accountId, now));
    } else if (mutation.type === UPDATE_PROJECT_MUTATION && existing) {
      projected.set(
        id,
        applyProjectOverlay(existing, { kind: "update", id, now, input: mutation.payload }),
      );
    } else if (mutation.type === DELETE_PROJECT_MUTATION && existing) {
      projected.set(
        id,
        applyProjectOverlay(existing, {
          kind: "delete",
          id,
          now,
          actorId: accepted?.deletedBy ?? accountId,
          actorName: accepted?.deletedByName ?? null,
        }),
      );
    } else if (
      mutation.type === RESTORE_PROJECT_MUTATION &&
      existing &&
      (accepted ||
        canRestoreProject({
          project: existing,
          accountId,
          role: workspace.role,
          now,
        }))
    ) {
      projected.set(id, applyProjectOverlay(existing, { kind: "restore", id, now }));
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
