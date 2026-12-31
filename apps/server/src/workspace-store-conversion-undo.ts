import type { SqliteStore } from "@sigo/sqlite-store";
import { CREATE_MANY_TASKS_MUTATION } from "@sigo/tasks/contract";
import { readTaskDescriptionConversion } from "@sigo/tasks/server";
import { WorkspaceStoreError, type WorkspaceStoreKernel } from "@sigo/workspaces/server";

export async function undoCollabDescriptionConversion(
  store: SqliteStore,
  kernel: WorkspaceStoreKernel,
  taskId: string,
  input: { readonly operationId: string; readonly actorId: string },
) {
  const batch = readTaskDescriptionConversion(store, taskId, input.operationId);
  if (!batch || batch.actorId !== input.actorId) {
    return { kind: "rejected" as const, message: "This creation batch is no longer available." };
  }
  if (batch.undone) return { kind: "undone" as const };
  try {
    await kernel.executeMutation({
      accountId: input.actorId,
      mutationId: `room:description-conversion-undo:${input.operationId}`,
      type: CREATE_MANY_TASKS_MUTATION,
      payload: { undoOperationId: input.operationId },
      internal: true,
    });
    return { kind: "undone" as const };
  } catch (error) {
    if (!(error instanceof WorkspaceStoreError) || error.code === "STORE_UNAVAILABLE") throw error;
    return { kind: "rejected" as const, message: error.message };
  }
}
