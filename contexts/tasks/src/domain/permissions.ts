import type { WorkspaceRole } from "@sigo/workspaces/contract";

// Role and restoration permission rules for Workspace Tasks (Decision 0124).

/** Days a soft-deleted Task remains restorable before permanent purge. */
export const TASK_RESTORE_WINDOW_DAYS = 30;

/** Soft-deleted Task restore window in milliseconds (30 days). */
export const TASK_RESTORE_WINDOW_MS: number = TASK_RESTORE_WINDOW_DAYS * 24 * 60 * 60 * 1000;

/**
 * Owner and Member may create, edit, and delete Tasks; what a Guest may
 * send, such as comments, reactions and follows, is `minimumRole: "guest"` in the sync contract (ADR-0112).
 */
export function canMutateTasks(role: WorkspaceRole): boolean {
  return role === "owner" || role === "member";
}

/** Only active Workspace Owners and Members may be assigned as a Task assignee (never Guests). */
export function canBeTaskAssignee(role: WorkspaceRole | null): boolean {
  return role === "owner" || role === "member";
}

/** Epoch milliseconds until which a Task deleted at `deletedAt` may be restored. */
export function taskRestoreDeadline(deletedAt: number): number {
  return deletedAt + TASK_RESTORE_WINDOW_MS;
}

export interface CanRestoreTaskInput {
  readonly actorAccountId: string;
  readonly actorRole: WorkspaceRole;
  readonly deletedBy: string | null;
  readonly deletedAt: number;
  readonly now: number;
}

/**
 * True when `actorAccountId` is allowed to restore a soft-deleted Task at `now`:
 * within the 30-day restore window AND either the Workspace Owner or the Member who deleted it (Decision 0124).
 */
export function canRestoreTask(input: CanRestoreTaskInput): boolean {
  if (!canMutateTasks(input.actorRole)) return false;
  if (input.now >= taskRestoreDeadline(input.deletedAt)) return false;
  if (input.actorRole === "owner") return true;
  return input.deletedBy !== null && input.deletedBy === input.actorAccountId;
}
