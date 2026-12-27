import type { TaskDiscussionThread } from "@sigo/tasks/client";
import type { TaskEvent, TaskRow, TaskStatusRow } from "@sigo/tasks/contract";
import { ChevronsUpDown } from "lucide-react";
import { useState, type ReactNode } from "react";

import { ActivityEventRow } from "./task-activity-event-row.tsx";
import { taskActivityItems, type TaskActivityItem } from "./task-activity-items.ts";
import type { TaskActivityRoster } from "./task-activity-people.tsx";
import { TaskCommentThread, type TaskCommentReader } from "./task-comment-thread.tsx";
import type { TaskActivityEvents } from "./use-task-activity-events.ts";

/** The first event of every Task. The Task itself says it, so it is there before the others. */
function creationOf(task: TaskRow, roster: TaskActivityRoster): readonly TaskEvent[] {
  // A name that is not known yet would read `Former member`.
  if (!roster.has(task.createdBy)) return [];
  return [
    {
      id: task.id,
      taskId: task.id,
      kind: "created",
      actorAccountId: task.createdBy,
      actorName: null,
      fromValue: null,
      toValue: null,
      note: null,
      createdAt: task.createdAt,
    },
  ];
}

function HistoryProblem({ history }: { readonly history: TaskActivityEvents }) {
  if (history.problem === undefined) return null;
  return (
    <li className="flex items-center gap-2 py-1.25 text-fg-subtle">
      {history.problem === "offline" ? (
        "Other events load when you are online."
      ) : (
        <>
          Could not load the other events.
          <button
            type="button"
            onClick={history.retry}
            className="cursor-pointer rounded-capsule border-0 bg-fill-regular px-2.5 py-0.5 text-label font-medium text-fg hover:bg-fill-hover"
          >
            Retry
          </button>
        </>
      )}
    </li>
  );
}

/** Events and threads of a Task in the order of their time, with runs of events folded. */
export function TaskActivityList({
  task,
  history,
  threads,
  statuses,
  reader,
  onReply,
}: {
  readonly task: TaskRow;
  readonly history: TaskActivityEvents;
  readonly threads: readonly TaskDiscussionThread[];
  readonly statuses: readonly TaskStatusRow[];
  readonly reader: TaskCommentReader;
  readonly onReply: (threadId: string, markdown: string) => void;
}) {
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(() => new Set());
  const statusNames = new Map(statuses.map(({ id, name }) => [id, name]));
  const { roster, now } = reader;
  const items = taskActivityItems(history.events ?? [], threads);

  function row(item: TaskActivityItem): ReactNode {
    if (item.kind === "collapsed") {
      // A run grows at its end, so its first event names it.
      const foldKey = item.events[0]?.id ?? "";
      if (unfolded.has(foldKey))
        return item.events.map((event) => row({ kind: "event", event }));
      return (
        <li key={`fold:${foldKey}`} data-slot="task-activity-collapsed">
          <button
            type="button"
            onClick={() => setUnfolded(new Set([...unfolded, foldKey]))}
            className="flex cursor-pointer items-center gap-2.5 rounded-row border-0 bg-transparent px-0 py-1.25 text-left text-body leading-5 text-fg-subtle outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
          >
            <span aria-hidden="true" className="grid size-4.5 flex-none place-items-center">
              <ChevronsUpDown className="size-3" strokeWidth={1.6} />
            </span>
            {item.label}
          </button>
        </li>
      );
    }
    const entry = item.event;
    if (entry.kind === "thread")
      return (
        <TaskCommentThread key={entry.id} thread={entry.thread} reader={reader} onReply={onReply} />
      );
    return (
      <ActivityEventRow
        key={entry.id}
        event={entry.event}
        statusNames={statusNames}
        roster={roster}
        now={now}
      />
    );
  }

  return (
    <ol className="m-0 list-none p-0">
      {history.events === undefined &&
        creationOf(task, roster).map((event) => (
          <ActivityEventRow
            key={event.id}
            event={event}
            statusNames={statusNames}
            roster={roster}
            now={now}
          />
        ))}
      <HistoryProblem history={history} />
      {items.map(row)}
    </ol>
  );
}
