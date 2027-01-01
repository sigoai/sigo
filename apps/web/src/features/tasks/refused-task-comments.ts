import { parseDeletedCommentConflict } from "@sigo/comments/client";
import {
  documentCommentAnchorSchema,
  type CommentSubject,
  DELETE_COMMENT_MUTATION,
  RESTORE_COMMENT_MUTATION,
  EDIT_COMMENT_MUTATION,
  POST_COMMENT_MUTATION,
} from "@sigo/comments/contract";
import { deletedDocumentConflictDataSchema } from "@sigo/documents/contract";
import { parseDeletedTaskConflict, tasksCollectionDescriptor } from "@sigo/tasks/client";
import { DECIDE_TASK_DELIVERY_MUTATION } from "@sigo/tasks/contract";
import {
  isOutdatedWorkspaceChange,
  type WorkspaceMutationRejection,
  type WorkspaceSyncSession,
} from "@sigo/workspaces/client";
import { useEffect, useEffectEvent } from "react";
import { z } from "zod";

import { copyText } from "../../ui/lib/clipboard.ts";
import {
  readDraftTarget,
  type ReturnedTaskComment,
  type TaskCommentDraftStore,
  type TaskCommentDraftTarget,
} from "./task-comment-drafts.ts";
import { subjectOfCommentTarget } from "./task-comment-place.ts";
import type { TaskToastNotice } from "./workspace-tasks-sync-helpers.ts";

// A comment that is refused for good gives its text back to the field it came from (decision 0215, ADR-0112). The outbox
// keeps the change until its text is in the draft, so a crash between the two loses nothing.

/** Changes that can carry text from a field. The outbox does not drop them when they are refused. */
export const TASK_COMMENT_TEXT_MUTATIONS: ReadonlySet<string> = new Set([
  POST_COMMENT_MUTATION,
  EDIT_COMMENT_MUTATION,
  DECIDE_TASK_DELIVERY_MUTATION,
]);

// Loose, because an older or newer version of Sigo may have written it.
const postedSchema = z.union([
  z.object({
    id: z.string().min(1),
    subject: z.object({ kind: z.literal("document"), id: z.string().min(1) }),
    anchor: documentCommentAnchorSchema,
    body: z.string().min(1),
  }),
  z.object({
    subject: z.object({ kind: z.literal("task"), id: z.string().min(1) }),
    body: z.string().min(1),
  }),
  z.object({ threadId: z.string().min(1), body: z.string().min(1) }),
]);
const editedSchema = z.object({ id: z.string().min(1), body: z.string().min(1) });
/** `Request changes`. `Accept` has no text. */
const changesSchema = z.object({ taskId: z.string().min(1), feedback: z.string().min(1) });

/** What was written, and the field it came from. */
function writtenIn({ type, payload }: WorkspaceMutationRejection) {
  if (type === EDIT_COMMENT_MUTATION) {
    const edited = editedSchema.safeParse(payload).data;
    return edited && { target: `comment:${edited.id}` as const, text: edited.body };
  }
  if (type === DECIDE_TASK_DELIVERY_MUTATION) {
    const asked = changesSchema.safeParse(payload).data;
    return asked && { target: `review:${asked.taskId}` as const, text: asked.feedback };
  }
  if (type !== POST_COMMENT_MUTATION) return undefined;
  const posted = postedSchema.safeParse(payload).data;
  if (!posted) return undefined;
  if ("anchor" in posted)
    return {
      target: `document:${posted.id}` as const,
      subject: posted.subject,
      anchor: posted.anchor,
      text: posted.body,
    };
  return "threadId" in posted
    ? { target: `thread:${posted.threadId}` as const, text: posted.body }
    : { target: `task:${posted.subject.id}` as const, text: posted.body };
}

const STILL_HERE = "Your text is still here.";
export const COMMENT_NOT_SAVED_PROBLEM = `Not posted. Sigo could not save it. ${STILL_HERE}`;
export const EDIT_NOT_SAVED_PROBLEM = `Not saved. Sigo could not save it. ${STILL_HERE}`;

function deletedDocument(rejection: WorkspaceMutationRejection) {
  return deletedDocumentConflictDataSchema.safeParse(rejection.data).data;
}

function reviewProblemOf(rejection: WorkspaceMutationRejection): string {
  if (isOutdatedWorkspaceChange(rejection))
    return "Not sent. It was written before Sigo was updated.";
  // The Service says what came in between, or who decides now.
  return `Not sent. ${rejection.reason || "Sigo could not save it."}`;
}

function problemOf(rejection: WorkspaceMutationRejection, target: TaskCommentDraftTarget): string {
  const { kind } = readDraftTarget(target);
  if (kind === "review") return reviewProblemOf(rejection);
  const isEdit = kind === "comment";
  const why = () => {
    if (isOutdatedWorkspaceChange(rejection)) return "It was written before Sigo was updated.";
    if (kind === "document" && rejection.code === "NOT_FOUND")
      return "This Document no longer exists.";
    if (deletedDocument(rejection)) return "The Document was deleted.";
    if (parseDeletedTaskConflict(rejection)) return "The Task was deleted.";
    if (parseDeletedCommentConflict(rejection)) return "The comment was deleted.";
    if (rejection.code === "NOT_FOUND" && isEdit) return "This comment no longer exists.";
    if (rejection.code === "NOT_FOUND")
      return kind === "thread"
        ? "This discussion no longer exists."
        : "This Task no longer exists.";
    if (rejection.code === "FORBIDDEN" || rejection.code === "GUEST_READ_ONLY")
      return isEdit ? "You may not edit this comment." : "You may not comment here.";
    return null;
  };
  const reason = why();
  if (!reason) return isEdit ? EDIT_NOT_SAVED_PROBLEM : COMMENT_NOT_SAVED_PROBLEM;
  return `${isEdit ? "Not saved" : "Not posted"}. ${reason} ${STILL_HERE}`;
}

/** Its subject is null when neither the refusal nor this device can name it. */
type RefusedTaskComment = Omit<ReturnedTaskComment, "taskId"> & {
  readonly subject: CommentSubject | null;
};

/**
 * The text of a refused change and the field it came from, or null for every other change. The refusal of
 * a reply or an edit may not name the subject.
 */
export function refusedTaskComment(
  rejection: WorkspaceMutationRejection,
): RefusedTaskComment | null {
  const written = writtenIn(rejection);
  if (!written) return null;
  const { target } = written;
  const { kind, id } = readDraftTarget(target);
  const deletedTask = parseDeletedTaskConflict(rejection);
  const document = deletedDocument(rejection);
  const subject: CommentSubject | null =
    written.subject ??
    (kind === "task" || kind === "review"
      ? { kind: "task", id }
      : document
        ? { kind: "document", id: document.documentId }
        : deletedTask
          ? { kind: "task", id: deletedTask.taskId }
          : (parseDeletedCommentConflict(rejection)?.subject ?? null));
  return {
    ...written,
    mutationId: rejection.mutationId,
    subject,
    problem: problemOf(rejection, target),
  };
}

async function resolveRefusedComment(
  session: WorkspaceSyncSession,
  rejection: WorkspaceMutationRejection,
): Promise<RefusedTaskComment | null> {
  const comment = refusedTaskComment(rejection);
  if (!comment || comment.subject !== null) return comment;
  return { ...comment, subject: await subjectOfCommentTarget(session, comment.target) };
}

/** Tabs share the outbox and the drafts, so one of them moves the texts at a time. */
async function oneTabAtATime<T>(workspaceId: string, move: () => Promise<T>): Promise<T> {
  // Only a secure page has locks. Without them a draft still knows what it got back.
  const locks: LockManager | undefined = navigator.locks;
  return locks ? locks.request(`sigo:refused-task-comments:${workspaceId}`, move) : move();
}

/**
 * Moves the text of every kept refusal to its draft, oldest first, and returns what this start has to tell.
 * A text whose subject is not known would be in a draft that no page shows, so the outbox keeps it.
 */
export async function giveBackRefusedComments(
  session: WorkspaceSyncSession,
  drafts: TaskCommentDraftStore,
): Promise<readonly WorkspaceMutationRejection[]> {
  const isOver = () => ["closed", "revoked"].includes(session.getStatus());
  return oneTabAtATime(session.workspaceId, async () => {
    const told: WorkspaceMutationRejection[] = [];
    for (const rejection of (await session.listArchivedMutations?.()) ?? []) {
      const comment = await resolveRefusedComment(session, rejection);
      // Signing out or leaving has just removed the drafts from this device.
      if (isOver()) break;
      if (!comment) {
        // A refused `Accept` has no text to keep, and was told when it was refused.
        if (rejection.type === DECIDE_TASK_DELIVERY_MUTATION)
          await session.discardArchivedMutation?.(rejection.mutationId);
        continue;
      }
      told.push(rejection);
      if (!comment.subject) continue;
      const kept = drafts.giveBack({ ...comment, taskId: comment.subject.id });
      if (kept) await session.discardArchivedMutation?.(rejection.mutationId);
    }
    return told;
  });
}

/** Says it on every page but the one of the subject, where the text itself is back. */
function noticeOf(
  session: WorkspaceSyncSession,
  rejection: WorkspaceMutationRejection,
  comment: RefusedTaskComment,
  copy: () => void,
): Omit<TaskToastNotice, "id"> {
  const aboutTaskId = comment.subject?.kind === "task" ? comment.subject.id : undefined;
  const { kind } = readDraftTarget(comment.target);
  const isEdit = kind === "comment";
  const message = isEdit
    ? "Your edit was not saved"
    : kind === "review"
      ? "Your request was not sent"
      : "Your comment was not posted";
  const deleted = parseDeletedTaskConflict(rejection);
  const place = () => {
    if (deletedDocument(rejection)) return "The Document was deleted.";
    if (deleted) return `${deleted.identifier} was deleted by ${deleted.deletedByName}.`;
    if (parseDeletedCommentConflict(rejection)) return "The comment was deleted.";
    if (comment.subject !== null) return null;
    return isEdit ? "The comment is not here any more." : "The discussion is not here any more.";
  };
  const detail = place();
  if (detail)
    return {
      kind: "rejected",
      message,
      detail,
      aboutTaskId,
      undoable: false,
      action: { label: "Copy text", onSelect: copy },
    };
  if (comment.subject?.kind === "document")
    return {
      kind: "rejected",
      message,
      detail: comment.problem,
      undoable: false,
      action: { label: "Copy text", onSelect: copy },
    };
  const task = aboutTaskId
    ? session.getCollection(tasksCollectionDescriptor).get(aboutTaskId)
    : undefined;
  return {
    kind: "rejected",
    message,
    detail: `Open ${task?.identifier ?? "the Task"} to ${isEdit ? "save" : kind === "review" ? "send" : "post"} it again. Your text is still there.`,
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
    (
      from: WorkspaceSyncSession,
      rejection: WorkspaceMutationRejection,
      comment: RefusedTaskComment,
    ) => {
      async function copy() {
        const refused = "The text was not copied. Allow the clipboard for this page and try again.";
        if (!(await copyText(comment.text, refused))) return;
        showToast({ kind: "info", message: "Comment copied", undoable: false });
        // No draft has it, so until now the outbox kept it.
        if (comment.subject === null) await from.discardArchivedMutation?.(rejection.mutationId);
      }
      showToast(
        noticeOf(from, rejection, comment, () => {
          void copy().catch(() => {
            // The replica is closed. The next start offers the text again.
          });
        }),
      );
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
    const tellOf = async (rejection: WorkspaceMutationRejection) => {
      const comment = await resolveRefusedComment(session, rejection);
      if (comment && !over) tell(session, rejection, comment);
    };
    // What the last run of Sigo could not finish, and what an older version wrote.
    void session.localReady
      .then(() => (over ? [] : giveBack(session)))
      .then(async (told) => {
        for (const rejection of told) await tellOf(rejection);
      });
    const stop = session.onMutationRejected((rejection) => {
      if (!TASK_COMMENT_TEXT_MUTATIONS.has(rejection.type)) return;
      void giveBack(session);
      void tellOf(rejection);
    });
    return () => {
      over = true;
      stop();
    };
  }, [session]);
}

/** The Service says what happened to the comment, and Guests may send these. */
export const COMMENT_CHANGES: ReadonlySet<string> = new Set([
  EDIT_COMMENT_MUTATION,
  DELETE_COMMENT_MUTATION,
  RESTORE_COMMENT_MUTATION,
]);
