import type { SqliteExecutor } from "@sigo/sqlite-store";
import { readProject, type WorkspaceMutationContext } from "@sigo/workspaces/server";
import { z } from "zod";

import {
  formatTaskIdentifier,
  formatTaskParentRecovery,
  type TaskParentRecovery,
  type TaskParentRecoveryHint,
} from "../contract.ts";
import { recordTaskEvent } from "./task-store-records.ts";
import { readStoredTask } from "./task-store-schema.ts";

interface TaskDeletionSnapshot {
  readonly mutation_id: string | null;
  readonly parent_number: number | null;
  readonly project_id: string | null;
}

const deletionSnapshotSchema = z.object({
  mutation_id: z.string().nullable(),
  parent_number: z.number().nullable(),
  project_id: z.string().nullable(),
});
const purgedTaskSchema = z.object({ number: z.number(), project_id: z.string().nullable() });

export function readTaskDeletionSnapshot(
  tx: SqliteExecutor,
  rootId: string,
): TaskDeletionSnapshot | null {
  const row = tx.get(
    "SELECT mutation_id, parent_number, project_id FROM task_deletion_recovery WHERE root_id = ?",
    rootId,
  );
  return row ? deletionSnapshotSchema.parse(row) : null;
}

export function taskRecoveryFromProject(
  ctx: WorkspaceMutationContext,
  parentNumber: number | null,
  parentPurged: boolean,
  projectId: string | null,
): TaskParentRecovery {
  const project = projectId === null ? null : readProject(ctx.tx, projectId);
  return {
    parentIdentifier:
      parentNumber === null
        ? "its former parent"
        : formatTaskIdentifier(ctx.workspaceKey, parentNumber),
    parentPurged,
    projectId: project?.id ?? null,
    projectName: project?.name ?? null,
    projectPurged: projectId !== null && project === null,
  };
}

export function resolveTaskParentRecovery(
  ctx: WorkspaceMutationContext,
  parentTaskId: string,
  hint?: TaskParentRecoveryHint,
): TaskParentRecovery | null {
  const parent = readStoredTask(ctx.tx, parentTaskId);
  if (parent) {
    if (parent.deleted_at === null) return null;
    const snapshot = readTaskDeletionSnapshot(ctx.tx, parent.delete_root_id ?? parent.id);
    return taskRecoveryFromProject(ctx, parent.number, false, snapshot?.project_id ?? null);
  }

  // A client hint is only meaningful for a known former parent in this Workspace.
  if (!hint) return null;
  const row = ctx.tx.get(
    "SELECT number, project_id FROM task_purged_ids WHERE id = ?",
    parentTaskId,
  );
  if (!row) return null;
  const purged = purgedTaskSchema.parse(row);
  const hintedProject = hint.projectId === null ? null : readProject(ctx.tx, hint.projectId);
  return taskRecoveryFromProject(ctx, purged.number, true, hintedProject?.id ?? purged.project_id);
}

export function recordTaskParentRecovery(
  ctx: WorkspaceMutationContext,
  taskId: string,
  identifier: string,
  formerParentId: string,
  recovery: TaskParentRecovery,
  action: "created" | "restored",
): void {
  recordTaskEvent(ctx.tx, {
    taskId,
    kind: "parent_task_changed",
    actorAccountId: ctx.actorAccountId,
    actorName: ctx.actorName,
    fromValue: formerParentId,
    toValue: null,
    note: formatTaskParentRecovery(identifier, recovery, action),
    createdAt: ctx.now,
  });
}
