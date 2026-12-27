import type { TaskDiscussionThread } from "@sigo/tasks/client";
import type { TaskComment } from "@sigo/tasks/contract";

import type { TaskCommentActions } from "./task-comment-menu.tsx";
import { copyTextToClipboard } from "./task-detail-helpers.ts";
import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

/** What the reader may do with one comment of a thread. A deleted comment has no menu. */
export type TaskCommentActionsFor = (
  comment: TaskComment,
  thread: TaskDiscussionThread,
) => TaskCommentActions;

/** The menu of every comment of a Task, in the order of the TaskActivity board. */
export function useTaskCommentActions(): TaskCommentActionsFor {
  const { showInfoToast } = useWorkspaceTasksSession();

  async function copyText(body: string) {
    // The browser may refuse the clipboard, for example without focus.
    const copied = await copyTextToClipboard(body).catch(() => false);
    showInfoToast(copied ? "Text copied" : "Could not copy the text");
  }

  return ({ body }) => {
    if (body === null) return [];
    return [[{ label: "Copy text", onSelect: () => void copyText(body) }]];
  };
}
