import { setFollowingOptimistically } from "@sigo/comments/client";
import type { TaskActivityEntry, TaskRow, TaskStatusRow } from "@sigo/tasks/contract";
import { useTaskDiscussion, useTaskFollowers } from "@sigo/tasks/headless";
import { useRef } from "react";

import { CommentReferencesContext } from "../comments/comment-references.ts";
import { usePageOnScreen } from "../desktop-host/page-on-screen.ts";
import { NewCommentsButton } from "./new-comments-button.tsx";
import { sendTaskComment } from "./send-task-comment.ts";
import { TaskActivityView } from "./task-activity-view.tsx";
import { TaskFollowButton } from "./task-follow-button.tsx";
import { FloatOverTaskPage } from "./task-page-scroll.tsx";
import { useCommentReader } from "./use-comment-reader.ts";
import { useNewComments } from "./use-new-comments.ts";
import { usePointedComment } from "./use-pointed-comment.ts";
import { useTaskActivityEvents } from "./use-task-activity-events.ts";
import { useTaskCommentReferences } from "./use-task-comment-references.ts";
import { useTaskReading } from "./use-task-reading.ts";
import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

// The Activity of a Task (TaskActivity board; decisions 0072 and 0215, ADR-0112): what happened and what
// was said, oldest first. Comments are read from this device when the page opens. System events come from
// the Service a moment later and never move a comment that is being read.

export interface TaskActivityTimelineProps {
  readonly task: TaskRow;
  readonly readOnly?: boolean | undefined;
  /** Ids of the direct sub-tasks that the Service has: adding one is an event of this Task. */
  readonly subTaskIds: string;
  readonly statuses: readonly TaskStatusRow[];
  readonly now: number;
  /** Optional static events for tests and Gallery fixtures. */
  readonly eventsOverride?: readonly TaskActivityEntry[] | undefined;
  /** The comment that a link leads to. */
  readonly linkedCommentId?: string | undefined;
}

/** Give it the Task as `key`: what is being written belongs to one Task. */
export function TaskActivityTimeline({
  task,
  readOnly,
  subTaskIds,
  statuses,
  now,
  eventsOverride,
  linkedCommentId,
}: TaskActivityTimelineProps) {
  const { session, currentAccountId, commentDrafts, isOffline, syncStatus, showInfoToast } =
    useWorkspaceTasksSession();
  const root = useRef<HTMLElement>(null);
  const { threads, known } = useTaskDiscussion(session, task.id);
  const onScreen = usePageOnScreen();
  const { firstNewId, mayLeadToNew } = useTaskReading(task.id, known, onScreen);
  const { pointed, point } = usePointedComment({
    root,
    linked: linkedCommentId,
    firstNewId,
    mayLeadToNew,
    threads,
    known,
    isSynced: syncStatus === "synced",
    isOffline,
    notify: showInfoToast,
  });
  const followers = useTaskFollowers(session, task.id);
  const news = useNewComments({ root, threads, known, onScreen, accountId: currentAccountId });
  const history = useTaskActivityEvents(task, subTaskIds, eventsOverride);
  const reader = useCommentReader(task, now, readOnly);
  const { roster, canPost } = reader;
  const references = useTaskCommentReferences(task, threads, statuses);

  function post(body: string, threadId?: string) {
    if (currentAccountId === null) return;
    const author = { id: currentAccountId, name: roster.get(currentAccountId) ?? null };
    const target =
      threadId === undefined ? (`task:${task.id}` as const) : (`thread:${threadId}` as const);
    sendTaskComment(session, commentDrafts, author, commentDrafts.send(target, task.id, body));
  }

  function follow(following: boolean) {
    if (currentAccountId === null) return;
    // A refusal is reported through `onMutationRejected`.
    void setFollowingOptimistically(session, {
      subject: { kind: "task", id: task.id },
      accountId: currentAccountId,
      following,
    }).catch(() => undefined);
  }

  return (
    <CommentReferencesContext value={references}>
      <TaskActivityView
        ref={root}
        settled={known}
        complete={known && syncStatus === "synced"}
        pointed={pointed}
        firstNewId={firstNewId}
        task={task}
        history={history}
        threads={threads}
        statuses={statuses}
        reader={reader}
        loading={threads.length === 0 && syncStatus === "connecting" && !isOffline}
        follow={
          // `Follow` before the followers are known would tell a follower that they are none.
          canPost &&
          currentAccountId !== null &&
          followers.known && (
            <TaskFollowButton
              followers={followers.accountIds}
              accountId={currentAccountId}
              roster={roster}
              onChange={follow}
            />
          )
        }
        onPost={post}
      />
      <FloatOverTaskPage>
        <NewCommentsButton news={news} onShow={point} />
      </FloatOverTaskPage>
    </CommentReferencesContext>
  );
}
