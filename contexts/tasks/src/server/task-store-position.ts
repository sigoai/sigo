import type { SqliteExecutor } from "@sigo/sqlite-store";
import { WorkspaceStoreError } from "@sigo/workspaces/server";
import { z } from "zod";

import { orderTaskInsertion } from "../contract.ts";

const siblingSchema = z.object({ id: z.string(), subTaskOrderKey: z.string() });

export function taskInsertionKeys(
  tx: SqliteExecutor,
  parentId: string | null,
  ids: ReadonlySet<string>,
  beforeTaskId?: string,
): Array<string | null> {
  if (parentId === null) {
    if (beforeTaskId !== undefined) {
      throw new WorkspaceStoreError("INVALID_MUTATION", "Only sub-tasks can be ordered.");
    }
    return Array.from(ids, () => null);
  }
  const siblings = tx
    .all(
      `SELECT id, sub_task_order_key AS subTaskOrderKey FROM tasks WHERE parent_task_id = ? AND deleted_at IS NULL`,
      parentId,
    )
    .map((row) => siblingSchema.parse(row))
    .filter(({ id }) => !ids.has(id));
  const keys = orderTaskInsertion(siblings, ids.size, beforeTaskId);
  if (!keys) {
    throw new WorkspaceStoreError("CONFLICT", "The sibling position is no longer available.");
  }
  return keys;
}
