import { recoveryTimelineSchema, type RecoveryTimeline } from "@sigo/workspaces/contract";

import type { WorkspaceRoute } from "./workspace-recovery.ts";

export async function writeRecoveryNotice(
  db: D1Database,
  notice: RecoveryTimeline & {
    workspaceId: string;
    operationId: string;
    recoveryGeneration: number;
  },
): Promise<void> {
  const { pointAt, frozenAt, updatedAt } = recoveryTimelineSchema.parse(notice);
  const result = await db
    .prepare(`INSERT INTO workspace_recovery_notices
    (workspace_id, operation_id, recovery_generation, point_at, frozen_at, updated_at)
    VALUES (?,?,?,?,?,?) ON CONFLICT (workspace_id,recovery_generation)
    DO UPDATE SET updated_at=max(updated_at,excluded.updated_at)
    WHERE operation_id=excluded.operation_id AND point_at=excluded.point_at AND frozen_at=excluded.frozen_at`)
    .bind(
      notice.workspaceId,
      notice.operationId,
      notice.recoveryGeneration,
      pointAt,
      frozenAt,
      updatedAt,
    )
    .run();
  if (result.meta.changes !== 1) throw new Error("Recovery window changed. Check the operation.");
}

export async function readRecoveryNotice(
  db: D1Database,
  route: WorkspaceRoute,
): Promise<RecoveryTimeline | undefined> {
  if (!route.operationId) return undefined;
  const next = route.phase === "freezing" || route.phase === "frozen";
  const row = await db
    .prepare(`SELECT point_at pointAt, frozen_at frozenAt, updated_at updatedAt
    FROM workspace_recovery_notices WHERE workspace_id=? AND operation_id=? AND recovery_generation ${next ? ">" : "="} ? ORDER BY recovery_generation DESC LIMIT 1`)
    .bind(route.workspaceId, route.operationId, route.recoveryGeneration)
    .first();
  return recoveryTimelineSchema.safeParse(row).data;
}
