import {
  TasksService,
  NoPatchReason as ProtoNoPatchReason,
  type DaemonRpcClient,
} from "@sigo/daemon-protocol";

import type {
  AcceptDeliveryRequest,
  AnswerAgentRequestRequest,
  AnswerTaskFailureRequest,
  CancelLocalTaskRequest,
  CorrectAgentAnswerRequest,
  DecideAgentGuardrailRequest,
  DeliveryChange,
  DiscardKeptWorktreeRequest,
  EditLocalTaskRequest,
  LocalTask,
  LocalTaskList,
  OpenFollowUpTaskRequest,
  ReadDeliveryChangeRequest,
  RequestDeliveryChangesRequest,
} from "../contract.ts";
import { BotConversationError } from "./bot-conversation-protocol.ts";
import { decodeProposal } from "./lending-codec.ts";
import { decodeLocalTask, known } from "./local-task-codec.ts";

const NO_PATCH: ReadonlyMap<
  ProtoNoPatchReason,
  Extract<DeliveryChange, { noPatch: unknown }>["noPatch"]
> = new Map([
  [ProtoNoPatchReason.NOT_TEXT, "not_text"],
  [ProtoNoPatchReason.TOO_LONG, "too_long"],
  [ProtoNoPatchReason.GONE, "gone"],
]);

/** The Tasks of a Bot, the newest first, and the terminals that it offers to look after. */
export async function listLocalTasks(
  rpc: DaemonRpcClient,
  botId: string,
  signal?: AbortSignal,
): Promise<LocalTaskList> {
  const reply = await rpc.unary(
    TasksService.method.listLocalTasks,
    { botId },
    signal && { signal },
  );
  return {
    tasks: reply.tasks.map(decodeLocalTask),
    proposals: reply.lendProposals.map(decodeProposal).filter((proposal) => proposal !== undefined),
  };
}

/** Fails with `version_conflict` when the Task was edited after the version the person saw. */
export async function editLocalTask(
  rpc: DaemonRpcClient,
  request: EditLocalTaskRequest,
  signal?: AbortSignal,
): Promise<LocalTask> {
  const reply = await rpc.unary(
    TasksService.method.editLocalTask,
    { ...request },
    signal && { signal },
  );
  return decodeLocalTask(reply.task);
}

/** Accepts one Delivery revision. Fails with `version_conflict` when it is not the current one. */
export async function acceptDelivery(
  rpc: DaemonRpcClient,
  request: AcceptDeliveryRequest,
  signal?: AbortSignal,
): Promise<LocalTask> {
  const reply = await rpc.unary(
    TasksService.method.acceptDelivery,
    { ...request },
    signal && { signal },
  );
  return decodeLocalTask(reply.task);
}

export async function requestDeliveryChanges(
  rpc: DaemonRpcClient,
  request: RequestDeliveryChangesRequest,
  signal?: AbortSignal,
): Promise<LocalTask> {
  const reply = await rpc.unary(
    TasksService.method.requestDeliveryChanges,
    { ...request },
    signal && { signal },
  );
  return decodeLocalTask(reply.task);
}

export async function cancelLocalTask(
  rpc: DaemonRpcClient,
  request: CancelLocalTaskRequest,
  signal?: AbortSignal,
): Promise<LocalTask> {
  const reply = await rpc.unary(
    TasksService.method.cancelLocalTask,
    { ...request },
    signal && { signal },
  );
  return decodeLocalTask(reply.task);
}

export async function answerTaskFailure(
  rpc: DaemonRpcClient,
  request: AnswerTaskFailureRequest,
  signal?: AbortSignal,
): Promise<LocalTask> {
  const reply = await rpc.unary(
    TasksService.method.answerTaskFailure,
    { ...request },
    signal && { signal },
  );
  return decodeLocalTask(reply.task);
}

export async function openFollowUpTask(
  rpc: DaemonRpcClient,
  request: OpenFollowUpTaskRequest,
  signal?: AbortSignal,
): Promise<LocalTask> {
  const reply = await rpc.unary(
    TasksService.method.openFollowUpTask,
    { ...request },
    signal && { signal },
  );
  return decodeLocalTask(reply.task);
}

export async function answerAgentRequest(
  rpc: DaemonRpcClient,
  { answers, ...request }: AnswerAgentRequestRequest,
  signal?: AbortSignal,
): Promise<LocalTask> {
  const reply = await rpc.unary(
    TasksService.method.answerAgentRequest,
    { ...request, answers: answers.map(({ options, text }) => ({ options: [...options], text })) },
    signal && { signal },
  );
  return decodeLocalTask(reply.task);
}

export async function decideAgentGuardrail(
  rpc: DaemonRpcClient,
  request: DecideAgentGuardrailRequest,
  signal?: AbortSignal,
): Promise<LocalTask> {
  const reply = await rpc.unary(
    TasksService.method.decideAgentGuardrail,
    { ...request },
    signal && { signal },
  );
  return decodeLocalTask(reply.task);
}

/** Fails with `version_conflict` when something in the Worktree changed since the Task was read. */
export async function discardKeptWorktree(
  rpc: DaemonRpcClient,
  request: DiscardKeptWorktreeRequest,
  signal?: AbortSignal,
): Promise<LocalTask> {
  const reply = await rpc.unary(
    TasksService.method.discardKeptWorktree,
    { ...request },
    signal && { signal },
  );
  return decodeLocalTask(reply.task);
}

export async function correctAgentAnswer(
  rpc: DaemonRpcClient,
  request: CorrectAgentAnswerRequest,
  signal?: AbortSignal,
): Promise<LocalTask> {
  const reply = await rpc.unary(
    TasksService.method.correctAgentAnswer,
    { ...request },
    signal && { signal },
  );
  return decodeLocalTask(reply.task);
}

/** The change of one file in the result of an Attempt. */
export async function readDeliveryChange(
  rpc: DaemonRpcClient,
  request: ReadDeliveryChangeRequest,
  signal?: AbortSignal,
): Promise<DeliveryChange> {
  const { result } = await rpc.unary(
    TasksService.method.readDeliveryChange,
    { ...request },
    signal && { signal },
  );
  switch (result.case) {
    case "patch":
      return { patch: result.value };
    case "noPatch":
      return { noPatch: known(NO_PATCH.get(result.value)) };
    case undefined:
      throw new BotConversationError("invalid_response");
  }
}
