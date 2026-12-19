import type { Command, DefaultBindings } from "@sigo/commands";
import { createStore } from "@sigo/state";

import type { WorkbenchCommandContext } from "../workbench/workbench-commands.ts";

const taskParentActions = {
  "set-task-parent": "Sub-task of...",
  "add-existing-sub-task": "Parent of...",
  "remove-task-parent": "Remove parent",
} as const;

export type TaskParentCommandId = keyof typeof taskParentActions;
export type TaskParentCommands = Partial<Record<TaskParentCommandId, () => void>>;

export const activeTaskParentCommands = createStore<{ commands: TaskParentCommands | null }>(
  () => ({ commands: null }),
);

export function isTaskParentCommand(id: string): id is TaskParentCommandId {
  return Object.hasOwn(taskParentActions, id);
}

function keys(chord?: string): DefaultBindings {
  const chords = chord ? [chord] : [];
  return { macos: chords, windows: chords, linux: chords };
}

export const taskMoveCommands: readonly Command<WorkbenchCommandContext, undefined>[] = [
  {
    id: "move-board-tasks",
    title: "Move Tasks",
    subject: undefined,
    target: "Tasks",
    defaultBindings: keys(),
    visible: (context) => !!context.moveBoardTasks,
    availability: (context) =>
      context.moveBoardTasks
        ? { available: true }
        : { available: false, reason: "Choose a Task destination" },
    run: (context) => context.moveBoardTasks?.(),
  },
  ...Object.keys(taskParentActions)
    .filter(isTaskParentCommand)
    .map((id) => ({
      id,
      title: taskParentActions[id],
      subject: undefined,
      target: "Current Task",
      defaultBindings: keys(id === "set-task-parent" ? "Shift+p" : undefined),
      visible: (context: WorkbenchCommandContext) => !!context.taskParentCommands?.[id],
      availability: (context: WorkbenchCommandContext) =>
        context.taskParentCommands?.[id]
          ? ({ available: true } as const)
          : ({ available: false, reason: "Open an editable Task" } as const),
      run: (context: WorkbenchCommandContext) => context.taskParentCommands?.[id]?.(),
    })),
  {
    id: "move-sub-task-up",
    title: "Move sub-task up",
    subject: undefined,
    target: "Focused sub-task",
    defaultBindings: keys("Alt+ArrowUp"),
    visible: (context) => !!context.moveFocusedSubTask,
    availability: (context) =>
      context.moveFocusedSubTask
        ? { available: true }
        : { available: false, reason: "Focus a sub-task row" },
    run: (context) => context.moveFocusedSubTask?.(-1),
  },
  {
    id: "move-sub-task-down",
    title: "Move sub-task down",
    subject: undefined,
    target: "Focused sub-task",
    defaultBindings: keys("Alt+ArrowDown"),
    visible: (context) => !!context.moveFocusedSubTask,
    availability: (context) =>
      context.moveFocusedSubTask
        ? { available: true }
        : { available: false, reason: "Focus a sub-task row" },
    run: (context) => context.moveFocusedSubTask?.(1),
  },
];
