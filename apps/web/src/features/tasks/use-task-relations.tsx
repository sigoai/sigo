import {
  TASK_RELATION_PHRASES,
  TASK_RELATION_SIDES,
  TASK_RELATION_SIDE_LABELS,
  reachableTaskIds,
  taskRelationFromSide,
  taskRelationId,
  taskRelationSide,
  type TaskRelation,
  type TaskRelationSide,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import { useWorkspaceTaskRelations } from "@sigo/tasks/headless";
import { useState } from "react";

import { taskSubtreeIds } from "./task-detail-tree.ts";
import { TaskPickerDialog, type TaskPickerNote } from "./task-picker-dialog.tsx";
import { TaskRelationFacts, type TaskRelationFact } from "./task-relation-facts.tsx";
import { useWaitingTasks, waitingLabel } from "./task-waiting.tsx";
import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

/** What someone can set from the page of a Task. `Duplicates` is only read there. */
export type SettableRelationSide = Exclude<TaskRelationSide, "duplicates">;

function ref(row: TaskRow): string {
  return row.identifier ?? row.title;
}

/** The relations of the Task on the page, the picker that sets one, and what every Task waits on. */
export function useTaskRelations({
  task,
  rows,
  statuses,
  ancestors,
  childrenByParent,
  onOpenTask,
}: {
  readonly task: TaskRow;
  readonly rows: readonly TaskRow[];
  readonly statuses: readonly TaskStatusRow[];
  readonly ancestors: readonly TaskRow[];
  readonly childrenByParent: ReadonlyMap<string, readonly TaskRow[]>;
  readonly onOpenTask: (task: TaskRow) => void;
}) {
  const { session, canMutate, changeTaskRelations } = useWorkspaceTasksSession();
  const relations = useWorkspaceTaskRelations(session);
  const waitingByTask = useWaitingTasks(session, rows, statuses);
  const blockers = waitingByTask.get(task.id);
  const [picker, setPicker] = useState<{ taskId: string; side: SettableRelationSide } | null>(null);
  const side = canMutate && picker?.taskId === task.id ? picker.side : null;

  const live = new Map(rows.filter((row) => row.deletedAt === null).map((row) => [row.id, row]));
  const facts = relations
    .flatMap((relation): TaskRelationFact[] => {
      const read = taskRelationSide(relation, task.id);
      const other = read && live.get(read.otherTaskId);
      return other ? [{ relation, side: read.side, other }] : [];
    })
    .toSorted(
      (left, right) =>
        TASK_RELATION_SIDES.indexOf(left.side) - TASK_RELATION_SIDES.indexOf(right.side),
    );

  function select(other: TaskRow) {
    if (side) {
      changeTaskRelations(
        { add: [taskRelationFromSide(task.id, side, other.id)] },
        `${ref(task)} is ${TASK_RELATION_PHRASES[side]} ${ref(other)}`,
      );
    }
    setPicker(null);
  }

  function remove({ relation, side: removed, other }: TaskRelationFact) {
    changeTaskRelations(
      { remove: [relation] },
      `${ref(task)} is no longer ${TASK_RELATION_PHRASES[removed]} ${ref(other)}`,
    );
  }

  return {
    waitingByTask,
    open: (next: SettableRelationSide) => {
      if (canMutate) setPicker({ taskId: task.id, side: next });
    },
    properties: {
      /** "Waiting on PAY-39", while a blocker holds the Task. */
      waiting: blockers ? waitingLabel(blockers) : null,
      relationFacts: (
        <TaskRelationFacts
          facts={facts}
          statuses={statuses}
          canMutate={canMutate}
          onOpenTask={onOpenTask}
          onRemove={remove}
        />
      ),
    },
    picker: side && (
      <TaskPickerDialog
        title={`${TASK_RELATION_SIDE_LABELS[side]}...`}
        description={`${TASK_RELATION_SIDE_LABELS[side]}...`}
        task={task}
        rows={rows}
        statuses={statuses}
        hidden={new Set([task.id])}
        noteFor={relationNotes({ task, side, relations, ancestors, childrenByParent })}
        onSelect={select}
        onClose={() => setPicker(null)}
      />
    ),
  };
}

/** Says why a Task cannot be chosen, by the rules that the Service applies (Decision 0072). */
function relationNotes({
  task,
  side,
  relations,
  ancestors,
  childrenByParent,
}: {
  readonly task: TaskRow;
  readonly side: SettableRelationSide;
  readonly relations: readonly (TaskRelation & { readonly id: string })[];
  readonly ancestors: readonly TaskRow[];
  readonly childrenByParent: ReadonlyMap<string, readonly TaskRow[]>;
}): (row: TaskRow) => TaskPickerNote | undefined {
  const set = new Set(relations.map(({ id }) => id));
  const above = new Set(ancestors.map(({ id }) => id));
  const below = taskSubtreeIds(task.id, childrenByParent);
  const circle = {
    blocked_by: {
      ids: () => reachableTaskIds(relations, "blocked_by", task.id, true),
      text: "Waits for this",
    },
    blocking: {
      ids: () => reachableTaskIds(relations, "blocked_by", task.id),
      text: "This waits for it",
    },
    duplicate_of: {
      ids: () => reachableTaskIds(relations, "duplicate_of", task.id, true),
      text: "Duplicate of this",
    },
    related_to: { ids: () => new Set<string>(), text: "" },
  }[side];
  const closes = circle.ids();

  return ({ id }) => {
    if (set.has(taskRelationId(taskRelationFromSide(task.id, side, id))))
      return { text: "Already set", set: true, disabled: true };
    if (above.has(id)) return { text: "Parent", disabled: true };
    if (below.has(id)) return { text: "Sub-task", disabled: true };
    return closes.has(id) ? { text: circle.text, disabled: true } : undefined;
  };
}
