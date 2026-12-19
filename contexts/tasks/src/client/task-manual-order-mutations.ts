import type { WorkspaceSyncSession } from "@sigo/workspaces/client";
import { uuidv7 } from "@sigo/workspaces/contract";

import { moveTaskResultSchema, TASKS_COLLECTION, type MoveTaskResult } from "../contract.ts";
import {
  MANUAL_ORDER_TASKS_MUTATION,
  manualTaskOrderInputSchema,
  type ManualTaskOrderInput,
  type ManualPosition,
} from "../contract/task-manual-order.ts";

export function moveManualTaskOrderOptimistically(
  session: WorkspaceSyncSession,
  input: ManualTaskOrderInput,
  undoPositions: readonly ManualPosition[] = [],
): { readonly mutationId: string; readonly confirmed: Promise<MoveTaskResult> } {
  const mutationId = uuidv7();
  const positions = "positions" in input ? input.positions : undoPositions;
  const confirmed = session
    .mutate({
      mutationId,
      type: MANUAL_ORDER_TASKS_MUTATION,
      payload: manualTaskOrderInputSchema.parse(input),
      optimistic: positions.map(({ id, manualOrderKey }) => ({
        collection: TASKS_COLLECTION,
        op: "patch",
        id,
        patch: { manualOrderKey },
      })),
    })
    .then((ack) => moveTaskResultSchema.parse(ack.result));
  return { mutationId, confirmed };
}
