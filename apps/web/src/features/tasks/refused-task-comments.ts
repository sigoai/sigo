import {
  parseDeletedTaskConflict,
  taskCommentThreadsCollectionDescriptor,
  tasksCollectionDescriptor,
} from "@sigo/tasks/client";
import { POST_TASK_COMMENT_MUTATION } from "@sigo/tasks/contract";
import {
  isOutdatedWorkspaceChange,
  type WorkspaceMutationRejection,
  type WorkspaceSyncSession,
} from "@sigo/workspaces/client";
import { useEffect, useEffectEvent } from "react";
import { z } from "zod";

import type { ReturnedTaskComment, TaskCommentDraftStore } from "./task-comment-drafts.ts";
import type { TaskToastNotice } from "./workspace-tasks-sync-helpers.ts";

// A comment that is refused for good gives its text back to the field it came from (decision 0215, ADR-0112). The outbox
// keeps the change until its text is in the draft, so a crash between the two loses nothing.

/** Changes that carry text from a comment field. The outbox does not drop them when they are refused. */
export const TASK_COMMENT_TEXT_MUTATIONS: ReadonlySet<string> = new Set([
  POST_TASK_COMMENT_MUTATION,
]);

// Loose, because an older or newer version of Sigo may have written it.
const postedSchema = z.union([
  z.object({ taskId: z.string().min(1), body: z.string().min(1) }),
  z.object({ threadId: z.string().min(1), body: z.string().min(1) }),
]);

const STILL_HERE = "Your text is still here.";
export const COMMENT_NOT_SAVED_PROBLEM = `Not posted. Sigo could not save it. ${STILL_HERE}`;

function problemOf(rejection: WorkspaceMutationRejection, isReply: boolean): string {
  const why = () => {
    if (isOutdatedWorkspaceChange(rejection)) return "It was written before Sigo was updated.";
    if (parseDeletedTaskConflict(rejection)) return "The Task was deleted.";
    if (rejection.code === "NOT_FOUND")
      return isReply ? "This discussion no longer exists." : "This Task no longer exists.";
    if (rejection.code === "FORBIDDEN" || rejection.code === "GUEST_READ_ONLY")
      return "You may not comment here.";
    return null;
  };
  const reason = why();
  return reason ? `Not posted. ${reason} ${STILL_HERE}` : COMMENT_NOT_SAVED_PROBLEM;
}

/** The text of a refused change and the field it came from, or null for every other change. */
export function refusedTaskComment(
  rejection: WorkspaceMutationRejection,
  taskOfThread: (threadId: string) => string | undefined = () => undefined,
): ReturnedTaskComment | null {
  if (!TASK_COMMENT_TEXT_MUTATIONS.has(rejection.type)) return null;
  const posted = postedSchema.safeParse(rejection.payload).data;
  if (!posted) return null;
  const { mutationId } = rejection;
  const isReply = "threadId" in posted;
  return {
    mutationId,
    target: isReply ? `thread:${posted.threadId}` : `task:${posted.taskId}`,
    taskId: isReply
      ? (parseDeletedTaskConflict(rejection)?.taskId ?? taskOfThread(posted.threadId) ?? null)
      : posted.taskId,
    text: posted.body,
    problem: problemOf(rejection, isReply),
  };
}

/** Tabs share the outbox and the drafts, so one of them moves the texts at a time. */
async function oneTabAtATime<T>(workspaceId: string, move: () => Promise<T>): Promise<T> {
  // Only a secure page has locks. Without them a draft still knows what it got back.
  const locks: LockManager | undefined = navigator.locks;
  return locks ? locks.request(`sigo:refused-task-comments:${workspaceId}`, move) : move();
}

/** Moves the text of every kept refusal to its draft, oldest first, and returns what it moved. */
export async function giveBackRefusedComments(
  session: WorkspaceSyncSession,
  drafts: TaskCommentDraftStore,
): Promise<readonly WorkspaceMutationRejection[]> {
  const threads = session.getCollection(taskCommentThreadsCollectionDescriptor);
  const isOver = () => ["closed", "revoked"].includes(session.getStatus());
  return oneTabAtATime(session.workspaceId, async () => {
    const moved: WorkspaceMutationRejection[] = [];
    for (const rejection of (await session.listArchivedMutations?.()) ?? []) {
      const comment = refusedTaskComment(rejection, (id) => threads.get(id)?.taskId);
      // Signing out or leaving has just removed the drafts from this device.
      if (isOver()) break;
      if (!comment) continue;
      const kept = drafts.giveBack(comment);
      moved.push(rejection);
      if (kept) await session.discardArchivedMutation?.(rejection.mutationId);
    }
    return moved;
  });
}

/** Says it on every page but the one of the Task, where the text itself is back. */
function noticeOf(
  session: WorkspaceSyncSession,
  rejection: WorkspaceMutationRejection,
  onCopied: () => void,
): Omit<TaskToastNotice, "id"> | null {
  const threads = session.getCollection(taskCommentThreadsCollectionDescriptor);
  const comment = refusedTaskComment(rejection, (id) => threads.get(id)?.taskId);
  if (!comment) return null;
  const aboutTaskId = comment.taskId ?? undefined;
  const deleted = parseDeletedTaskConflict(rejection);
  if (deleted)
    return {
      kind: "rejected",
      message: "Your comment was not posted",
      detail: `${deleted.identifier} was deleted by ${deleted.deletedByName}.`,
      aboutTaskId,
      undoable: false,
      action: {
        label: "Copy text",
        onSelect: () => {
          void navigator.clipboard.writeText(comment.text).then(onCopied, () => {
            // The browser refused clipboard access; the notice stays open for another try.
          });
        },
      },
    };
  const task = comment.taskId
    ? session.getCollection(tasksCollectionDescriptor).get(comment.taskId)
    : undefined;
  return {
    kind: "rejected",
    message: "Your comment was not posted",
    detail: `Open ${task?.identifier ?? "the Task"} to post it again. Your text is still there.`,
    aboutTaskId,
    undoable: false,
  };
}

export function useRefusedTaskComments(
  session: WorkspaceSyncSession | null,
  drafts: TaskCommentDraftStore,
  showToast: (notice: Omit<TaskToastNotice, "id">) => void,
): void {
  const tell = useEffectEvent(
    (from: WorkspaceSyncSession, rejection: WorkspaceMutationRejection) => {
      const notice = noticeOf(from, rejection, () =>
        showToast({ kind: "info", message: "Comment copied", undoable: false }),
      );
      if (notice) showToast(notice);
    },
  );
  const giveBack = useEffectEvent((from: WorkspaceSyncSession) =>
    giveBackRefusedComments(from, drafts).catch(() => {
      // The replica is closed or blocked. The outbox keeps the texts for the next start.
      return [];
    }),
  );

  useEffect(() => {
    if (!session) return;
    let over = false;
    // What the last run of Sigo could not finish, and what an older version wrote.
    void session.localReady
      .then(() => (over ? [] : giveBack(session)))
      .then((moved) => {
        for (const rejection of moved) if (!over) tell(session, rejection);
      });
    const stop = session.onMutationRejected((rejection) => {
      if (!TASK_COMMENT_TEXT_MUTATIONS.has(rejection.type)) return;
      void giveBack(session);
      tell(session, rejection);
    });
    return () => {
      over = true;
      stop();
    };
  }, [session]);
}
