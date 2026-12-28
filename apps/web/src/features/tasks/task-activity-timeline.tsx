import { listTaskEvents } from "@sigo/tasks/client";
import {
  collapseTaskTimeline,
  mergeTaskLabelActivity,
  type TaskEvent,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import type { WorkspaceMember } from "@sigo/workspaces/contract";
import type { WorkspaceSyncSession } from "@sigo/workspaces/headless";
import { useQuery } from "@tanstack/react-query";
import { ChevronsUpDown } from "lucide-react";
import { useState } from "react";

import { ActivityEventRow } from "./task-activity-event-row.tsx";

// Task Activity system timeline matching DeskTaskDetail (Decision 0066, 0072, 0124; SIGO-654):
// fetches & caches on demand via `listTaskEvents`, renders all system event kinds including
// `unassigned` and `marked accepted without review`, collapses runs of > 3 consecutive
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
  const currentAccountId = members.find((member) => member.you)?.accountId;

  const timeline = mergeTaskLabelActivity(events);
  const nextEvent = new Map(timeline.map((event, index) => [event.id, timeline[index + 1]]));
  const collapsed = collapseTaskTimeline(timeline, {
    isCollapsible: (event) =>
      event.via === undefined &&
      event.kind !== "labels_changed" &&
      event.kind !== "unknown" &&
      event.kind !== "work_started" &&
      event.kind !== "work_ended",
  });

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
                  next={nextEvent.get(item.event.id)}
                  statusNames={statusNames}
                  memberNames={memberNames}
                  activeMemberIds={activeMemberIds}
                  currentAccountId={currentAccountId}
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
                  next={nextEvent.get(ev.id)}
                  statusNames={statusNames}
                  memberNames={memberNames}
                  activeMemberIds={activeMemberIds}
                  currentAccountId={currentAccountId}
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
