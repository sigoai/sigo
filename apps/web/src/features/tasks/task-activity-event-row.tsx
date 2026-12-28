import {
  TASK_PRIORITY_LABELS,
  formatOwnerClearedNote,
  formatTaskEventSummary,
  type TaskActivityEvent,
  type TaskEvent,
  type TaskEventPayload,
  type TaskPriority,
} from "@sigo/tasks/contract";
import { Unlink, UserX } from "lucide-react";
import { Fragment } from "react";

import { cn } from "../../ui/index.ts";
import { PersonMark, hasLeft, type TaskActivityRoster } from "./task-activity-people.tsx";
import { formatShortDueDate, formatTaskUpdatedTime } from "./task-glyphs.tsx";
import { TaskMentionedRow } from "./task-mentioned-row.tsx";

type LabelChanges = Extract<TaskEventPayload, { addedLabels: unknown }>;

function LabelNames({ labels }: { readonly labels: LabelChanges["addedLabels"] }) {
  return labels.map(({ id, name }, index) => (
    <Fragment key={id}>
      {index > 0 && (index === labels.length - 1 ? " and " : ", ")}
      <span className="text-fg-muted">{name}</span>
    </Fragment>
  ));
}

function LabelActivity({
  labels: { addedLabels, removedLabels },
}: {
  readonly labels: LabelChanges;
}) {
  if (!addedLabels.length && !removedLabels.length)
    return <span>made no lasting label changes</span>;
  return (
    <span>
      {addedLabels.length > 0 && (
        <>
          added <LabelNames labels={addedLabels} />
        </>
      )}
      {addedLabels.length > 0 && removedLabels.length > 0 && ", "}
      {removedLabels.length > 0 && (
        <>
          removed <LabelNames labels={removedLabels} />
        </>
      )}
    </span>
  );
}

function isPriorityKey(value: string | null): value is TaskPriority {
  return (
    value === "urgent" ||
    value === "high" ||
    value === "medium" ||
    value === "low" ||
    value === "none"
  );
}

interface FormattedActivityLine {
  readonly kind: "person" | "owner-cleared" | "parent-recovered";
  readonly actor: string;
  readonly isFormerMember: boolean;
  readonly actionText: string;
  readonly targetFormerMember?: boolean | undefined;
}

function formatActivityLine(
  event: TaskEvent,
  options: {
    readonly statusNames: ReadonlyMap<string, string>;
    readonly roster: TaskActivityRoster;
  },
): FormattedActivityLine {
  if (event.kind === "owner_cleared") {
    const rawNote =
      event.note ??
      formatOwnerClearedNote(
        (event.fromValue ? options.roster.get(event.fromValue) : undefined) ??
          event.actorName ??
          "Former member",
      );
    const prefix = "Owner cleared:";
    const rest = rawNote.startsWith(prefix) ? rawNote.slice(prefix.length).trim() : rawNote;
    return {
      kind: "owner-cleared",
      actor: prefix,
      isFormerMember: false,
      actionText: rest,
    };
  }

  if (event.kind === "parent_task_changed" && event.note && !event.via) {
    return {
      kind: "parent-recovered",
      actor: "Parent removed",
      isFormerMember: false,
      actionText: event.note,
    };
  }

  const activeName = event.actorAccountId ? options.roster.get(event.actorAccountId) : undefined;
  const isFormerMember =
    event.actorAccountId !== null && hasLeft(options.roster, event.actorAccountId);
  const actor = activeName ?? event.actorName ?? "Former member";

  const statusLabel = (id: string | null): string =>
    id === null ? "None" : (options.statusNames.get(id) ?? id);
  const memberLabel = (id: string | null, fallbackName?: string | null): string => {
    if (id === null) return "Unassigned";
    const name = options.roster.get(id);
    if (name) return name;
    const savedName = fallbackName?.trim();
    if (savedName) return savedName;
    return options.roster.size > 0 ? "Former member" : id;
  };

  let actionText: string;
  let targetFormerMember = false;
  switch (event.kind) {
    case "created":
      actionText = "created the Task";
      break;
    case "title_changed":
      actionText = event.toValue ? `renamed the Task to "${event.toValue}"` : "renamed the Task";
      break;
    case "status_changed":
      actionText = event.note
        ? event.note
        : event.via
          ? `set status to ${statusLabel(event.toValue)}`
          : `moved from ${statusLabel(event.fromValue)} to ${statusLabel(event.toValue)}`;
      break;
    case "priority_changed": {
      const label = isPriorityKey(event.toValue)
        ? TASK_PRIORITY_LABELS[event.toValue]
        : (event.toValue ?? "No priority");
      actionText = `set priority to ${label}`;
      break;
    }
    case "owner_changed": {
      if (event.toValue === null) {
        actionText = "cleared the Task owner";
      } else {
        const isDepartedAssignee = hasLeft(options.roster, event.toValue);
        const assigneeName = memberLabel(event.toValue, event.nextOwnerName);
        actionText = `assigned to ${assigneeName}`;
        targetFormerMember = isDepartedAssignee && Boolean(event.nextOwnerName?.trim());
      }
      break;
    }
    case "due_date_changed":
      actionText =
        event.toValue === null
          ? "cleared due date"
          : `set due date to ${formatShortDueDate(event.toValue)}`;
      break;
    case "sub_tasks_added": {
      const count =
        event.payload && "subTasks" in event.payload ? event.payload.subTasks.length : 0;
      actionText = `added ${count} sub-task${count === 1 ? "" : "s"}`;
      break;
    }
    case "deleted":
      actionText = "deleted the Task";
      break;
    case "restored":
      actionText = "restored the Task";
      break;
    default: {
      const full = formatTaskEventSummary(event, {
        statusNames: options.statusNames,
        memberNames: options.roster,
      });
      actionText = full.startsWith(`${actor} `) ? full.slice(actor.length + 1) : full;
      break;
    }
  }

  return {
    kind: "person",
    actor,
    isFormerMember,
    actionText,
    ...(targetFormerMember && { targetFormerMember: true }),
  };
}

export function ActivityEventRow({
  event,
  statusNames,
  roster,
  now,
}: {
  readonly event: TaskActivityEvent;
  readonly statusNames: ReadonlyMap<string, string>;
  readonly roster: TaskActivityRoster;
  readonly now: number;
}) {
  if (event.payload && "mentionedIn" in event.payload)
    return (
      <TaskMentionedRow
        event={event}
        source={event.payload.mentionedIn}
        roster={roster}
        now={now}
      />
    );
  const line = formatActivityLine(event, {
    statusNames,
    roster,
  });

  const subTasks = event.payload && "subTasks" in event.payload ? event.payload.subTasks : null;
  const labels =
    event.kind === "labels_changed" && event.payload && "addedLabels" in event.payload
      ? event.payload
      : null;
  const reasons =
    event.mergedReasons ?? (event.reason ? [{ id: event.id, text: event.reason }] : []);
  const summary = (
    <span className="min-w-0 flex-1 text-body leading-5 wrap-anywhere text-fg-subtle">
      <span className="text-fg-muted">{line.actor}</span>
      {line.isFormerMember && (
        <span
          data-slot="former-member-label"
          className="ml-1.5 inline-flex items-center rounded-capsule bg-fill-regular px-1.5 py-0 text-caption font-normal text-fg-subtle"
        >
          Former member
        </span>
      )}
      {event.via && (
        <>
          {" via "}
          <span className="text-fg-muted">{event.via}</span>
        </>
      )}{" "}
      {labels ? <LabelActivity labels={labels} /> : <span>{line.actionText}</span>}
      {line.targetFormerMember && (
        <span
          data-slot="former-member-label"
          className="ml-1.5 inline-flex items-center rounded-capsule bg-fill-regular px-1.5 py-0 text-caption font-normal text-fg-subtle"
        >
          Former member
        </span>
      )}
      {reasons.map(({ id, text }) => (
        <span key={id} className="mt-2 block">
          {text}
        </span>
      ))}
    </span>
  );
  return (
    <li
      data-slot="task-activity-row"
      data-event-kind={event.kind}
      className="flex items-start gap-2.5 py-1.25"
    >
      {line.kind === "person" ? (
        <PersonMark name={line.actor} />
      ) : (
        <span
          aria-hidden="true"
          className="grid size-4.5 flex-none place-items-center text-fg-subtle"
        >
          {line.kind === "owner-cleared" ? (
            <UserX className="size-3.5" strokeWidth={1.5} />
          ) : (
            <Unlink className="size-3.5" strokeWidth={1.5} />
          )}
        </span>
      )}
      {subTasks ? (
        <details className="min-w-0 flex-1">
          <summary className="cursor-pointer rounded-row text-body text-fg-muted focus-visible:ring-2 focus-visible:ring-line-focus">
            {summary}
          </summary>
          <ol className="my-1.5 flex list-none flex-col gap-1 pl-4">
            {subTasks.map((task) => (
              <li
                key={task.id}
                className={cn(
                  "flex min-w-0 gap-2 text-label",
                  task.depth === 1 && "pl-4",
                  task.depth === 2 && "pl-8",
                  task.depth >= 3 && "pl-12",
                )}
              >
                <span className="shrink-0 text-fg-subtle">{task.identifier}</span>
                <span className="wrap-anywhere text-fg-muted">{task.title}</span>
              </li>
            ))}
          </ol>
        </details>
      ) : (
        summary
      )}
      <span className="flex-none text-label leading-5 text-fg-subtle tabular-nums">
        {formatTaskUpdatedTime(event.createdAt, now)}
      </span>
    </li>
  );
}
