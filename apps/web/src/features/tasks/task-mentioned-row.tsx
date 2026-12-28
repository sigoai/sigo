import type { TaskEvent, TaskEventPayload } from "@sigo/tasks/contract";
import { Link } from "@tanstack/react-router";
import { Link2 } from "lucide-react";

import {
  useCommentReferences,
  useReferencedTask,
  type CommentTasks,
} from "../comments/comment-references.ts";
import { formatCommentAddress } from "./comment-address.ts";
import type { TaskActivityRoster } from "./task-activity-people.tsx";
import { formatTaskUpdatedTime } from "./task-glyphs.tsx";

type MentionedIn = Extract<TaskEventPayload, { mentionedIn: unknown }>["mentionedIn"];

function SourceTask({
  tasks,
  source,
}: {
  readonly tasks: CommentTasks;
  readonly source: MentionedIn;
}) {
  const task = useReferencedTask(tasks, source.taskId);
  const key = task?.identifier ?? source.identifier;
  return (
    <Link
      {...tasks.linkTo(key, formatCommentAddress(source.threadId, source.commentId))}
      title={task?.title ?? source.title}
      className="rounded-inner font-medium text-fg-muted no-underline hover:text-fg hover:underline focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
    >
      {key}
    </Link>
  );
}

/** Says in the Activity of a Task which comment of another Task links it, and leads there. */
export function TaskMentionedRow({
  event,
  source,
  roster,
  now,
}: {
  readonly event: TaskEvent;
  readonly source: MentionedIn;
  readonly roster: TaskActivityRoster;
  readonly now: number;
}) {
  const tasks = useCommentReferences()?.tasks;
  const author =
    (event.actorAccountId !== null && roster.get(event.actorAccountId)) ||
    (event.actorName ?? "Former member");
  return (
    <li
      data-slot="task-activity-row"
      data-event-kind={event.kind}
      className="flex items-start gap-2.5 py-1.25"
    >
      <span
        aria-hidden="true"
        className="grid size-4.5 flex-none place-items-center text-fg-subtle"
      >
        <Link2 className="size-3.5" strokeWidth={1.5} />
      </span>
      <span className="min-w-0 flex-1 text-body leading-5 wrap-anywhere text-fg-subtle">
        Mentioned in {tasks ? <SourceTask tasks={tasks} source={source} /> : source.identifier} by{" "}
        <span className="text-fg-muted">{author}</span>
        {event.via && (
          <>
            {" via "}
            <span className="text-fg-muted">{event.via}</span>
          </>
        )}
      </span>
      <span className="flex-none text-label leading-5 text-fg-subtle tabular-nums">
        {formatTaskUpdatedTime(event.createdAt, now)}
      </span>
    </li>
  );
}
