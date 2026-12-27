import type { TaskDiscussionThread } from "@sigo/tasks/client";
import { formatTaskIdentifier, type TaskComment, type TaskRow } from "@sigo/tasks/contract";

import { pageHrefOr } from "../account/page-location.ts";
import type { TaskCommentActions } from "./task-comment-menu.tsx";
import { buildTaskShareUrl, copyTextToClipboard } from "./task-detail-helpers.ts";
import { useTaskThreadResolution } from "./use-task-thread-resolution.ts";
import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

/** What the reader may do with one comment of a thread. A deleted comment has no menu. */
export type TaskCommentActionsFor = (
  comment: TaskComment,
  thread: TaskDiscussionThread,
) => TaskCommentActions;

/** The menu of every comment of a Task, in the order of the TaskActivity board. */
export function useTaskCommentActions(task: TaskRow, canPost: boolean): TaskCommentActionsFor {
  const { showInfoToast, workspace, workspaceKey, serviceOrigin } = useWorkspaceTasksSession();
  const resolutionActions = useTaskThreadResolution(canPost);

  async function copyText(body: string) {
    // The browser may refuse the clipboard, for example without focus.
    const copied = await copyTextToClipboard(body).catch(() => false);
    showInfoToast(copied ? "Text copied" : "Could not copy the text");
  }

  async function copyLink(commentId: string, number: number) {
    const url = buildTaskShareUrl(
      pageHrefOr("https://sigo.sh/"),
      workspace.id,
      formatTaskIdentifier(workspaceKey, number),
      { commentId, serviceOrigin },
    );
    const copied = await copyTextToClipboard(url).catch(() => false);
    showInfoToast(copied ? "Copied link to the comment" : "Could not copy the link");
  }

  return (comment, thread) => {
    const { id, body } = comment;
    if (body === null) return [];
    const { number } = task;
    // Nobody else could open the link of a comment that only this device has.
    const hasLink = number !== null && !thread.unsentIds.includes(id);
    return [
      [
        ...(hasLink ? [{ label: "Copy link", onSelect: () => void copyLink(id, number) }] : []),
        { label: "Copy text", onSelect: () => void copyText(body) },
      ],
      resolutionActions(comment, thread),
    ];
  };
}
