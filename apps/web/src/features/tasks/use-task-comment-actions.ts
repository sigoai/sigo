import {
  deleteCommentOptimistically,
  restoreCommentOptimistically,
  setCommentThreadResolutionOptimistically,
  withDiscussion,
  type Discussion,
  type DiscussionThread,
} from "@sigo/comments/client";
import { type CommentRow } from "@sigo/comments/contract";
import { formatTaskIdentifier } from "@sigo/tasks/contract";

import { pageHrefOr } from "../account/page-location.ts";
import { formatCommentAddress } from "./comment-address.ts";
import type { TaskCommentActions } from "./task-comment-menu.tsx";
import {
  buildTaskShareUrl,
  buildWorkspaceResourceShareUrl,
  copyTextToClipboard,
} from "./task-detail-helpers.ts";
import type { TaskCommentEditing } from "./use-task-comment-editing.ts";
import { useTaskThreadResolution } from "./use-task-thread-resolution.ts";
import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

/** What the reader may do with one comment of a thread. A deleted comment has no menu. */
export type TaskCommentActionsFor = (
  comment: CommentRow,
  thread: DiscussionThread,
) => TaskCommentActions;

/** The menu of every comment of a Task, in the order of the TaskActivity board. */
export function useTaskCommentActions(
  task: { id: string; number?: number | null },
  editing: TaskCommentEditing,
  canPost: boolean,
): TaskCommentActionsFor {
  const {
    session,
    members,
    currentAccountId,
    role,
    showInfoToast,
    recordWorkspaceUndo,
    workspace,
    workspaceKey,
    serviceOrigin,
  } = useWorkspaceTasksSession();
  const resolutionActions = useTaskThreadResolution(canPost);

  async function copyText(body: string) {
    // The browser may refuse the clipboard, for example without focus.
    const copied = await copyTextToClipboard(body).catch(() => false);
    showInfoToast(copied ? "Text copied" : "Could not copy the text");
  }

  async function copyLink({ id, threadId, subject }: CommentRow) {
    const commentId = formatCommentAddress(threadId, id);
    const href = pageHrefOr("https://sigo.sh/");
    let url: string;
    if (subject.kind === "document") {
      url = buildWorkspaceResourceShareUrl(href, workspace.address, subject, {
        documentComment: commentId,
        serviceOrigin,
      });
    } else {
      if (task.number == null) return;
      url = buildTaskShareUrl(
        href,
        workspace.address,
        formatTaskIdentifier(workspaceKey, task.number),
        {
          commentId,
          serviceOrigin,
        },
      );
    }
    const copied = await copyTextToClipboard(url).catch(() => false);
    showInfoToast(copied ? "Copied link to the comment" : "Could not copy the link");
  }

  /** The conclusion that comes back settles its thread as before, unless it was settled otherwise since. */
  function concludeAgain(
    { id, resolution: before }: DiscussionThread,
    conclusionId: string,
    discussion: Discussion,
  ) {
    if (before?.conclusionId !== conclusionId || currentAccountId === null) return;
    const now = discussion.getState().threads.find((thread) => thread.id === id)?.resolution;
    if (!now || now.conclusionId !== null) return;
    const settled = setCommentThreadResolutionOptimistically(session, {
      threadId: id,
      resolution: { conclusionId },
      actorId: currentAccountId,
      actorName: members.find(({ accountId }) => accountId === currentAccountId)?.name ?? null,
    });
    void settled.confirmed.catch(() => undefined);
  }

  function remove(comment: CommentRow, thread: DiscussionThread) {
    const deleted = deleteCommentOptimistically(session, thread, comment.id);
    // A refusal is reported through `onMutationRejected`.
    void deleted.confirmed.catch(() => undefined);
    // By then another page may be open.
    recordWorkspaceUndo(deleted.mutationId, "Comment deleted", () =>
      withDiscussion(
        session,
        task.id,
        (discussion) => {
          const restored = restoreCommentOptimistically(session, thread, comment);
          void restored.confirmed.catch(() => undefined);
          concludeAgain(thread, comment.id, discussion);
        },
        thread.subject.kind,
      ),
    );
  }

  return (comment, thread) => {
    const { id, body } = comment;
    if (body === null) return [];
    const { number } = task;
    // Nobody else could open the link of a comment that only this device has.
    const hasLink =
      (thread.subject.kind === "document" || number != null) && !thread.unsentIds.includes(id);
    const isMine = comment.authorId === currentAccountId;
    return [
      [
        ...(canPost && isMine ? [{ label: "Edit", onSelect: () => editing.open(comment.id) }] : []),
        ...(hasLink ? [{ label: "Copy link", onSelect: () => void copyLink(comment) }] : []),
        { label: "Copy text", onSelect: () => void copyText(body) },
      ],
      resolutionActions(comment, thread),
      canPost && (isMine || role === "owner")
        ? [{ label: "Delete", onSelect: () => remove(comment, thread) }]
        : [],
    ];
  };
}
