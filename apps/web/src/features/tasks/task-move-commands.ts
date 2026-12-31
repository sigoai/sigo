import {
  createCommandRegistry,
  type Command,
  type CommandRegistry,
  type DefaultBindings,
  type ExecutionContext,
} from "@sigo/commands";
import { createStore } from "@sigo/state";
import type { TaskRelationSide } from "@sigo/tasks/contract";

const taskParentActions = {
  "set-task-parent": "Sub-task of...",
  "add-existing-sub-task": "Parent of...",
  "remove-task-parent": "Remove parent",
  "set-blocked-by": "Blocked by...",
  "set-blocking": "Blocking...",
  "set-related-to": "Related to...",
  "set-duplicate-of": "Duplicate of...",
} as const;

export type TaskParentCommandId = keyof typeof taskParentActions;
export type TaskParentCommands = Partial<Record<TaskParentCommandId, () => void>>;

/** The commands that set a relation, with the key that follows `M`, in the order of `Mark as`. */
export const TASK_RELATION_COMMANDS = [
  { id: "set-blocked-by", side: "blocked_by", key: "b" },
  { id: "set-blocking", side: "blocking", key: "x" },
  { id: "set-related-to", side: "related_to", key: "r" },
  { id: "set-duplicate-of", side: "duplicate_of", key: "m" },
] as const satisfies readonly {
  readonly id: TaskParentCommandId;
  readonly side: TaskRelationSide;
  readonly key: string;
}[];

export function taskParentCommandTitle(id: TaskParentCommandId): string {
  return taskParentActions[id];
}

export interface TaskMoveCommandContext extends ExecutionContext {
  readonly taskParentCommands?: TaskParentCommands | undefined;
  readonly moveFocusedSubTask?: (direction: -1 | 1) => void;
  readonly moveBoardTasks?: () => void;
}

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

export const taskMoveCommands: readonly Command<TaskMoveCommandContext, undefined>[] = [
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
      visible: (context: TaskMoveCommandContext) => !!context.taskParentCommands?.[id],
      availability: (context: TaskMoveCommandContext) =>
        context.taskParentCommands?.[id]
          ? ({ available: true } as const)
          : ({ available: false, reason: "Open an editable Task" } as const),
      run: (context: TaskMoveCommandContext) => context.taskParentCommands?.[id]?.(),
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

export const TASK_MOVE_COMMANDS: CommandRegistry<TaskMoveCommandContext> =
  createCommandRegistry(taskMoveCommands);
