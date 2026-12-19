import { z } from "zod";

import type { WorkspaceMutateInput } from "../sync-contract.ts";

export const WORKSPACE_REPLICA_SCHEMA_VERSION: number = 6;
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

/** Renames the cached Task order without adding fields to a partial update. */
export function upgradeCachedWorkspacePatch(
  collection: string,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  if (collection !== "tasks" || !Object.hasOwn(patch, "sortKey")) return patch;
  const { sortKey, ...current } = patch;
  return {
    ...current,
    ...(!Object.hasOwn(current, "subTaskOrderKey") && { subTaskOrderKey: sortKey }),
  };
}

/** Gives old Task rows provisional order and an empty label set until the current snapshot arrives. */
export function upgradeCachedWorkspaceRow(
  collection: string,
  row: Record<string, unknown>,
): Record<string, unknown> {
  if (collection !== "tasks") return row;
  const current = upgradeCachedWorkspacePatch(collection, row);
  const number = row["number"];
  const priority = ["urgent", "high", "medium", "low", "none"].indexOf(String(row["priority"]));
  const updated = typeof row["updatedAt"] === "number" ? row["updatedAt"] : 0;
  const taskNumber = typeof number === "number" ? number : Number.MAX_SAFE_INTEGER;
  const provisionalManualKey = `a${priority < 0 ? 4 : priority}${String(Number.MAX_SAFE_INTEGER - updated).padStart(16, "0")}${String(Number.MAX_SAFE_INTEGER - taskNumber).padStart(16, "0")}V`;
  return {
    ...current,
    ...(!Object.hasOwn(row, "manualOrderKey") && { manualOrderKey: provisionalManualKey }),
    ...(!Object.hasOwn(current, "subTaskOrderKey") && {
      subTaskOrderKey:
        row["parentTaskId"] === null
          ? null
          : `a${String(typeof number === "number" ? number : 0).padStart(20, "0")}V`,
    }),
    ...(!Object.hasOwn(row, "labelIds") && { labelIds: [] }),
  };
}
