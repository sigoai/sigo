import type { ChatRowVm, PermissionOptionVm, PermissionPromptVm } from "./types.ts";

/** What the row above the message field offers (decision 0169). */
export type NextStep = "ask" | "finished" | "next" | "none";

/** What a person can ask of a finished turn. The agent gets these words and nothing more. */
export const FINISHED_WORDS = ["Open a pull request", "Explain it to me"] as const;

export interface NextStepInput {
  readonly permission: PermissionPromptVm | null;
  readonly approvalOpen: boolean;
  /** The agent takes a message and does nothing else. */
  readonly ready: boolean;
  readonly changedFiles: number;
  /** A question was answered here, and no message went out after it. */
  readonly answered: boolean;
}

/** Short enough for a row of buttons (decision 0169). */
const SHORT_ANSWERS = 3;
const SHORT_ANSWER_LENGTH = 28;

/** Whether the options read well as buttons: at most three, and none longer than 28 characters. */
function hasShortAnswers(labels: readonly string[]): boolean {
  return (
    labels.length <= SHORT_ANSWERS && labels.every((label) => label.length <= SHORT_ANSWER_LENGTH)
  );
}

/** An option without the number that the terminal puts in front of it: the key says that. */
export function optionText({ label }: PermissionOptionVm): string {
  return label.replace(/^\d+[.)]\s+/, "");
}

/** Whether the question can only be answered in the terminal. */
export function isTerminalOnly(permission: PermissionPromptVm): boolean {
  return permission.multiple || permission.options.length === 0;
}

/** Whether the answers fit in one row of buttons. Others stay rows, so no word is cut. */
export function isShortRequest(permission: PermissionPromptVm): boolean {
  return (
    !permission.settled &&
    !isTerminalOnly(permission) &&
    permission.options.every((option) => !option.description) &&
    hasShortAnswers(permission.options.map(optionText))
  );
}

export function resolveNextStep(input: NextStepInput): NextStep {
  const { permission } = input;
  if (input.approvalOpen) return "none";
  if (permission && !permission.settled) return isShortRequest(permission) ? "ask" : "none";
  if (permission?.settled) return "next";
  if (input.ready && input.changedFiles > 0) return "finished";
  return input.answered ? "next" : "none";
}

/** The rows since the person last said something. */
export function lastTurn(rows: readonly ChatRowVm[]): readonly ChatRowVm[] {
  return rows.slice(rows.findLastIndex((row) => row.role === "user") + 1);
}
