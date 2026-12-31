import type { DiscussionThread } from "@sigo/comments/client";
import {
  collapseTaskTimeline,
  mergeTaskLabelActivity,
  type CollapsedTimelineItem,
  type TaskActivityEvent,
  type TaskActivityEntry as ActivityEvent,
} from "@sigo/tasks/contract";

export type TaskActivityEntry =
  | { readonly kind: "event"; readonly id: string; readonly event: TaskActivityEvent }
  | { readonly kind: "thread"; readonly id: string; readonly thread: DiscussionThread };

/** One line of the Activity, or a fold that hides several system lines. */
export type TaskActivityItem = CollapsedTimelineItem<TaskActivityEntry>;

/** A result and the decision about it move the Task in the same write, which their own lines already say. */
function withoutImpliedMoves(events: readonly ActivityEvent[]): readonly ActivityEvent[] {
  const moments = new Set(
    events
      .filter(
        ({ kind, payload }) =>
          kind === "review_decided" || (kind === "work_ended" && payload && "revision" in payload),
      )
      .map(({ createdAt }) => createdAt),
  );
  return events.filter(
    ({ kind, createdAt }) => kind !== "status_changed" || !moments.has(createdAt),
  );
}

/**
 * Puts what happened and what was said in one order: a thread stands at the time of its first comment.
 * One that this device has not sent yet stands last, where it will be when the Service has it.
 */
export function taskActivityItems(
  recorded: readonly ActivityEvent[],
  threads: readonly DiscussionThread[],
): readonly TaskActivityItem[] {
  const events = withoutImpliedMoves(recorded);
  const entries: TaskActivityEntry[] = [];
  let next = 0;
  // Label changes merge only between two threads, so that no merged line moves across one.
  function addEventsUntil(end: number) {
    const merged = mergeTaskLabelActivity(events.slice(next, end));
    for (const event of merged) entries.push({ kind: "event", id: event.id, event });
    next = end;
  }
  for (const thread of threads) {
    const startedAt = thread.unsentIds.includes(thread.id)
      ? Number.POSITIVE_INFINITY
      : (thread.comments[0]?.createdAt ?? 0);
    let end = next;
    while ((events[end]?.createdAt ?? Number.POSITIVE_INFINITY) <= startedAt && end < events.length)
      end += 1;
    addEventsUntil(end);
    entries.push({ kind: "thread", id: thread.id, thread });
  }
  addEventsUntil(events.length);
  return collapseTaskTimeline(entries, {
    isCollapsible: (entry) =>
      entry.kind === "event" &&
      entry.event.via === undefined &&
      // Where a Task is mentioned leads to what was said about it, so it stays in sight.
      entry.event.kind !== "mentioned" &&
      entry.event.kind !== "mentioned_in_document" &&
      entry.event.kind !== "unknown" &&
      entry.event.kind !== "work_started" &&
      entry.event.kind !== "work_ended" &&
      entry.event.kind !== "review_decided" &&
      entry.event.kind !== "labels_changed",
  });
}
