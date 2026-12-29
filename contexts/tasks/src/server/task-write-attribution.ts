import {
  WorkspaceStoreError,
  type WorkspaceMutationContext,
  type WorkspaceMutationHandler,
} from "@sigo/workspaces/server";

import {
  taskWriteAttributionSchema,
  type TaskWriteAttribution,
} from "../domain/task-write-attribution.ts";

export interface TaskEventContext {
  readonly tx: WorkspaceMutationContext["tx"];
  readonly taskWriteAttribution?: TaskWriteAttribution;
}

export function withTaskWriteAttribution(
  handler: WorkspaceMutationHandler,
): WorkspaceMutationHandler {
  return (ctx, payload) => {
    if (
      typeof payload !== "object" ||
      payload === null ||
      (!("via" in payload) && !("reason" in payload))
    ) {
      return handler(ctx, payload);
    }

    const { via, reason, ...input } = payload as Record<string, unknown>;
    const attribution = taskWriteAttributionSchema.safeParse({ via, reason });
    if (!attribution.success) {
      throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid Task write attribution.");
    }
    const taskContext: WorkspaceMutationContext & TaskEventContext = {
      ...ctx,
      taskWriteAttribution: attribution.data,
    };
    return handler(taskContext, input);
  };
}

export function taskWriteVia(ctx: TaskEventContext): string | null {
  return ctx.taskWriteAttribution?.via ?? null;
}
