import type { TaskDiscussionThread } from "@sigo/tasks/client";
import type { TaskRow, TaskStatusRow } from "@sigo/tasks/contract";

import { KeepReadingPlace } from "./keep-reading-place.tsx";
import { TaskActivityList } from "./task-activity-list.tsx";
import { TaskCommentField } from "./task-comment-field.tsx";
import type { TaskCommentReader } from "./task-comment-thread.tsx";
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
  complete,
  onPost,
}: {
  readonly task: TaskRow;
  readonly history: TaskActivityEvents;
  readonly threads: readonly TaskDiscussionThread[];
  readonly statuses: readonly TaskStatusRow[];
  readonly reader: TaskCommentReader;
  /** More may have been said than this device knows yet. */
  readonly loading: boolean;
  /** Everything that was said is on this device, so a thread that is not there was deleted. */
  readonly complete: boolean;
  /** Replies to `threadId`, or starts a thread. */
  readonly onPost: (markdown: string, threadId?: string) => void;
}) {
  return (
    <section aria-label="Activity" data-slot="task-activity" className="text-body leading-5">
      <div className="flex h-7 items-center gap-2">
        <h2 className="m-0 text-body leading-5 font-semibold text-fg">Activity</h2>
        {/* Stands beside the title, so that nothing moves when it goes. Most often it is not seen. */}
        {loading && (
          <span className="text-label text-fg-subtle transition-opacity delay-500 starting:opacity-0">
            Loading comments…
          </span>
        )}
      </div>
      <KeepReadingPlace within="[data-slot='task-detail-scroll']" hold={HELD_IN_PLACE}>
        <TaskActivityList
          task={task}
          history={history}
          threads={threads}
          statuses={statuses}
          reader={reader}
          onReply={(threadId, markdown) => onPost(markdown, threadId)}
        />
        {complete && (
          <StrandedTaskComments threads={threads} drafts={reader.drafts} taskId={task.id} />
        )}
        <div className="mt-3">
          <TaskCommentField
            drafts={reader.drafts}
            target={`task:${task.id}`}
            taskId={task.id}
            label="Add a comment"
            submitLabel="Comment"
            canPost={reader.canPost}
            onPost={(markdown) => onPost(markdown)}
          />
        </div>
      </KeepReadingPlace>
    </section>
  );
}
