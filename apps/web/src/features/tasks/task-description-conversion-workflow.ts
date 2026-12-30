import { CollabOfflineSyncError, syncOfflineCollabDocument } from "@sigo/collab/client";
import {
  COLLAB_CONTRACT_HEADER,
  COLLAB_CONTRACT_VERSION,
  collabDescriptionConversionPath,
  type SelectedDescriptionEntry,
  descriptionConversionResponseSchema,
  descriptionConversionSourceSchema,
  formatTaskDescriptionRoomId,
} from "@sigo/collab/schema";
import { createTasksOptimistically } from "@sigo/tasks/client";
import { createTaskBatchItemSchema, MAX_CREATE_TASK_BATCH_SIZE } from "@sigo/tasks/contract";
import {
  WorkspaceSyncMutationRejectedError,
  type WorkspaceSyncSession,
} from "@sigo/workspaces/client";
import { uuidv7 } from "@sigo/workspaces/contract";

import { parseSubTaskLines } from "./sub-task-paste.ts";
import type { TaskDescriptionConversionIntent } from "./task-description-conversion-storage.ts";

export interface DescriptionConversionOptions {
  readonly workspaceId: string;
  readonly serviceOrigin: string;
  readonly accountId: string;
  readonly session: WorkspaceSyncSession;
  readonly getToken: () => Promise<string>;
}

export function planDescriptionConversion(
  taskId: string,
  selection: readonly SelectedDescriptionEntry[],
): TaskDescriptionConversionIntent | null {
  const rows = parseSubTaskLines(
    selection.map(({ text, listDepth }) => "    ".repeat(listDepth) + text),
  );
  if (rows.length === 0) return null;
  if (rows.length > MAX_CREATE_TASK_BATCH_SIZE) {
    throw new Error(`Select up to ${MAX_CREATE_TASK_BATCH_SIZE} items to convert at a time.`);
  }

  const ids = rows.map(() => uuidv7());
  const tasks = rows.map(({ title, parentIndex }, index) => ({
    id: ids[index],
    title,
    parentTaskId: parentIndex === null ? taskId : ids[parentIndex],
  }));
  const parsedTasks = createTaskBatchItemSchema.array().safeParse(tasks);
  if (!parsedTasks.success)
    throw new Error("Each selected item needs a title of 1 to 500 characters.");
  const source = descriptionConversionSourceSchema.safeParse({
    taskId,
    entries: rows.flatMap(({ lineIndex }) => selection[lineIndex]?.source ?? []),
  });
  if (!source.success)
    throw new Error("Could not capture this selection. Select the description text again.");

  return {
    id: uuidv7(),
    taskId,
    at: Date.now(),
    phase: "create",
    create: { tasks: parsedTasks.data, source: source.data },
  };
}

export async function advanceDescriptionConversion(
  options: DescriptionConversionOptions,
  intent: TaskDescriptionConversionIntent,
  signal: AbortSignal,
): Promise<TaskDescriptionConversionIntent | null> {
  if (intent.phase === "create" && intent.create) {
    const { create, ...existing } = intent;
    try {
      const confirmed = await createTasksOptimistically(options.session, {
        tasks: create.tasks,
        conversion: create.source,
        actorAccountId: options.accountId,
        mutationId: intent.id,
        resume: true,
        now: intent.at,
      }).confirmed;
      if (confirmed.purged) return { ...existing, phase: "source_conflict", canUndo: false };
      return {
        ...existing,
        phase: "replace",
        winner: confirmed.operationId,
        taskIds: confirmed.tasks.map(({ task }) => task.id),
      };
    } catch (error) {
      if (!(error instanceof WorkspaceSyncMutationRejectedError)) throw error;
      return { ...existing, phase: "rejected", message: error.message };
    }
  }

  if ((intent.phase !== "replace" && intent.phase !== "undo") || !intent.winner) return intent;
  const roomId = formatTaskDescriptionRoomId(intent.taskId);
  if (intent.phase === "replace") {
    // Flush the existing offline Yjs outbox before comparing rich selection anchors on the room.
    try {
      await syncOfflineCollabDocument({ ...options, roomId, signal });
    } catch (error) {
      if (!(error instanceof CollabOfflineSyncError) || error.code === "network") throw error;
      if (error.code === "not_found") {
        return { ...intent, phase: "source_conflict", canUndo: false };
      }
      throw error;
    }
  }

  const token = await options.getToken();
  if (!token) throw new Error("Could not authorize description conversion.");
  const path = collabDescriptionConversionPath(options.workspaceId, roomId);
  const response = await fetch(options.serviceOrigin + path, {
    method: "POST",
    headers: {
      [COLLAB_CONTRACT_HEADER]: String(COLLAB_CONTRACT_VERSION),
      "x-sigo-recovery-generation": String(intent.recoveryGeneration ?? 1),
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ operationId: intent.winner, action: intent.phase }),
    signal,
  });
  if (response.status === 404) {
    return { ...intent, phase: "source_conflict", canUndo: false };
  }
  const result = descriptionConversionResponseSchema.parse(await response.json());
  switch (result.kind) {
    case "undone":
      return null;
    case "replaced":
    case "source_conflict":
      return { ...intent, phase: result.kind, canUndo: result.canUndo };
    case "rejected":
      return { ...intent, phase: "rejected", message: result.message, canUndo: false };
  }
}
