import {
  assigneeAccountId,
  TASK_PRIORITY_LABELS,
  classifyTaskDueDate,
  resolveTaskStatus,
  type TaskPriority,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import type { WorkspaceMember, WorkspaceProject } from "@sigo/workspaces/contract";
import type { ReactNode } from "react";

import { TaskAgentProperty } from "./task-agent-property.tsx";
import { formatTaskDetailRelativeTime } from "./task-detail-helpers.ts";
import {
  DetailProjectProperty,
  DetailPropertyRow,
  FactButton,
  FactText,
  type FactLook,
  resolveCreatorLabel,
} from "./task-detail-properties-parts.tsx";
import {
  formatShortDueDate,
  TaskAssigneeAvatar,
  TaskPriorityIcon,
  TaskStatusGlyph,
} from "./task-glyphs.tsx";
import {
  TaskDueDatePicker,
  TaskAssigneePicker,
  TaskPriorityPicker,
  TaskStatusPicker,
} from "./task-pickers.tsx";

// Task Detail Properties column (wide viewport) and folded chips row (narrow viewport)
// matching DeskTaskDetail (`planned`, `former-member`, `guest`, `width=narrow`; Decision 0066, 0072, 0124).

export type DetailPickerKind = "status" | "priority" | "assignee" | "dueDate" | "labels";

export interface TaskDetailPropertiesProps {
  readonly labelControls: ReactNode;
  readonly relationFacts: ReactNode;
  /** "Waiting on PAY-39", while a blocker holds the Task. */
  readonly waiting: string | null;
  readonly task: TaskRow;
  readonly statuses: readonly TaskStatusRow[];
  readonly members: readonly WorkspaceMember[];
  readonly canMutate: boolean;
  readonly now: number;
  readonly activePicker: DetailPickerKind | null;
  readonly onActivePickerChange: (picker: DetailPickerKind | null) => void;
  readonly onChangeStatus: (statusId: string) => void;
  readonly onChangePriority: (priority: TaskPriority) => void;
  readonly onChangeAssignee: (accountId: string | null) => void;
  readonly onChangeDueDate: (dueDate: string | null) => void;
  readonly projects: readonly WorkspaceProject[];
  readonly project: WorkspaceProject | undefined;
  readonly parentIdentifier: string | null;
  readonly onChangeProject: (projectId: string | null) => void;
  /** Optional creator display name fallback resolved from the `created` Activity event when departed. */
  readonly creatorFallbackName?: string | undefined;
}

/** What each fact says, in the column and in the one line of a narrow window. */
export function taskFactLooks({
  task,
  statuses,
  members,
  canMutate,
  now,
}: Pick<TaskDetailPropertiesProps, "task" | "statuses" | "members" | "canMutate" | "now">) {
  const status =
    resolveTaskStatus(task.statusId, new Map(statuses.map((item) => [item.id, item]))) ??
    statuses[0];
  const accountId = assigneeAccountId(task.assignee);
  const assignee = accountId
    ? members.find((member) => member.accountId === accountId)?.name
    : undefined;
  const hasPriority = task.priority !== "none";
  return {
    status: {
      glyph: <TaskStatusGlyph status={status} statuses={statuses} />,
      text: status?.name ?? "Todo",
    },
    assignee: {
      glyph: <TaskAssigneeAvatar name={assignee} size="sm" withRole={false} />,
      text: assignee ?? "Unassigned",
      isEmpty: !assignee,
    },
    priority: {
      glyph: hasPriority && <TaskPriorityIcon priority={task.priority} withRole={false} />,
      text: hasPriority ? TASK_PRIORITY_LABELS[task.priority] : canMutate ? "Set priority" : "None",
      isEmpty: !hasPriority,
    },
    dueDate: {
      text: task.dueDate ? formatShortDueDate(task.dueDate) : canMutate ? "Add date" : "None",
      isEmpty: !task.dueDate,
      isOverdue: classifyTaskDueDate(task.dueDate, now) === "overdue",
    },
  } satisfies Record<string, FactLook>;
}

/** Opens and closes one picker, and leaves another one that opened meanwhile alone. */
export function pickerOpener({
  activePicker,
  onActivePickerChange,
}: Pick<TaskDetailPropertiesProps, "activePicker" | "onActivePickerChange">) {
  return (kind: DetailPickerKind) => ({
    open: activePicker === kind,
    onOpenChange: (open: boolean) =>
      onActivePickerChange(open ? kind : activePicker === kind ? null : activePicker),
  });
}

/** The facts of a Task, one below the other (DeskTaskDetail board, decision 0273). */
export function TaskDetailFacts(props: TaskDetailPropertiesProps) {
  const {
    task,
    statuses,
    members,
    canMutate,
    now,
    onChangeStatus,
    onChangePriority,
    onChangeAssignee,
    onChangeDueDate,
    creatorFallbackName,
    labelControls,
    relationFacts,
    waiting,
    projects,
    project,
    parentIdentifier,
    onChangeProject,
  } = props;
  const looks = taskFactLooks(props);
  const picker = pickerOpener(props);

  return (
    <div className="w-full">
      <DetailPropertyRow label="Status">
        {canMutate ? (
          <TaskStatusPicker
            value={task.statusId}
            statuses={statuses}
            {...picker("status")}
            onChange={onChangeStatus}
            trigger={<FactButton label="Status" look={looks.status} />}
          />
        ) : (
          <FactText {...looks.status} />
        )}
        {waiting && (
          <p className="m-0 -mt-1 pb-1.5 pl-7.5 text-label leading-4 text-fg-subtle">{waiting}</p>
        )}
      </DetailPropertyRow>

      <DetailPropertyRow label="Assignee">
        {canMutate ? (
          <TaskAssigneePicker
            value={assigneeAccountId(task.assignee)}
            members={members}
            {...picker("assignee")}
            onChange={onChangeAssignee}
            trigger={<FactButton label="Assignee" look={looks.assignee} />}
          />
        ) : (
          <FactText {...looks.assignee} />
        )}
      </DetailPropertyRow>

      {task.work && (
        <DetailPropertyRow label="Agent">
          <TaskAgentProperty task={task} work={task.work} now={now} detail />
        </DetailPropertyRow>
      )}

      <DetailPropertyRow label="Priority">
        {canMutate ? (
          <TaskPriorityPicker
            value={task.priority}
            {...picker("priority")}
            onChange={onChangePriority}
            trigger={<FactButton label="Priority" look={looks.priority} />}
          />
        ) : (
          <FactText {...looks.priority} />
        )}
      </DetailPropertyRow>

      <DetailPropertyRow label="Due date">
        {canMutate ? (
          <TaskDueDatePicker
            value={task.dueDate}
            now={now}
            {...picker("dueDate")}
            onChange={onChangeDueDate}
            trigger={<FactButton label="Due date" look={looks.dueDate} />}
          />
        ) : (
          <FactText {...looks.dueDate} />
        )}
      </DetailPropertyRow>

      <DetailPropertyRow label="Project">
        <DetailProjectProperty
          task={task}
          canMutate={canMutate}
          projects={projects}
          project={project}
          parentIdentifier={parentIdentifier}
          onChangeProject={onChangeProject}
        />
      </DetailPropertyRow>

      {labelControls}
      {relationFacts}
      <p
        title={`Created ${resolveCreatorLabel(task, members, creatorFallbackName)}`}
        className="m-0 mt-4 text-label text-fg-subtle"
      >
        Updated {formatTaskDetailRelativeTime(task.updatedAt, now)}
      </p>
    </div>
  );
}

/** The facts beside the page, in a window that has the room. */
export function TaskDetailPropertiesSidebar(props: TaskDetailPropertiesProps) {
  return (
    <aside
      aria-label="Properties"
      data-slot="task-detail-properties"
      className="w-64 flex-none self-start"
    >
      <TaskDetailFacts {...props} />
    </aside>
  );
}
