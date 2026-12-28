// A Task as its owner reads and changes it, from Bot home and from its card over a page.
import { aboutOf, lendTaskSays, type LendCardContext } from "./lending-view.ts";
import type { LocalTask } from "./local-tasks.ts";

/** The words of a Task, apart from its checklist, as cards show them and fields edit them. */
export interface TaskWordsView {
  /** Counts the edits. An edit names the version that it was made from. */
  readonly version: number;
  readonly title: string;
  readonly about: string;
  readonly checks: readonly string[];
  /** Why nothing can be changed now. */
  readonly offline?: string;
}

export interface TaskDetailsView extends TaskWordsView {
  readonly what: "Needs you" | "Working" | "Nobody working";
  /** Who works on it, and what a change does. Unset when its computer is away. */
  readonly says?: string;
  /** False while the Bot still writes it. */
  readonly canEdit: boolean;
  /** Nobody goes on by itself, so the Bot has to be told. */
  readonly canTell: boolean;
}

/** Undefined for a Task that is over. */
export function taskDetailsView(
  task: LocalTask,
  context: Pick<LendCardContext, "botName" | "computer" | "now" | "offline">,
): TaskDetailsView | undefined {
  const { state } = task;
  if (state === "done" || state === "canceled") return undefined;
  const { computer, offline } = context;
  const what = (
    { needs_you: "Needs you", working: "Working", nobody_working: "Nobody working" } as const
  )[state];
  const says = detailsSay(task, context);
  return {
    what,
    version: task.requirementsVersion,
    title: task.title,
    about: aboutOf(task.description),
    checks: task.checklist,
    ...(offline
      ? { offline: `You can change or cancel this when ${computer} is back.` }
      : says !== undefined && { says }),
    canEdit: !(task.lent?.inUse && task.lent.giving === "drafting"),
    canTell: state === "nobody_working" && !!task.botId,
  };
}

const atWork = ({ attempts }: LocalTask) => {
  const state = attempts.at(-1)?.state;
  return state === "queued" || state === "running" || state === "waiting_for_limit";
};

function detailsSay(
  task: LocalTask,
  { botName, now }: Pick<LendCardContext, "botName" | "now">,
): string | undefined {
  const { lent } = task;
  if (lent?.inUse)
    return lent.giving === "drafting"
      ? `${botName} still writes this Task from the conversation in the terminal.`
      : lendTaskSays(task, lent, botName, now);
  if (task.state === "nobody_working")
    return task.botId
      ? `Nobody works on this Task now. Tell ${botName} what to do next, or cancel it.`
      : "Nobody works on this Task now. You can cancel it.";
  return atWork(task)
    ? "The agent at work does not get what you change here. It counts from the next time that an agent starts on this Task."
    : undefined;
}

export interface CancelTaskQuestion {
  readonly title: string;
  readonly text: string;
  readonly confirm: string;
  readonly keep: string;
}

/** Asked before a Task is canceled, because a canceled Task cannot be opened again. */
export function cancelTaskQuestion(task: LocalTask, botName: string): CancelTaskQuestion {
  const stops = task.botId
    ? `${botName} stops working on \u201c${task.title}\u201d`
    : `This cancels \u201c${task.title}\u201d`;
  const agent = task.lent
    ? ". The terminal and its agent stay as they are."
    : atWork(task)
      ? ", and its agent is stopped."
      : ".";
  return {
    title: "Cancel this Task?",
    text: `${stops}${agent}`,
    confirm: "Cancel Task",
    keep: "Keep Task",
  };
}

/** The first words of a message about a Task, for the message field of its Bot. */
export const aboutTaskDraft = (title: string): string => `About \u201c${title}\u201d: `;
