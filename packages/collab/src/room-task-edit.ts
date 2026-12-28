import { fromBase64, toBase64 } from "lib0/buffer";
import * as Y from "yjs";

import type { DocumentEditHost } from "./room-document-edit.ts";
import type { RoomSnapshots } from "./room-snapshots.ts";
import type { CollabRoomIdentity } from "./room-support.ts";
import { markdownToYjsState, yjsStateToMarkdown } from "./schema.ts";
import { buildReplaceDocumentUpdate, yDocToMarkdown } from "./server.ts";

export interface TaskEditHost extends DocumentEditHost {
  snapshots: RoomSnapshots;
  storage: DurableObjectStorage;
  hasReceipt(identity: CollabRoomIdentity, mutationId: string, accountId: string): Promise<boolean>;
}

export interface TaskEdit {
  mutationId: string;
  accountId: string;
  markdown: string;
  expected: string;
}

export type TaskEditResult<T> =
  | { kind: "committed"; result: T }
  | { kind: "conflict" | "unavailable" | "too_large" };

/** Runs inside the Task room's write queue with the live document held through the Workspace commit. */
export async function applyTaskEdit<T>(
  host: TaskEditHost,
  input: TaskEdit,
  commit: () => Promise<T>,
): Promise<TaskEditResult<T>> {
  const identity = host.resolveIdentity();
  if (identity?.entityType !== "task" || host.isPurged()) return { kind: "unavailable" };
  if (host.collabStorage.taskEdits.read()) await finishTaskEdit(host);
  if (host.collabStorage.descriptionConversions.preparedUndoId()) return { kind: "unavailable" };
  const admission = await host.admitMember(identity, input.accountId);
  if (!admission.allowed || admission.role === "guest") return { kind: "unavailable" };
  await host.registerRoomWithWorkspace(identity);
  await host.snapshots.flushIfDirty(host.now());
  const live = yDocToMarkdown(host.document);
  if (live !== input.expected && live !== yjsStateToMarkdown(markdownToYjsState(input.expected))) {
    return { kind: "conflict" };
  }
  const replacement = buildReplaceDocumentUpdate(host.document, input.markdown);
  if (replacement.mergedBytes > host.maxStateBytes()) return { kind: "too_large" };
  const alarm = await host.storage.getAlarm();
  const retryAt = host.now() + 5_000;
  if (alarm === null || alarm > retryAt) await host.storage.setAlarm(retryAt);
  host.collabStorage.taskEdits.prepare({
    mutationId: input.mutationId,
    accountId: input.accountId,
    update: toBase64(replacement.update),
  });
  try {
    return { kind: "committed", result: await commit() };
  } finally {
    await finishTaskEdit(host);
  }
}

/** Recover a committed edit after an interrupted reply, or discard a rejected one. */
export async function finishTaskEdit(host: TaskEditHost): Promise<void> {
  const pending = host.collabStorage.taskEdits.read();
  const identity = host.resolveIdentity();
  if (!pending || identity?.entityType !== "task" || host.isPurged()) return;
  if (!(await host.hasReceipt(identity, pending.mutationId, pending.accountId))) {
    host.collabStorage.taskEdits.clear();
    return;
  }
  const update = fromBase64(pending.update);
  const now = host.now();
  host.collabStorage.appendUpdate({
    update,
    actorAccountId: pending.accountId,
    now,
    finishTaskEdit: true,
  });
  Y.applyUpdate(host.document, update, "task-description-edit");
  await host.snapshots.scheduleAlarmForPendingWork(now);
}
