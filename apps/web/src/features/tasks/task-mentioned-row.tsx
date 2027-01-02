import type { TaskActivityEntry, TaskEventPayload } from "@sigo/tasks/contract";
import { Link } from "@tanstack/react-router";
import { Link2 } from "lucide-react";

import {
  useCommentReferences,
  useReferencedTask,
  type CommentTasks,
} from "../comments/comment-references.ts";
import { documentLink } from "../workspaces/workspaces-links.ts";
import { formatCommentAddress } from "./comment-address.ts";
import type { TaskActivityRoster } from "./task-activity-people.tsx";
import { TaskActivityGlyph, TaskActivityRow } from "./task-activity-row.tsx";
import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

type MentionedIn = Extract<TaskEventPayload, { mentionedIn: unknown }>["mentionedIn"];

function SourceTask({
  tasks,
  source,
}: {
  readonly tasks: CommentTasks;
  readonly source: Extract<MentionedIn, { taskId: string }>;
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

function SourceDocument({ source }: { source: Extract<MentionedIn, { documentId: string }> }) {
  const { workspace } = useWorkspaceTasksSession();
  return (
    <Link
      {...documentLink(workspace.address, source.documentId, source.commentId)}
      className="rounded-inner font-medium text-fg-muted no-underline hover:text-fg hover:underline focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
    >
      {source.title}
    </Link>
  );
}

/** Leads from the linked Task to the comment that mentions it. */
export function TaskMentionedRow({
  event,
  source,
  roster,
  now,
}: {
  readonly event: TaskActivityEntry;
  readonly source: MentionedIn;
  readonly roster: TaskActivityRoster;
  readonly now: number;
}) {
  const tasks = useCommentReferences()?.tasks;
  const author =
    (event.actorAccountId !== null && roster.get(event.actorAccountId)) ||
    (event.actorName ?? "Former member");
  return (
    <TaskActivityRow
      event={event}
      now={now}
      mark={
        <TaskActivityGlyph>
          <Link2 className="size-3.5" strokeWidth={1.5} />
        </TaskActivityGlyph>
      }
    >
      <span className="min-w-0 flex-1 text-body leading-5 wrap-anywhere text-fg-subtle">
        Mentioned in{" "}
        {"documentId" in source ? (
          <SourceDocument source={source} />
        ) : tasks ? (
          <SourceTask tasks={tasks} source={source} />
        ) : (
          source.identifier
        )}{" "}
        by <span className="text-fg-muted">{author}</span>
        {event.via && (
          <>
            {" via "}
            <span className="text-fg-muted">{event.via}</span>
          </>
        )}
      </span>
    </TaskActivityRow>
  );
}
