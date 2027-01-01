import {
  queryTasks,
  resolveTaskStatus,
  selectSubTaskProgress,
  TASK_ASSIGNEE_ME,
  type SubTaskDisplayMode,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import type { WorkspaceMember } from "@sigo/workspaces/contract";
import { useState } from "react";

import { ProjectTaskKanban } from "../../features/tasks/project-task-kanban.tsx";
import { TaskDisplayMenu } from "../../features/tasks/task-display-menu.tsx";
import { TaskListGroupHeader } from "../../features/tasks/task-list-group-header.tsx";
import { flattenGroups, virtualItemKey } from "../../features/tasks/task-list-items.ts";
import { TaskListRow } from "../../features/tasks/task-list-row.tsx";
import { cn } from "../../ui/index.ts";
import type { GalleryGroup } from "../entry.ts";
import { GalleryState } from "../gallery-frame.tsx";

const NOW = Date.UTC(2026, 11, 11, 12);
const MEI: WorkspaceMember = {
  accountId: "mei",
  name: "Mei",
  role: "owner",
  joinedAt: NOW,
  via: "created",
  you: true,
};

function status(
  id: string,
  name: string,
  category: TaskStatusRow["category"],
  position: number,
  color: TaskStatusRow["color"],
): TaskStatusRow {
  return {
    id,
    name,
    nameKey: name.toLowerCase(),
    description: "",
    color,
    category,
    position,
    roles: [],
    mergedIntoId: null,
    deletedAt: null,
    createdBy: "mei",
    updatedBy: "mei",
    createdAt: NOW,
    updatedAt: NOW,
  };
}

const STATUSES: readonly TaskStatusRow[] = [
  status("status_backlog", "Backlog", "backlog", 0, "label-gray"),
  status("status_planned", "Todo", "unstarted", 0, "label-gray"),
  status("status_next_up", "Next up", "unstarted", 1, "label-teal"),
  status("status_in_progress", "In progress", "started", 0, "label-yellow"),
  status("status_in_review", "In review", "started", 1, "label-blue"),
  status("status_changes_requested", "Changes requested", "started", 2, "label-red"),
  status("status_staging", "Staging", "started", 3, "label-violet"),
  status("status_accepted", "Done", "completed", 0, "label-green"),
  status("status_canceled", "Canceled", "canceled", 0, "label-gray"),
  status("status_duplicate", "Duplicate", "canceled", 1, "label-gray"),
];

function task(number: number, title: string, fields: Partial<TaskRow> = {}): TaskRow {
  return {
    id: String(number),
    number,
    identifier: `PAY-${String(number)}`,
    title,
    statusId: "status_in_progress",
    priority: "high",
    assignee: { kind: "member", accountId: "mei" },
    dueDate: null,
    descriptionMarkdown: "",
    descriptionSource: "client",
    projectId: null,
    outcomeId: null,
    parentTaskId: null,
    subTaskOrderKey: null,
    manualOrderKey: "aV",
    labelIds: [],
    createdBy: "mei",
    createdAt: NOW,
    updatedAt: NOW - 600_000,
    deletedAt: null,
    deletedBy: null,
    ...fields,
  };
}

const TASKS = [
  task(40, "Safari checkout fixes", { assignee: null }),
  task(41, "Fix Safari pay click", {
    parentTaskId: "40",
    subTaskOrderKey: "a0",
    statusId: "status_in_review",
    priority: "urgent",
  }),
  task(51, "Replace the passive click listener on the pay button", {
    parentTaskId: "41",
    subTaskOrderKey: "a0",
  }),
  task(56, "Rebind the listener after the pay window closes", {
    parentTaskId: "51",
    subTaskOrderKey: "a0",
  }),
  task(57, "Cover the rebind with a WebKit test", { parentTaskId: "56", subTaskOrderKey: "a0" }),
  task(45, "Safari 16 Apple Pay sheet fallback", {
    parentTaskId: "40",
    subTaskOrderKey: "a1",
    statusId: "status_next_up",
  }),
  task(46, "Record the browser trace", {
    parentTaskId: "40",
    subTaskOrderKey: "a2",
    statusId: "status_accepted",
  }),
  task(47, "Support Safari 15", {
    parentTaskId: "40",
    subTaskOrderKey: "a3",
    statusId: "status_canceled",
  }),
  task(43, "Move invoices to the new PDF renderer", { statusId: "status_staging" }),
  task(42, "Apple Pay on web checkout", { statusId: "status_next_up" }),
];
const BY_ID = new Map(TASKS.map((task) => [task.id, task]));
const PROGRESS = selectSubTaskProgress(TASKS, STATUSES);
const STATUS_BY_ID = new Map(STATUSES.map((status) => [status.id, status]));
const OWNERS = new Map([[MEI.accountId, MEI.name]]);

function noop() {}

const VIEWS = [
  { state: "nested", title: "Nested sub-tasks" },
  { state: "flat", title: "Flat list", initialMode: "flat" },
  { state: "hidden", title: "Top-level Tasks", initialMode: "hidden" },
  { state: "parent-filtered", title: "Parent filtered out", mine: true },
  { state: "sub-tasks-board", title: "Kanban", kanban: true },
] as const;

function TaskListExample({
  initialMode = "nested",
  mine = false,
  kanban = false,
}: {
  readonly initialMode?: SubTaskDisplayMode;
  readonly mine?: boolean;
  readonly kanban?: boolean;
}) {
  const [mode, setMode] = useState(initialMode);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const groups = queryTasks({
    tasks: TASKS,
    statuses: STATUSES,
    filters: mine ? { assignees: [TASK_ASSIGNEE_ME] } : {},
    currentAccountId: MEI.accountId,
    list: { subTasks: mode, collapsedTaskIds: collapsed },
  }).groups;

  return (
    <>
      <div className="mb-2 flex justify-end">
        <TaskDisplayMenu
          subTasks={mode}
          onSubTasksChange={setMode}
          onGroupingChange={noop}
          ordering="priority"
          onOrderingChange={noop}
        />
      </div>
      {kanban ? (
        <ProjectTaskKanban
          groups={groups}
          statuses={STATUSES}
          tasksById={BY_ID}
          progressByParent={PROGRESS}
          memberNameById={OWNERS}
          now={NOW}
          canMutate
          onOpenTask={noop}
          onChangeStatus={noop}
        />
      ) : (
        flattenGroups(groups, new Set()).map((item, index) =>
          item.kind === "task" ? (
            <TaskListRow
              key={item.task.id}
              task={item.task}
              hierarchy={{
                depth: item.depth,
                expanded: item.expanded,
                parent:
                  item.depth === 0 && item.task.parentTaskId
                    ? BY_ID.get(item.task.parentTaskId)
                    : undefined,
                progress: PROGRESS.get(item.task.id),
                onToggle: () =>
                  setCollapsed((current) => {
                    const next = new Set(current);
                    if (!next.delete(item.task.id)) next.add(item.task.id);
                    return next;
                  }),
              }}
              now={NOW}
              workspaceKey="PAY"
              widestNumber="PAY-00"
              status={resolveTaskStatus(item.task.statusId, STATUS_BY_ID)}
              statuses={STATUSES}
              members={[MEI]}
              memberNameById={OWNERS}
              selected={false}
              canMutate
              activePicker={null}
              onActivePickerChange={noop}
              onSelectRow={noop}
              onOpenTask={noop}
              onChangeStatus={noop}
              onChangePriority={noop}
              onChangeAssignee={noop}
              onChangeDueDate={noop}
              onDeleteTask={noop}
            />
          ) : (
            <TaskListGroupHeader
              key={virtualItemKey(item, index)}
              item={item}
              statuses={STATUSES}
              onToggleClosed={noop}
            />
          ),
        )
      )}
    </>
  );
}

function TaskListViewsGallery() {
  return VIEWS.flatMap(({ state, title, ...props }) =>
    (["wide", "narrow"] as const).map((width) => (
      <GalleryState key={`${state}-${width}`} title={title} code={`state=${state} width=${width}`}>
        <div
          className={cn(
            "w-full min-w-0 rounded-panel bg-surface-card p-3",
            "@container/task-list",
            width === "wide" ? "max-w-210" : "max-w-105",
          )}
        >
          <TaskListExample {...props} />
        </div>
      </GalleryState>
    )),
  );
}

export const taskListViewEntries = {
  "task-list-views": { covers: [], render: TaskListViewsGallery },
} satisfies GalleryGroup;
