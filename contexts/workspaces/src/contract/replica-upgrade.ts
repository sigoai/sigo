import { z } from "zod";

import type { WorkspaceMutateInput } from "../sync-contract.ts";

export const WORKSPACE_REPLICA_SCHEMA_VERSION: number = 2;
export const LEGACY_TASK_MOVE_MESSAGE: string =
  "An older Task change needs review because it edits several fields. Open the Task and reapply any missing changes.";

const legacyParentEdit = z.strictObject({
  id: z.string().min(1).max(64),
  parentTaskId: z.string().min(1).max(64).nullable(),
});

/** Upgrades persisted input only, preserving the original idempotency key. */
export function upgradeWorkspaceOutboxMutation(
  input: WorkspaceMutateInput,
): WorkspaceMutateInput | null {
  if (
    input.type !== "tasks.update" ||
    typeof input.payload !== "object" ||
    input.payload === null ||
    !Object.hasOwn(input.payload, "parentTaskId")
  )
    return input;

  const parsed = legacyParentEdit.safeParse(input.payload);
  if (!parsed.success) return null;
  return {
    mutationId: input.mutationId,
    type: "tasks.move",
    payload: {
      ids: [parsed.data.id],
      parentTaskId: parsed.data.parentTaskId,
      keepPositionInParent: true,
    },
  };
}

/** Gives old cached rows provisional order until the current snapshot replaces them. */
export function upgradeCachedWorkspaceRow(
  collection: string,
  row: Record<string, unknown>,
): Record<string, unknown> {
  if (collection !== "tasks" || Object.hasOwn(row, "sortKey")) return row;
  const number = row["number"];
  return {
    ...row,
    sortKey:
      row["parentTaskId"] === null
        ? null
        : `a${String(typeof number === "number" ? number : 0).padStart(20, "0")}V`,
  };
}
