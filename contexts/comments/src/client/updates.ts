import type { WorkspaceSyncSession } from "@sigo/workspaces/client";
import { uuidv7 } from "@sigo/workspaces/contract";

import {
  MARK_UPDATES_READ_MUTATION,
  MAX_UPDATES_READ_AT_ONCE,
  COMMENT_UPDATES_COLLECTION,
  UNDO_MARK_UPDATES_READ_MUTATION,
  type MarkUpdatesReadInput,
  type SubjectUpdate,
  type UndoMarkUpdatesReadInput,
} from "../contract/updates.ts";

interface ReadBatch {
  readonly mutationId: string;
  readonly updates: readonly SubjectUpdate[];
  readonly confirmed: Promise<unknown>;
}

function markBatch(session: WorkspaceSyncSession, updates: readonly SubjectUpdate[]): ReadBatch {
  const mutationId = uuidv7();
  const payload: MarkUpdatesReadInput = {
    subjects: updates.map(({ subject }) => subject),
    through: Math.max(...updates.map(({ through }) => through)),
  };
  const confirmed = session.mutate({
    mutationId,
    type: MARK_UPDATES_READ_MUTATION,
    payload,
    // Reading does not settle a review, so it goes on to wait here as well.
    optimistic: updates.flatMap(({ id, waiting }) =>
      waiting?.reason === "review"
        ? []
        : [{ collection: COMMENT_UPDATES_COLLECTION, op: "delete" as const, id }],
    ),
  });
  return { mutationId, updates, confirmed };
}

/**
 * Reads these updates at once, here and on every other device of the person. What arrives later stays
 * unread. `undo` makes them unread again.
 */
export function markUpdatesReadOptimistically(
  session: WorkspaceSyncSession,
  updates: readonly SubjectUpdate[],
): {
  readonly mutationId: string;
  readonly confirmed: Promise<unknown>;
  readonly undo: () => Promise<unknown>;
} {
  const batches: ReadBatch[] = [];
  for (let start = 0; start < updates.length; start += MAX_UPDATES_READ_AT_ONCE)
    batches.push(markBatch(session, updates.slice(start, start + MAX_UPDATES_READ_AT_ONCE)));
  return {
    mutationId: batches[0]?.mutationId ?? uuidv7(),
    confirmed: Promise.all(batches.map(({ confirmed }) => confirmed)),
    undo: () => Promise.all(batches.map((batch) => undoBatch(session, batch))),
  };
}

function undoBatch(
  session: WorkspaceSyncSession,
  { mutationId, updates }: ReadBatch,
): Promise<unknown> {
  const payload: UndoMarkUpdatesReadInput = { operationId: mutationId };
  return session.mutate({
    mutationId: uuidv7(),
    type: UNDO_MARK_UPDATES_READ_MUTATION,
    payload,
    optimistic: updates.map((item) => ({
      collection: COMMENT_UPDATES_COLLECTION,
      op: "upsert" as const,
      item,
    })),
  });
}
