import {
  DEFAULT_TASK_STATUSES,
  queryTasks,
  resolveTaskStatus,
  selectSubTaskProgress,
  type SubTaskDisplayMode,
  type TaskRow,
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

function task(number: number, title: string, fields: Partial<TaskRow> = {}): TaskRow {
  return {
    id: String(number),
    number,
    identifier: `PAY-${String(number)}`,
    title,
    statusId: "status_in_progress",
    priority: "high",
    ownerId: "mei",
    dueDate: null,
    descriptionMarkdown: "",
    descriptionSource: "client",
    projectId: null,
    parentTaskId: null,
    sortKey: null,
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
  task(40, "Safari checkout fixes", { ownerId: null }),
  task(41, "Fix Safari pay click", {
    parentTaskId: "40",
    sortKey: "a0",
    statusId: "status_in_review",
    priority: "urgent",
  }),
  task(51, "Replace the passive click listener on the pay button", {
    parentTaskId: "41",
    sortKey: "a0",
  }),
  task(56, "Rebind the listener after the pay window closes", {
    parentTaskId: "51",
    sortKey: "a0",
  }),
  task(57, "Cover the rebind with a WebKit test", { parentTaskId: "56", sortKey: "a0" }),
  task(45, "Safari 16 Apple Pay sheet fallback", {
    parentTaskId: "40",
    sortKey: "a1",
    statusId: "status_planned",
  }),
  task(46, "Record the browser trace", {
    parentTaskId: "40",
    sortKey: "a2",
    statusId: "status_accepted",
  }),
  task(47, "Support Safari 15", { parentTaskId: "40", sortKey: "a3", statusId: "status_canceled" }),
];
const BY_ID = new Map(TASKS.map((task) => [task.id, task]));
const PROGRESS = selectSubTaskProgress(TASKS, DEFAULT_TASK_STATUSES);
const STATUS_BY_ID = new Map(DEFAULT_TASK_STATUSES.map((status) => [status.id, status]));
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
    scope: mine ? "mine" : "all",
    currentAccountId: MEI.accountId,
    list: { subTasks: mode, collapsedTaskIds: collapsed },
  }).groups;

  return (
    <>
      <div className="mb-2 flex justify-end">
        <TaskDisplayMenu subTasks={mode} onSubTasksChange={setMode} onGroupingChange={noop} />
      </div>
      {kanban ? (
        <ProjectTaskKanban
          groups={groups}
          statuses={DEFAULT_TASK_STATUSES}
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
              status={resolveTaskStatus(item.task.statusId, STATUS_BY_ID)}
              statuses={DEFAULT_TASK_STATUSES}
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
              onChangeOwner={noop}
              onChangeDueDate={noop}
              onDeleteTask={noop}
            />
          ) : (
            <TaskListGroupHeader
              key={virtualItemKey(item, index)}
              item={item}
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
