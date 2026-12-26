import {
  BotsService,
  DeliveryReviewState as ProtoReviewState,
  LocalTaskState as ProtoTaskState,
  TaskAttemptState as ProtoAttemptState,
  type DaemonRpcClient,
  type LocalTask as ProtoLocalTask,
  type OpenTaskDecision as ProtoOpenTaskDecision,
  type TaskAttempt as ProtoTaskAttempt,
} from "@sigo/daemon-protocol";

import type {
  AcceptDeliveryRequest,
  AnswerTaskFailureRequest,
  CancelLocalTaskRequest,
  DeliveryReviewState,
  EditLocalTaskRequest,
  LocalTask,
  LocalTaskState,
  OpenTaskDecision,
  RequestDeliveryChangesRequest,
  TaskAttempt,
  TaskAttemptState,
} from "../contract.ts";
import { BotConversationError } from "./bot-conversation-protocol.ts";

const TASK_STATES: ReadonlyMap<ProtoTaskState, LocalTaskState> = new Map([
  [ProtoTaskState.NEEDS_YOU, "needs_you"],
  [ProtoTaskState.WORKING, "working"],
  [ProtoTaskState.NOBODY_WORKING, "nobody_working"],
  [ProtoTaskState.DONE, "done"],
  [ProtoTaskState.CANCELED, "canceled"],
]);

const ATTEMPT_STATES: ReadonlyMap<ProtoAttemptState, TaskAttemptState> = new Map([
  [ProtoAttemptState.QUEUED, "queued"],
  [ProtoAttemptState.RUNNING, "running"],
  [ProtoAttemptState.DELIVERED, "delivered"],
  [ProtoAttemptState.GAVE_UP, "gave_up"],
  [ProtoAttemptState.LOST, "lost"],
  [ProtoAttemptState.CANCELED, "canceled"],
]);

const REVIEW_STATES: ReadonlyMap<ProtoReviewState, DeliveryReviewState> = new Map([
  [ProtoReviewState.OPEN, "open"],
  [ProtoReviewState.ACCEPTED, "accepted"],
  [ProtoReviewState.CHANGES_REQUESTED, "changes_requested"],
  [ProtoReviewState.SUPERSEDED, "superseded"],
  [ProtoReviewState.EXPIRED, "expired"],
]);

/** An unknown state fails the read: a guess could hide a decision or offer one that is closed. */
function known<T>(value: T | undefined): T {
  if (value === undefined) throw new BotConversationError("invalid_response");
  return value;
}

function decodeAttempt(proto: ProtoTaskAttempt): TaskAttempt {
  return {
    id: proto.id,
    state: known(ATTEMPT_STATES.get(proto.state)),
    ...(proto.endingNote && { endingNote: proto.endingNote }),
    ...(proto.lentTerminal && {
      lentTerminal: {
        coreId: proto.lentTerminal.coreId,
        terminalId: proto.lentTerminal.terminalId,
      },
    }),
    requirementsVersion: proto.requirementsVersion,
    createdAt: proto.createdAt,
    ...(proto.startedAt !== undefined && { startedAt: proto.startedAt }),
    ...(proto.endedAt !== undefined && { endedAt: proto.endedAt }),
  };
}

function decodeDecision({ decision }: ProtoOpenTaskDecision): OpenTaskDecision {
  switch (decision.case) {
    case "questionRequestId":
      return { kind: "question", requestId: decision.value };
    case "failedAttemptId":
      return { kind: "failure", attemptId: decision.value };
    case "guardrailRequestId":
      return { kind: "guardrail", requestId: decision.value };
    case "reviewRevision":
      return { kind: "review", revision: decision.value };
    case undefined:
      throw new BotConversationError("invalid_response");
  }
}

function decodeLocalTask(reply: ProtoLocalTask | undefined): LocalTask {
  const proto = known(reply);
  return {
    id: proto.id,
    botId: proto.botId,
    title: proto.title,
    description: proto.description,
    checklist: proto.checklist,
    requirementsVersion: proto.requirementsVersion,
    state: known(TASK_STATES.get(proto.state)),
    ...(proto.acceptedRevision !== undefined && { acceptedRevision: proto.acceptedRevision }),
    attempts: proto.attempts.map(decodeAttempt),
    revisions: proto.revisions.map((revision) => ({
      number: revision.number,
      attemptId: revision.attemptId,
      review: known(REVIEW_STATES.get(revision.review)),
      summary: revision.summary,
    })),
    openDecisions: proto.openDecisions.map(decodeDecision),
  };
}

/** The Local Tasks a Bot works, newest first. */
export async function listLocalTasks(
  rpc: DaemonRpcClient,
  botId: string,
  signal?: AbortSignal,
): Promise<LocalTask[]> {
  const reply = await rpc.unary(BotsService.method.listLocalTasks, { botId }, signal && { signal });
  return reply.tasks.map(decodeLocalTask);
}

/** Fails with `version_conflict` when the Task was edited after the version the person saw. */
export async function editLocalTask(
  rpc: DaemonRpcClient,
  request: EditLocalTaskRequest,
  signal?: AbortSignal,
): Promise<LocalTask> {
  const reply = await rpc.unary(
    BotsService.method.editLocalTask,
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
    BotsService.method.acceptDelivery,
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
    BotsService.method.requestDeliveryChanges,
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
    BotsService.method.cancelLocalTask,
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
    BotsService.method.answerTaskFailure,
    { ...request },
    signal && { signal },
  );
  return decodeLocalTask(reply.task);
}
