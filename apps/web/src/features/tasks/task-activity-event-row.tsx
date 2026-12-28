import {
  TASK_PRIORITY_LABELS,
  UNKNOWN_TASK_EVENT_ACTION,
  formatUnassignedNote,
  formatTaskEventSummary,
  formatTaskWorkEvent,
  type TaskActivityEvent,
  type TaskActivityEntry,
  type TaskEventPayload,
  type TaskPriority,
} from "@sigo/tasks/contract";
import { Unlink, UserX } from "lucide-react";
import { Fragment } from "react";

import { AgentMark, cn } from "../../ui/index.ts";
import { PersonMark, type TaskActivityRoster } from "./task-activity-people.tsx";
import { TaskActivityGlyph, TaskActivityRow } from "./task-activity-row.tsx";
import { formatShortDueDate } from "./task-glyphs.tsx";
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
  readonly kind: "person" | "unassigned" | "parent-recovered" | "agent";
  readonly actor: string;
  readonly isFormerMember: boolean;
  readonly actionText: string;
  readonly targetFormerMember?: boolean | undefined;
}

function formatActivityLine(
  event: TaskActivityEntry,
  options: {
    readonly statusNames: ReadonlyMap<string, string>;
    readonly roster: TaskActivityRoster;
    readonly currentAccountId: string | null;
    readonly next: TaskActivityEntry | undefined;
  },
): FormattedActivityLine {
  const work = formatTaskWorkEvent(event, options.next);
  if (work) {
    return {
      kind: "agent",
      actor: work.agentName,
      isFormerMember: false,
      actionText: work.action,
    };
  }
  if (event.kind === "unassigned" && event.actorAccountId === null) {
    const name =
      event.previousAssigneeName ??
      (event.fromValue ? options.roster.get(event.fromValue) : undefined) ??
      "Former member";
    const note = event.note ?? formatUnassignedNote(name);
    return {
      kind: "unassigned",
      actor: name,
      isFormerMember:
        options.roster.size > 0 && event.fromValue !== null && !options.roster.has(event.fromValue),
      actionText: note.startsWith(name) ? note.slice(name.length).trim() : note,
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
    options.roster.size > 0 &&
    event.actorAccountId !== null &&
    !options.roster.has(event.actorAccountId);
  const actor =
    activeName ??
    event.actorName ??
    (event.kind === "unknown" && event.actorAccountId === null ? "System" : "Former member");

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
    case "unknown":
      actionText = UNKNOWN_TASK_EVENT_ACTION;
      break;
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
    case "unassigned":
    case "assigned": {
      const assigning = event.kind === "assigned";
      const id = assigning ? event.toValue : event.fromValue;
      const saved = assigning ? event.nextAssigneeName : event.previousAssigneeName;
      const name = memberLabel(id, saved);
      targetFormerMember =
        options.roster.size > 0 &&
        id !== event.actorAccountId &&
        id !== null &&
        !options.roster.has(id) &&
        name !== "Former member";
      if (assigning && id === event.actorAccountId && id === options.currentAccountId) {
        return {
          kind: "person",
          actor: "You",
          isFormerMember: false,
          actionText: "assigned it to yourself",
        };
      }
      actionText = assigning
        ? `assigned it to ${id === event.actorAccountId ? "themselves" : name}`
        : `unassigned ${name}`;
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
  next,
  statusNames,
  roster,
  currentAccountId,
  now,
}: {
  readonly event: TaskActivityEvent;
  readonly next?: TaskActivityEntry | undefined;
  readonly statusNames: ReadonlyMap<string, string>;
  readonly roster: TaskActivityRoster;
  readonly currentAccountId: string | null;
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
    next,
    statusNames,
    roster,
    currentAccountId,
  });

  const subTasks = event.payload && "subTasks" in event.payload ? event.payload.subTasks : null;
  const labels =
    event.kind === "labels_changed" && event.payload && "addedLabels" in event.payload
      ? event.payload
      : null;
  const reasons =
    event.mergedReasons ?? (event.reason ? [{ id: event.id, text: event.reason }] : []);
  const summary = (
    <span className="min-w-0 flex-1 text-body leading-5 wrap-anywhere text-fg-muted">
      <strong className={line.kind === "agent" ? "font-normal" : "font-semibold text-fg"}>
        {line.actor}
      </strong>
      {line.kind === "person" && line.isFormerMember && (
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
      {(line.targetFormerMember || (line.kind === "unassigned" && line.isFormerMember)) && (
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
    <TaskActivityRow
      event={event}
      now={now}
      mark={
        line.kind === "agent" ? (
          <AgentMark agent={line.actor.replaceAll(" ", "-")} aria-hidden className="size-5" />
        ) : line.kind === "person" ? (
          <PersonMark name={line.actor} />
        ) : (
          <TaskActivityGlyph>
            {line.kind === "unassigned" ? (
              <UserX className="size-3.5" strokeWidth={1.5} />
            ) : (
              <Unlink className="size-3.5" strokeWidth={1.5} />
            )}
          </TaskActivityGlyph>
        )
      }
    >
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
    </TaskActivityRow>
  );
}
