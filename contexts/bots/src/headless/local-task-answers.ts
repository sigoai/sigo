import { DOMAIN_CODES, isDaemonRpcError } from "@sigo/daemon-protocol";

import {
  acceptDelivery,
  answerAgentRequest,
  answerTaskFailure,
  cancelLocalTask,
  correctAgentAnswer,
  decideAgentGuardrail,
  discardKeptWorktree,
  openFollowUpTask,
  requestDeliveryChanges,
} from "../client.ts";
import {
  computerSubject,
  followUpTask,
  type AgentRequestReply,
  type CorrectAnswer,
  type FailureAnswer,
  type KeptWorktree,
  type LeftoverAnswer,
  type LocalTask,
  type ReviewAnswer,
  type TaskComputerView,
} from "../contract.ts";
import { BotReadOnlyError, type BotActionTarget } from "./bot-actions.ts";

/** What the owner decided about a Local Task, with exactly what was on the screen. */
export type DecideLocalTask = { readonly task: LocalTask } & (
  | { readonly on: "review"; readonly revision: number; readonly answer: ReviewAnswer }
  | {
      readonly on: "failure";
      readonly attemptId: string;
      /** The other answers belong to a failed turn of the Bot, which is no Local Task. */
      readonly answer: Extract<FailureAnswer, { kind: "restart" | "tell" | "cancel_task" }>;
    }
  | { readonly on: "leftover"; readonly kept: KeptWorktree; readonly answer: LeftoverAnswer }
  | { readonly on: "request"; readonly requestId: string; readonly answer: AgentRequestReply }
  | { readonly on: "answers"; readonly answer: CorrectAnswer }
);

export function sendDecision(
  rpc: BotActionTarget["rpc"],
  decision: DecideLocalTask,
  operationId: string,
  signal: AbortSignal | undefined,
): Promise<LocalTask> {
  const task = { taskId: decision.task.id, operationId };
  switch (decision.on) {
    case "review": {
      const { answer, revision } = decision;
      return answer.kind === "accept"
        ? acceptDelivery(rpc, { ...task, revision }, signal)
        : requestDeliveryChanges(rpc, { ...task, revision, feedback: answer.feedback }, signal);
    }
    case "failure": {
      const { answer, attemptId } = decision;
      if (answer.kind === "cancel_task") return cancelLocalTask(rpc, task, signal);
      return answerTaskFailure(
        rpc,
        {
          ...task,
          attemptId,
          ...(answer.kind === "restart" ? { restart: true } : { text: answer.text }),
        },
        signal,
      );
    }
    case "leftover": {
      const { attemptId, discardToken } = decision.kept;
      if (decision.answer.kind === "follow_up")
        return openFollowUpTask(
          rpc,
          { ...task, attemptId, ...followUpTask(decision.task, decision.kept) },
          signal,
        );
      if (discardToken === undefined) throw new Error("Sigo cannot discard this Worktree");
      return discardKeptWorktree(rpc, { taskId: task.taskId, attemptId, discardToken }, signal);
    }
    case "request": {
      const { answer, requestId } = decision;
      return answer.kind === "answer"
        ? answerAgentRequest(rpc, { ...task, requestId, answers: answer.answers }, signal)
        : decideAgentGuardrail(
            rpc,
            { ...task, requestId, approve: answer.kind === "approve" },
            signal,
          );
    }
    case "answers": {
      const { requestId, text } = decision.answer;
      return correctAgentAnswer(rpc, { ...task, requestId, text }, signal);
    }
  }
}

/** What was answered is not asked any more, so the answer never left this device. */
export class AnswerOutdatedError extends Error {
  override readonly name = "AnswerOutdatedError";
}

const CHANGED = "Something changed meanwhile. Look at it again.";

/** Why an answer did not arrive, as one sentence after `Not sent.`. */
export function answerProblem(error: unknown, computer: TaskComputerView): string {
  if (error instanceof BotReadOnlyError) return `${computerSubject(computer)} is offline.`;
  if (error instanceof AnswerOutdatedError) return CHANGED;
  if (!isDaemonRpcError(error)) return `${computerSubject(computer)} did not reply.`;
  if (error.domainCode === DOMAIN_CODES.VERSION_CONFLICT) return CHANGED;
  // The computer refuses in words for the owner, such as where a result is that Discard would delete.
  return error.domainCode === DOMAIN_CODES.INVALID_REQUEST && error.rpcMessage
    ? error.rpcMessage
    : `${computerSubject(computer)} could not do it.`;
}
