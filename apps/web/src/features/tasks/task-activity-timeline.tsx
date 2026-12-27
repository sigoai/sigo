import { postTaskCommentOptimistically } from "@sigo/tasks/client";
import type { TaskEvent, TaskRow, TaskStatusRow } from "@sigo/tasks/contract";
import { useTaskDiscussion } from "@sigo/tasks/headless";
import { useRef } from "react";

import { NewCommentsButton } from "./new-comments-button.tsx";
import { COMMENT_NOT_SAVED_PROBLEM, isCommentLost } from "./refused-task-comments.ts";
import { taskActivityRoster } from "./task-activity-people.tsx";
import { TaskActivityView } from "./task-activity-view.tsx";
import { FloatOverTaskPage } from "./task-page-scroll.tsx";
import { useNewComments } from "./use-new-comments.ts";
import { usePointedComment } from "./use-pointed-comment.ts";
import { useTaskActivityEvents } from "./use-task-activity-events.ts";
import { useTaskCommentActions } from "./use-task-comment-actions.ts";
import { useTaskCommentEditing } from "./use-task-comment-editing.ts";
import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

// The Activity of a Task (TaskActivity board; decisions 0072 and 0215, ADR-0112): what happened and what
// was said, oldest first. Comments are in the replica, so they are there in the first frame. System
// events come from the Service a moment later and never move a comment that is being read.

export interface TaskActivityTimelineProps {
  readonly task: TaskRow;
  /** Ids of the direct sub-tasks that the Service has: adding one is an event of this Task. */
  readonly subTaskIds: string;
  readonly statuses: readonly TaskStatusRow[];
  readonly now: number;
  /** Optional static events for tests and Gallery fixtures. */
  readonly eventsOverride?: readonly TaskEvent[] | undefined;
  /** The comment that a link leads to. */
  readonly linkedCommentId?: string | undefined;
}

/** Give it the Task as `key`: what is being written belongs to one Task. */
export function TaskActivityTimeline({
  task,
  subTaskIds,
  statuses,
  now,
  eventsOverride,
  linkedCommentId,
}: TaskActivityTimelineProps) {
  const {
    session,
    members,
    currentAccountId,
    commentDrafts,
    isOffline,
    syncStatus,
    showInfoToast,
  } = useWorkspaceTasksSession();
  const root = useRef<HTMLElement>(null);
  const { threads, known } = useTaskDiscussion(session, task.id);
  const { pointed, point } = usePointedComment({
    root,
    linkedId: linkedCommentId,
    threads,
    known,
    isSynced: syncStatus === "synced",
    isOffline,
    notify: showInfoToast,
  });
  const news = useNewComments({ root, threads, known, accountId: currentAccountId });
  const history = useTaskActivityEvents(task, subTaskIds, eventsOverride);
  const roster = taskActivityRoster(members);
  // Guests write here too, so this is not `canMutate`.
  const canPost = currentAccountId !== null && syncStatus !== "upgrade-required";
  const editing = useTaskCommentEditing(task.id);
  const actionsFor = useTaskCommentActions(task, editing, canPost);

  function post(body: string, threadId?: string) {
    if (currentAccountId === null) return;
    const { id, confirmed } = postTaskCommentOptimistically(session, {
      taskId: task.id,
      threadId,
      body,
      authorId: currentAccountId,
      authorName: roster.get(currentAccountId) ?? null,
    });
    void confirmed.catch((error: unknown) => {
      // `useRefusedTaskComments` handles a refusal. Here the device could not even keep the comment.
      if (!isCommentLost(error)) return;
      commentDrafts.giveBack({
        mutationId: id,
        target: threadId === undefined ? `task:${task.id}` : `thread:${threadId}`,
        taskId: task.id,
        text: body,
        problem: COMMENT_NOT_SAVED_PROBLEM,
      });
    });
  }

  return (
    <>
      <TaskActivityView
        ref={root}
        settled={known}
        complete={known && syncStatus === "synced"}
        pointed={pointed}
        task={task}
        history={history}
        threads={threads}
        statuses={statuses}
        reader={{
          accountId: currentAccountId,
          roster,
          isOffline,
          canPost,
          drafts: commentDrafts,
          now,
          actionsFor,
          editing,
        }}
        loading={threads.length === 0 && syncStatus === "connecting" && !isOffline}
        onPost={post}
      />
      <FloatOverTaskPage>
        <NewCommentsButton news={news} onShow={point} />
      </FloatOverTaskPage>
    </>
  );
}
