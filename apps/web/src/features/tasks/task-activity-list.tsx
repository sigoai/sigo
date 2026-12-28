import type { TaskDiscussionThread } from "@sigo/tasks/client";
import type { TaskEvent, TaskRow, TaskStatusRow } from "@sigo/tasks/contract";
import { ChevronsUpDown } from "lucide-react";
import { useState, type ReactNode } from "react";

import { ActivityEventRow } from "./task-activity-event-row.tsx";
import { taskActivityItems, type TaskActivityItem } from "./task-activity-items.ts";
import type { TaskActivityRoster } from "./task-activity-people.tsx";
import {
  TaskCommentThread,
  type PointedComment,
  type TaskCommentReader,
} from "./task-comment-thread.tsx";
import { useDrawnLines } from "./use-drawn-lines.ts";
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

/** How many lines an item draws: one for each comment and each event that is not folded. */
function linesOf(item: TaskActivityItem, isUnfolded: boolean, holdsPointed: boolean): number {
  if (item.kind === "collapsed") return isUnfolded ? item.events.length : 1;
  if (item.event.kind !== "thread") return 1;
  const { thread } = item.event;
  // A resolved thread is folded, except when a link leads into it.
  return thread.resolution && !holdsPointed ? 1 : thread.comments.length;
}

/** The place of a comment among the lines of an item, or -1. */
function lineOfComment(item: TaskActivityItem, id: string | undefined): number {
  if (id === undefined || item.kind === "collapsed" || item.event.kind !== "thread") return -1;
  return item.event.thread.comments.findIndex((comment) => comment.id === id);
}

/** Where each item starts, how many lines there are, and the line of the comment that is pointed at. */
function countLines(
  items: readonly TaskActivityItem[],
  unfolded: ReadonlySet<string>,
  pointedId: string | undefined,
) {
  const starts: number[] = [];
  let count = 0;
  let first = 0;
  for (const item of items) {
    starts.push(count);
    const line = lineOfComment(item, pointedId);
    if (line >= 0) first = count + line;
    const isUnfolded = item.kind === "collapsed" && unfolded.has(item.events[0]?.id ?? "");
    count += linesOf(item, isUnfolded, line >= 0);
  }
  return { starts, count, first };
}

/** Events and threads of a Task in the order of their time, with runs of events folded. */
export function TaskActivityList({
  task,
  history,
  threads,
  statuses,
  reader,
  pointed,
  firstNewId,
  settled,
  onReply,
}: {
  readonly task: TaskRow;
  readonly history: TaskActivityEvents;
  readonly threads: readonly TaskDiscussionThread[];
  readonly statuses: readonly TaskStatusRow[];
  readonly reader: TaskCommentReader;
  readonly pointed: PointedComment | undefined;
  readonly firstNewId: string | undefined;
  /** All comments of the Task are in `threads`. */
  readonly settled: boolean;
  readonly onReply: (threadId: string, markdown: string) => void;
}) {
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(() => new Set());
  const statusNames = new Map(statuses.map(({ id, name }) => [id, name]));
  const { roster, now } = reader;
  const events = history.events ?? [];
  const nextEvent = new Map(events.map((event, index) => [event.id, events[index + 1]]));
  const items = taskActivityItems(events, threads);
  const { starts, count, first } = countLines(items, unfolded, pointed?.id);
  const drawn = useDrawnLines(count, first, settled);

  function row(item: TaskActivityItem, start: number, end: number): ReactNode {
    if (item.kind === "collapsed") {
      // A run grows at its end, so its first event names it.
      const foldKey = item.events[0]?.id ?? "";
      if (unfolded.has(foldKey))
        return item.events.map((event) => row({ kind: "event", event }, start, end));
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
    if (entry.kind === "thread") {
      const { thread } = entry;
      const from = drawn.from - start;
      const to = drawn.to - start;
      const isWhole = from <= 0 && to >= end - start;
      return (
        <TaskCommentThread
          key={entry.id}
          thread={thread}
          drawn={isWhole ? undefined : { from: Math.max(from, 0), to }}
          pointed={pointed}
          firstNewId={firstNewId}
          reader={reader}
          onReply={onReply}
        />
      );
    }
    return (
      <ActivityEventRow
        key={entry.id}
        event={entry.event}
        next={nextEvent.get(entry.event.id)}
        currentAccountId={reader.accountId}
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
            currentAccountId={reader.accountId}
            statusNames={statusNames}
            roster={roster}
            now={now}
          />
        ))}
      <HistoryProblem history={history} />
      {items.map((item, index) => {
        const start = starts[index] ?? 0;
        const end = starts[index + 1] ?? count;
        return start < drawn.to && end > drawn.from ? row(item, start, end) : null;
      })}
    </ol>
  );
}
