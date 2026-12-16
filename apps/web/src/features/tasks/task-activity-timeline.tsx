import { listTaskEvents } from "@sigo/tasks/client";
import {
  TASK_PRIORITY_LABELS,
  collapseTaskTimeline,
  formatOwnerClearedNote,
  formatTaskEventSummary,
  type TaskEvent,
  type TaskPriority,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import type { WorkspaceMember } from "@sigo/workspaces/contract";
import type { WorkspaceSyncSession } from "@sigo/workspaces/headless";
import { useQuery } from "@tanstack/react-query";
import { ChevronsUpDown, Unlink, UserX } from "lucide-react";
import { useState } from "react";

import { cn } from "../../ui/index.ts";
import { formatShortDueDate } from "./task-glyphs.tsx";
import { WorkspaceActivityRow } from "./workspace-activity-row.tsx";

// Task Activity system timeline matching DeskTaskDetail (Decision 0066, 0072, 0124; SIGO-654):
// fetches & caches on demand via `listTaskEvents`, renders all system event kinds including
// `owner_cleared` and `marked accepted without review`, collapses runs of > 3 consecutive
// system lines into "Show N earlier events", and labels departed members `Former member`.

export interface TaskActivityTimelineProps {
  readonly serviceOrigin: string;
  readonly workspaceId: string;
  readonly taskId: string;
  readonly taskUpdatedAt: number;
  readonly session: WorkspaceSyncSession;
  readonly sessionSeq: number;
  readonly statuses: readonly TaskStatusRow[];
  readonly members: readonly WorkspaceMember[];
  readonly isOffline: boolean;
  readonly now: number;
  /** Optional static events for tests and Gallery fixtures. */
  readonly eventsOverride?: readonly TaskEvent[] | undefined;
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
  readonly actorLetter: string;
  readonly isFormerMember: boolean;
  readonly actionText: string;
  readonly targetFormerMember?: boolean | undefined;
}

function formatActivityLine(
  event: TaskEvent,
  options: {
    readonly statusNames: ReadonlyMap<string, string>;
    readonly memberNames: ReadonlyMap<string, string>;
    readonly activeMemberIds: ReadonlySet<string>;
    readonly hasRoster: boolean;
  },
): FormattedActivityLine {
  if (event.kind === "owner_cleared") {
    const rawNote =
      event.note ??
      formatOwnerClearedNote(
        (event.fromValue ? options.memberNames.get(event.fromValue) : undefined) ??
          event.actorName ??
          "Former member",
      );
    const prefix = "Owner cleared:";
    const rest = rawNote.startsWith(prefix) ? rawNote.slice(prefix.length).trim() : rawNote;
    return {
      kind: "owner-cleared",
      actor: prefix,
      actorLetter: "",
      isFormerMember: false,
      actionText: rest,
    };
  }

  if (event.kind === "parent_task_changed" && event.note) {
    return {
      kind: "parent-recovered",
      actor: "Parent removed",
      actorLetter: "",
      isFormerMember: false,
      actionText: event.note,
    };
  }

  const activeName = event.actorAccountId
    ? options.memberNames.get(event.actorAccountId)
    : undefined;
  const isFormerMember =
    options.hasRoster &&
    event.actorAccountId !== null &&
    !options.activeMemberIds.has(event.actorAccountId);
  const actor = activeName ?? event.actorName ?? "Former member";
  const actorLetter = actor.trim().slice(0, 1).toLocaleUpperCase() || "?";

  const statusLabel = (id: string | null): string =>
    id === null ? "None" : (options.statusNames.get(id) ?? id);
  const memberLabel = (id: string | null, fallbackName?: string | null): string => {
    if (id === null) return "Unassigned";
    const name = options.memberNames.get(id);
    if (name) return name;
    const savedName = fallbackName?.trim();
    if (savedName) return savedName;
    return options.hasRoster ? "Former member" : id;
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
        const isDepartedAssignee = options.hasRoster && !options.activeMemberIds.has(event.toValue);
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
        memberNames: options.memberNames,
      });
      actionText = full.startsWith(`${actor} `) ? full.slice(actor.length + 1) : full;
      break;
    }
  }

  return {
    kind: "person",
    actor,
    actorLetter,
    isFormerMember,
    actionText,
    ...(targetFormerMember && { targetFormerMember: true }),
  };
}

function ActivityEventRow({
  event,
  statusNames,
  memberNames,
  activeMemberIds,
  hasRoster,
  now,
}: {
  readonly event: TaskEvent;
  readonly statusNames: ReadonlyMap<string, string>;
  readonly memberNames: ReadonlyMap<string, string>;
  readonly activeMemberIds: ReadonlySet<string>;
  readonly hasRoster: boolean;
  readonly now: number;
}) {
  const line = formatActivityLine(event, {
    statusNames,
    memberNames,
    activeMemberIds,
    hasRoster,
  });

  const subTasks = event.payload && "subTasks" in event.payload ? event.payload.subTasks : null;
  const summary = (
    <span className="min-w-0 flex-1 text-body leading-5 text-fg-muted">
      <strong className="font-semibold text-fg">{line.actor}</strong>
      {line.isFormerMember && (
        <span
          data-slot="former-member-label"
          className="ml-1.5 inline-flex items-center rounded-capsule bg-fill-regular px-1.5 py-0 text-caption font-normal text-fg-subtle"
        >
          Former member
        </span>
      )}{" "}
      <span>{line.actionText}</span>
      {line.targetFormerMember && (
        <span
          data-slot="former-member-label"
          className="ml-1.5 inline-flex items-center rounded-capsule bg-fill-regular px-1.5 py-0 text-caption font-normal text-fg-subtle"
        >
          Former member
        </span>
      )}
    </span>
  );
  return (
    <WorkspaceActivityRow
      slot="task-activity-row"
      eventKind={event.kind}
      createdAt={event.createdAt}
      now={now}
      marker={
        line.kind !== "person" ? (
          <span
            aria-hidden="true"
            className="grid size-5 flex-none place-items-center text-fg-subtle"
          >
            {line.kind === "owner-cleared" ? (
              <UserX className="size-3.5" strokeWidth={1.5} />
            ) : (
              <Unlink className="size-3.5" strokeWidth={1.5} />
            )}
          </span>
        ) : (
          <span
            aria-hidden="true"
            className="grid size-5 flex-none place-items-center rounded-capsule bg-fill-strong text-caption font-semibold text-fg"
          >
            {line.actorLetter}
          </span>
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
    </WorkspaceActivityRow>
  );
}

export function TaskActivityTimeline({
  serviceOrigin,
  workspaceId,
  taskId,
  taskUpdatedAt,
  session,
  sessionSeq,
  statuses,
  members,
  isOffline,
  now,
  eventsOverride,
}: TaskActivityTimelineProps) {
  const [expandedFoldKeys, setExpandedFoldKeys] = useState<ReadonlySet<string>>(() => new Set());

  const eventsQuery = useQuery({
    queryKey: [
      "service",
      serviceOrigin,
      "workspaces",
      workspaceId,
      "tasks",
      taskId,
      "events",
      taskUpdatedAt,
      sessionSeq,
    ],
    queryFn: () => listTaskEvents(session, taskId),
    enabled: eventsOverride === undefined && !isOffline,
    placeholderData: (previous) => previous,
    retry: false,
  });

  const events = eventsOverride ?? eventsQuery.data ?? [];
  const statusNames = new Map<string, string>();
  for (const status of statuses) {
    statusNames.set(status.id, status.name);
  }
  const memberNames = new Map<string, string>();
  const activeMemberIds = new Set<string>();
  for (const member of members) {
    memberNames.set(member.accountId, member.name);
    activeMemberIds.add(member.accountId);
  }
  const hasRoster = members.length > 0;

  const collapsed = collapseTaskTimeline(events);

  function expandFold(foldKey: string) {
    setExpandedFoldKeys((previous) => {
      const next = new Set(previous);
      next.add(foldKey);
      return next;
    });
  }

  return (
    <section
      aria-label="Activity"
      data-slot="task-activity"
      className="flex flex-col gap-3 border-t border-line-hair pt-3.5"
    >
      <div className="flex items-center gap-2.5">
        <h2 className="m-0 text-body-lg font-semibold text-fg">Activity</h2>
      </div>

      {events.length === 0 && isOffline ? (
        <p className="m-0 text-body text-fg-subtle">Activity will load once you are back online.</p>
      ) : events.length === 0 && eventsQuery.isError ? (
        <div className="flex items-center gap-2 text-body text-fg-subtle">
          <span>Could not load activity.</span>
          <button
            type="button"
            onClick={() => void eventsQuery.refetch()}
            className="cursor-pointer rounded-capsule border-0 bg-fill-regular px-2.5 py-0.5 text-label font-medium text-fg hover:bg-fill-hover"
          >
            Retry
          </button>
        </div>
      ) : (
        <ol className="m-0 flex list-none flex-col gap-3 p-0">
          {collapsed.map((item) => {
            if (item.kind === "event") {
              return (
                <ActivityEventRow
                  key={item.event.id}
                  event={item.event}
                  statusNames={statusNames}
                  memberNames={memberNames}
                  activeMemberIds={activeMemberIds}
                  hasRoster={hasRoster}
                  now={now}
                />
              );
            }
            const foldKey = item.events.map((ev) => ev.id).join(",");
            if (expandedFoldKeys.has(foldKey)) {
              return item.events.map((ev) => (
                <ActivityEventRow
                  key={ev.id}
                  event={ev}
                  statusNames={statusNames}
                  memberNames={memberNames}
                  activeMemberIds={activeMemberIds}
                  hasRoster={hasRoster}
                  now={now}
                />
              ));
            }
            return (
              <li key={foldKey} data-slot="task-activity-collapsed" className="flex items-center">
                <button
                  type="button"
                  onClick={() => expandFold(foldKey)}
                  className="inline-flex cursor-pointer items-center gap-2.5 rounded-row border-0 bg-transparent px-0 py-0.5 text-left text-body leading-5 text-fg-subtle outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
                >
                  <span
                    aria-hidden="true"
                    className="grid size-5 flex-none place-items-center text-fg-subtle"
                  >
                    <ChevronsUpDown className="size-3" strokeWidth={1.6} />
                  </span>
                  <span className="font-medium text-fg-muted">{item.label}</span>
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
