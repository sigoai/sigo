import type { WorkspaceMutationContext } from "@sigo/workspaces/server";

import {
  formatTaskIdentifier,
  resolveTaskStatus,
  type TaskRow,
  type TaskStatusMoveNotice,
  type TaskStatusRow,
} from "../contract.ts";
import { readTaskStatusDeletion } from "./task-status-delete-records.ts";
import { readTaskStatuses } from "./task-status-records.ts";

// Resolves Task writes through deleted status chains to the live target (ADR-0088). A write to a
// deleted status also carries the original status name and deleter for the replay notice.

export interface ResolvedTaskStatusWrite {
  readonly status: TaskStatusRow;
  readonly move?: {
    readonly sourceStatusId: string;
    readonly sourceStatusName: string;
    readonly targetStatusId: string;
    readonly targetStatusName: string;
    readonly deletedByAccountId: string | null;
    readonly deletedByName: string | null;
  };
}

export function resolveTaskStatusForTaskWrite(
  ctx: WorkspaceMutationContext,
  statusId: string,
): ResolvedTaskStatusWrite | undefined {
  return resolveStatus(ctx, statusIndex(ctx), statusId);
}

function statusIndex(ctx: WorkspaceMutationContext) {
  return new Map(readTaskStatuses(ctx.tx).map((status) => [status.id, status]));
}

interface TaskStatusLookup {
  resolve(id: string): ResolvedTaskStatusWrite | undefined;
  category(id: string): TaskStatusRow["category"] | undefined;
}

/** Only valid for the duration of a single batch of Task writes. */
export function taskStatusLookup(ctx: WorkspaceMutationContext): TaskStatusLookup {
  const byId = statusIndex(ctx);
  return {
    resolve: (id: string) => resolveStatus(ctx, byId, id),
    category: (id: string) => byId.get(id)?.category,
  };
}

function resolveStatus(
  ctx: WorkspaceMutationContext,
  statusById: ReadonlyMap<string, TaskStatusRow>,
  statusId: string,
): ResolvedTaskStatusWrite | undefined {
  const initial = statusById.get(statusId);
  if (!initial) return undefined;
  const resolved = resolveTaskStatus(statusId, statusById);
  if (!resolved) return undefined;
  if (initial.deletedAt === null) return { status: resolved };

  const deletion = readTaskStatusDeletion(ctx, initial.id);
  const deletedByAccountId = deletion?.actorId ?? initial.updatedBy ?? null;
  const deletedByName =
    deletion?.actorName ??
    (deletedByAccountId === null ? null : (ctx.getMember(deletedByAccountId)?.name ?? null));
  return {
    status: resolved,
    move: {
      sourceStatusId: initial.id,
      sourceStatusName: initial.name,
      targetStatusId: resolved.id,
      targetStatusName: resolved.name,
      deletedByAccountId,
      deletedByName,
    },
  };
}

export function taskStatusMoveNotice(
  ctx: WorkspaceMutationContext,
  task: TaskRow,
  move: NonNullable<ResolvedTaskStatusWrite["move"]>,
): TaskStatusMoveNotice {
  return {
    taskId: task.id,
    taskIdentifier: task.identifier ?? formatTaskIdentifier(ctx.workspaceKey, task.number ?? 0),
    sourceStatusId: move.sourceStatusId,
    sourceStatusName: move.sourceStatusName,
    targetStatusId: move.targetStatusId,
    targetStatusName: move.targetStatusName,
    deletedByAccountId: move.deletedByAccountId,
    deletedByName: move.deletedByName,
  };
}
