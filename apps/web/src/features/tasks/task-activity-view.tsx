import type { DiscussionThread } from "@sigo/comments/client";
import type { TaskRow, TaskStatusRow } from "@sigo/tasks/contract";
import { startTransition, useEffect, useState, type ReactNode, type Ref } from "react";

import { KeepReadingPlace } from "./keep-reading-place.tsx";
import { TaskActivityList } from "./task-activity-list.tsx";
import { TaskCommentField } from "./task-comment-field.tsx";
import type { PointedComment, TaskCommentReader } from "./task-comment-thread.tsx";
import { StrandedTaskComments } from "./unsent-task-comments.tsx";
import type { TaskActivityEvents } from "./use-task-activity-events.ts";

const HELD_IN_PLACE = ["[data-slot='task-comment']", "li"];

/** The Activity of a Task as the TaskActivity board draws it, from data that is given to it. */
export function TaskActivityView({
  task,
  history,
  threads,
  statuses,
  reader,
  loading,
  settled,
  pointed,
  firstNewId,
  ref,
  complete,
  follow,
  onPost,
}: {
  readonly task: TaskRow;
  readonly history: TaskActivityEvents;
  readonly threads: readonly DiscussionThread[];
  readonly statuses: readonly TaskStatusRow[];
  readonly reader: TaskCommentReader;
  /** More may have been said than this device knows yet. */
  readonly loading: boolean;
  /** All comments of the Task are in `threads`. */
  readonly settled: boolean;
  readonly pointed?: PointedComment | undefined;
  /** `New` stands above this comment. */
  readonly firstNewId?: string | undefined;
  readonly ref?: Ref<HTMLElement> | undefined;
  /** Everything that was said is on this device, so a thread that is not there was deleted. */
  readonly complete: boolean;
  /** Stands at the end of the heading. */
  readonly follow?: ReactNode;
  /** Replies to `threadId`, or starts a thread. */
  readonly onPost: (markdown: string, threadId?: string) => void;
}) {
  // A page that opens at one of its comments does not show the field at its end. An editor takes long
  // to make, so the comment goes first.
  const [fieldDrawn, setFieldDrawn] = useState(pointed === undefined);
  useEffect(() => startTransition(() => setFieldDrawn(true)), []);

  return (
    <section
      ref={ref}
      aria-label="Activity"
      data-slot="task-activity"
      className="text-body leading-5"
    >
      <div className="flex h-7 items-center gap-2">
        <h2 className="m-0 text-body leading-5 font-semibold text-fg">Activity</h2>
        {/* Stands beside the title, so that nothing moves when it goes. Most often it is not seen. */}
        {loading && (
          <span className="text-label text-fg-subtle transition-opacity delay-(--duration-surface) starting:opacity-0">
            Loading comments…
          </span>
        )}
        {follow}
      </div>
      <KeepReadingPlace within="[data-slot='task-detail-scroll']" hold={HELD_IN_PLACE}>
        <TaskActivityList
          task={task}
          history={history}
          threads={threads}
          statuses={statuses}
          reader={reader}
          settled={settled}
          pointed={pointed}
          firstNewId={firstNewId}
          onReply={(threadId, markdown) => onPost(markdown, threadId)}
        />
        {complete && (
          <StrandedTaskComments threads={threads} drafts={reader.drafts} taskId={task.id} />
        )}
        <div className="mt-3">
          {reader.canPost && fieldDrawn ? (
            <TaskCommentField
              drafts={reader.drafts}
              target={`task:${task.id}`}
              taskId={task.id}
              label="Add a comment"
              submitLabel="Comment"
              canPost={reader.canPost}
              onPost={(markdown) => onPost(markdown)}
            />
          ) : (
            <div className="h-9" />
          )}
        </div>
      </KeepReadingPlace>
    </section>
  );
}
