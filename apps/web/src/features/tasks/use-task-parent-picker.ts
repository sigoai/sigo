import { runCommand } from "@sigo/commands";
import type { MoveTaskPositionInput, TaskRow } from "@sigo/tasks/contract";
import { use, useEffectEvent, useLayoutEffect, useState } from "react";

import { WindowSceneRole } from "../shell/scene-role.ts";
import { taskSubtreeIds } from "./task-detail-tree.ts";
import {
  activeTaskParentCommands,
  TASK_MOVE_COMMANDS,
  TASK_RELATION_COMMANDS,
  type TaskParentCommandId,
  type TaskParentCommands,
} from "./task-move-commands.ts";
import type { TaskParentPickerMode } from "./task-parent-picker.tsx";
import { isAppleTaskKeyboard } from "./task-undo-stack.ts";
import type { SettableRelationSide } from "./use-task-relations.tsx";

export function useTaskParentPicker({
  task,
  ancestors,
  childrenByParent,
  canMutate,
  moveTask,
  onRelation,
}: {
  readonly task: TaskRow;
  readonly ancestors: readonly TaskRow[];
  readonly childrenByParent: ReadonlyMap<string, readonly TaskRow[]>;
  readonly canMutate: boolean;
  readonly moveTask: (move: MoveTaskPositionInput) => void;
  readonly onRelation: (side: SettableRelationSide) => void;
}) {
  const [picker, setPicker] = useState<{ taskId: string; mode: TaskParentPickerMode } | null>(null);
  const sceneRole = use(WindowSceneRole);
  const mode = canMutate && picker?.taskId === task.id ? picker.mode : null;
  const hasParent = task.parentTaskId !== null;

  function handleCommand(id: TaskParentCommandId) {
    if (!canMutate) return;
    if (id === "remove-task-parent") {
      if (hasParent) moveTask({ ids: [task.id], parentTaskId: null });
      return;
    }
    const relation = TASK_RELATION_COMMANDS.find((command) => command.id === id);
    if (relation) {
      onRelation(relation.side);
      return;
    }
    setPicker({ taskId: task.id, mode: id === "set-task-parent" ? "parent" : "child" });
  }

  const dispatch = useEffectEvent(handleCommand);
  useLayoutEffect(() => {
    if (!canMutate || sceneRole !== "active") return;
    const commands: TaskParentCommands = {
      "set-task-parent": () => dispatch("set-task-parent"),
      "add-existing-sub-task": () => dispatch("add-existing-sub-task"),
      ...Object.fromEntries(TASK_RELATION_COMMANDS.map(({ id }) => [id, () => dispatch(id)])),
      ...(hasParent && { "remove-task-parent": () => dispatch("remove-task-parent") }),
    };
    activeTaskParentCommands.setState({ commands });
    return () => {
      if (activeTaskParentCommands.getState().commands === commands) {
        activeTaskParentCommands.setState({ commands: null });
      }
    };
  }, [canMutate, hasParent, sceneRole]);

  function run(id: TaskParentCommandId) {
    runCommand(TASK_MOVE_COMMANDS, id, {
      platform: isAppleTaskKeyboard ? "macos" : "linux",
      taskParentCommands: canMutate ? { [id]: () => handleCommand(id) } : undefined,
    });
  }

  function select(candidate: TaskRow) {
    if (mode === "parent" && candidate.id !== task.parentTaskId) {
      moveTask({ ids: [task.id], parentTaskId: candidate.id });
    } else if (mode === "child" && candidate.parentTaskId !== task.id) {
      moveTask({ ids: [candidate.id], parentTaskId: task.id });
    }
    setPicker(null);
  }

  const excluded =
    mode === "parent"
      ? taskSubtreeIds(task.id, childrenByParent)
      : new Set([task.id, ...ancestors.map(({ id }) => id)]);
  return { mode, excluded, select, run, close: () => setPicker(null) };
}
