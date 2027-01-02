import type { SqliteExecutor } from "@sigo/sqlite-store";
import { z } from "zod";

import { uuidv7 } from "../domain/uuidv7.ts";
import type { PinnedProject } from "../project-contract.ts";
import {
  PROJECT_PINS_COLLECTION,
  pinnedProjectsSchema,
  projectPinSchema,
  setProjectPinInputSchema,
  type ProjectPin,
} from "../project-pin-contract.ts";
import {
  WorkspaceStoreError,
  type WorkspaceMutationContext,
  type WorkspaceSystemTxContext,
} from "./workspace-store-kernel.ts";

export function readPinnedProjects(tx: SqliteExecutor, accountId: string): PinnedProject[] {
  return pinnedProjectsSchema.parse(
    tx.all(
      `SELECT p.id, p.name, p.short_id AS shortId, p.icon, p.color
     FROM project_pins AS pin JOIN projects AS p ON p.id = pin.project_id
     WHERE pin.account_id = ? AND p.deleted_at IS NULL ORDER BY pin.id`,
      accountId,
    ),
  );
}

export function readProjectPins(tx: SqliteExecutor, accountId: string): ProjectPin[] {
  return tx
    .all("SELECT id, project_id AS projectId FROM project_pins WHERE account_id = ?", accountId)
    .map((row) => projectPinSchema.parse(row));
}

export function setProjectPin(ctx: WorkspaceMutationContext, raw: unknown): { pinned: boolean } {
  const input = setProjectPinInputSchema.safeParse(raw);
  if (!input.success)
    throw new WorkspaceStoreError("INVALID_MUTATION", "Choose a Project to pin or unpin.");
  const { projectId, pinned } = input.data;
  const accountId = ctx.actorAccountId;
  if (!ctx.tx.get("SELECT 1 FROM projects WHERE id = ? AND deleted_at IS NULL", projectId)) {
    throw new WorkspaceStoreError("NOT_FOUND", "Choose an active Project in this Workspace.");
  }
  if (pinned) {
    const id = uuidv7(ctx.now);
    const inserted = ctx.tx.get(
      "INSERT INTO project_pins (account_id, project_id, id) VALUES (?, ?, ?) ON CONFLICT(account_id, project_id) DO NOTHING RETURNING id",
      accountId,
      projectId,
      id,
    );
    if (inserted)
      ctx.emitChange({
        collection: PROJECT_PINS_COLLECTION,
        op: "upsert",
        entityId: id,
        payload: { id, projectId },
        audienceAccountId: accountId,
        neverShared: true,
      });
  } else {
    removeProjectPins(ctx, { accountId, projectId });
  }
  return { pinned };
}

const removedPin = z.object({ id: z.uuid(), account_id: z.string() });

export function removeProjectPins(
  ctx: Pick<WorkspaceSystemTxContext, "tx" | "emitChange">,
  scope: { accountId: string; projectId?: string } | { projectId: string; accountId?: never },
): void {
  const rows =
    scope.accountId === undefined
      ? ctx.tx.all(
          "DELETE FROM project_pins WHERE project_id = ? RETURNING id, account_id",
          scope.projectId,
        )
      : scope.projectId === undefined
        ? ctx.tx.all(
            "DELETE FROM project_pins WHERE account_id = ? RETURNING id, account_id",
            scope.accountId,
          )
        : ctx.tx.all(
            "DELETE FROM project_pins WHERE account_id = ? AND project_id = ? RETURNING id, account_id",
            scope.accountId,
            scope.projectId,
          );
  for (const row of rows) {
    const { id, account_id } = removedPin.parse(row);
    ctx.emitChange({
      collection: PROJECT_PINS_COLLECTION,
      op: "delete",
      entityId: id,
      payload: null,
      audienceAccountId: account_id,
      neverShared: true,
    });
  }
}
