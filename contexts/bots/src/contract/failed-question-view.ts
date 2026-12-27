// What a failure shows: a Question in the error style, with its cause and the next steps (design decision 0208, rule A22).
// Presentational, like review-view.ts.
import type {
  AnswerDelivery,
  ComputerOfflineView,
  SettledLine,
  SettledView,
  TaskComputerView,
} from "./review-view.ts";
import { computerSubject, settledNote } from "./review-view.ts";

/** A Task whose agent did not get to an end. */
interface FailedTaskView {
  readonly taskTitle: string;
  /** How often it was tried. A Bot tries once more before it asks. */
  readonly tries: number;
}

/** What failed. The first five belong to a Task; the others are a turn of the Bot itself. */
export type FailureCauseView =
  | ({
      readonly kind: "worktree";
      /** The words of Git as they are. */
      readonly said: string;
    } & FailedTaskView)
  /** The Worktree is there, but the agent did not start. */
  | ({ readonly kind: "not_started"; readonly said: string } & FailedTaskView)
  | ({
      readonly kind: "gave_up";
      /** The words of the agent as they are; undefined when it gave no reason. */
      readonly said?: string;
    } & FailedTaskView)
  | ({ readonly kind: "lost" } & FailedTaskView)
  /** The Bot stopped the agent and nobody works on the Task since. */
  | ({ readonly kind: "stopped" } & FailedTaskView)
  | {
      readonly kind: "model";
      /** The model or its provider, such as `DeepSeek`. */
      readonly model: string;
      readonly said?: string;
      /** False for the turn of a Routine, whose prompt is not kept. */
      readonly canRetry: boolean;
    }
  | {
      readonly kind: "interrupted";
      readonly computer: TaskComputerView;
      /** What the person had sent. */
      readonly message?: string;
      readonly canRetry: boolean;
    };

export type FailureAnswer =
  | { readonly kind: "restart" }
  | { readonly kind: "tell"; readonly text: string }
  | { readonly kind: "cancel_task" }
  | { readonly kind: "retry" }
  | { readonly kind: "use_another_model" }
  | { readonly kind: "dismiss" };

export type FailureStateView =
  | { readonly state: "open"; readonly delivery: AnswerDelivery<FailureAnswer["kind"]> }
  | ComputerOfflineView
  | ({ readonly state: "answered"; readonly answer: FailureAnswer["kind"] } & SettledView)
  /** Something else settled it, such as a canceled Task or a newer message that went through. */
  | { readonly state: "no_longer_needed" };

export interface FailedQuestionView {
  readonly cause: FailureCauseView;
  /** How long it has waited, such as `6m`. */
  readonly waiting: string;
  readonly state: FailureStateView;
}

/** A next step that Sigo names itself, so the first one is filled (rule A5). */
export interface FailureStep {
  readonly label: string;
  readonly kind: FailureAnswer["kind"];
}

export interface FailureWords {
  /** The Task, when there is one. */
  readonly about?: string;
  readonly title: string;
  readonly text: string;
  /** Raw words of a program or an agent. Untrusted, never Markdown. */
  readonly said?: { readonly label: string; readonly text: string };
  /** The message of the person that was not finished. */
  readonly message?: string;
  readonly steps: readonly [FailureStep, ...FailureStep[]];
  /** The label of the field that `tell` opens. */
  readonly ask: string;
}

const CANCEL: FailureStep = { label: "Cancel Task\u2026", kind: "cancel_task" };
const RETRY: FailureStep = { label: "Retry", kind: "retry" };
const DISMISS: FailureStep = { label: "Dismiss", kind: "dismiss" };
const OTHER_MODEL: FailureStep = { label: "Use another model", kind: "use_another_model" };

const times = (count: number) => (count === 2 ? "twice" : `${count} times`);

export function failureWords(cause: FailureCauseView, botName: string): FailureWords {
  const tell: FailureStep = { label: `Tell ${botName} what to do\u2026`, kind: "tell" };
  const ask = `What should ${botName} do?`;
  const tried = (tries: number) => (tries > 1 ? ` ${botName} tried ${times(tries)}.` : "");
  switch (cause.kind) {
    case "worktree":
      return {
        about: cause.taskTitle,
        title: `The Worktree could not be made. How should ${botName} go on?`,
        text: `No agent was started, and your own files were not touched.${tried(cause.tries)}`,
        said: { label: "What Git said", text: cause.said },
        steps: [{ label: "Try again", kind: "restart" }, tell, CANCEL],
        ask,
      };
    case "not_started":
      return {
        about: cause.taskTitle,
        title: `The agent could not be started. How should ${botName} go on?`,
        text: `Nothing was changed.${tried(cause.tries)}`,
        said: { label: "What went wrong", text: cause.said },
        steps: [{ label: "Try again", kind: "restart" }, tell, CANCEL],
        ask,
      };
    case "gave_up":
      return {
        about: cause.taskTitle,
        title: "The agent could not finish this Task. What now?",
        text:
          cause.tries > 1
            ? `It said so itself. ${botName} started it once more, with the same result.`
            : "It said so itself.",
        ...(cause.said && { said: { label: "What the agent said", text: cause.said } }),
        steps: [{ label: `Tell ${botName} what to try\u2026`, kind: "tell" }, CANCEL],
        ask: `What should ${botName} try?`,
      };
    case "lost":
      return {
        about: cause.taskTitle,
        title: "The agent\u2019s terminal closed before it was done. Start again?",
        text: `${cause.tries > 1 ? `It happened ${times(cause.tries)}. ` : ""}Anything it changed is still in the Worktree.`,
        steps: [{ label: "Start again", kind: "restart" }, tell, CANCEL],
        ask,
      };
    case "stopped":
      return {
        about: cause.taskTitle,
        title: "The agent was stopped before it was done. Start again?",
        text: "Anything it changed is still in the Worktree.",
        steps: [{ label: "Start again", kind: "restart" }, tell, CANCEL],
        ask,
      };
    case "model":
      return {
        title: `${cause.model} did not answer`,
        text: `Nothing was changed.${cause.canRetry ? " Retry sends your message again." : ""}`,
        ...(cause.said && { said: { label: `What ${cause.model} said`, text: cause.said } }),
        steps: cause.canRetry ? [RETRY, OTHER_MODEL] : [OTHER_MODEL, DISMISS],
        ask,
      };
    case "interrupted":
      return {
        title: "Your message was not finished",
        text: `${computerSubject(cause.computer)} restarted while ${botName} was working on it. Part of it may be done already.`,
        ...(cause.message && { message: cause.message }),
        steps: cause.canRetry ? [RETRY, DISMISS] : [DISMISS],
        ask,
      };
  }
}

/** Canceling cannot be taken back, so the card asks once (rule A22). */
export function cancelTaskWords(botName: string): {
  readonly title: string;
  readonly text: string;
  readonly confirm: string;
  readonly keep: string;
} {
  return {
    title: "Cancel this Task?",
    text: `${botName} stops working on it. What was changed stays in the Worktree. A canceled Task cannot be opened again.`,
    confirm: "Cancel Task",
    keep: "Keep it",
  };
}

/** Undefined while the card itself is shown. */
export function failureLine(
  { cause, state }: FailedQuestionView,
  botName: string,
): SettledLine | undefined {
  if (state.state === "no_longer_needed") {
    const ofTask = cause.kind !== "model" && cause.kind !== "interrupted";
    return {
      result: "No longer needed",
      note: ofTask ? "You canceled the Task" : "A newer message went through",
    };
  }
  if (state.state !== "answered") return undefined;
  const result = {
    restart: "Started again",
    tell: `You told ${botName} what to ${cause.kind === "gave_up" ? "try" : "do"}`,
    cancel_task: "Task canceled",
    retry: "Sent again",
    use_another_model: "Another model chosen",
    dismiss: "Dismissed",
  }[state.answer];
  return { result, note: settledNote(state) };
}
