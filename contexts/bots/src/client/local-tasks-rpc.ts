import {
  AgentRequestKind as ProtoRequestKind,
  AgentRequestState as ProtoRequestState,
  BotsService,
  ChangedFileKind as ProtoChangedFileKind,
  ChecklistFinding as ProtoChecklistFinding,
  DeliveryReviewState as ProtoReviewState,
  LeftOutReason as ProtoLeftOutReason,
  LocalTaskState as ProtoTaskState,
  NoPatchReason as ProtoNoPatchReason,
  TaskAttemptState as ProtoAttemptState,
  type AttemptRequest as ProtoAttemptRequest,
  type DaemonRpcClient,
  type LocalTask as ProtoLocalTask,
  type CapturedChanges as ProtoCapturedChanges,
  type ChecklistCheck as ProtoChecklistCheck,
  type DeliveryEvidence as ProtoDeliveryEvidence,
  type OpenTaskDecision as ProtoOpenTaskDecision,
  type TaskAttempt as ProtoTaskAttempt,
} from "@sigo/daemon-protocol";

import type {
  AcceptDeliveryRequest,
  AgentRequest,
  AgentRequestKind,
  AgentRequestState,
  AnswerAgentRequestRequest,
  AnswerTaskFailureRequest,
  CancelLocalTaskRequest,
  CapturedChanges,
  ChangedFile,
  ChecklistCheck,
  ChecklistFinding,
  CorrectAgentAnswerRequest,
  DecideAgentGuardrailRequest,
  DeliveryChange,
  DeliveryChanges,
  DeliveryEvidence,
  DeliveryReviewState,
  EditLocalTaskRequest,
  LocalTask,
  LeftOutPath,
  LocalTaskState,
  OpenTaskDecision,
  ReadDeliveryChangeRequest,
  RequestDeliveryChangesRequest,
  TaskAttempt,
  TaskAttemptState,
} from "../contract.ts";
import { BotConversationError } from "./bot-conversation-protocol.ts";
import { decodeLentWork } from "./lending-codec.ts";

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
  [ProtoAttemptState.WAITING_FOR_LIMIT, "waiting_for_limit"],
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

const REQUEST_KINDS: ReadonlyMap<ProtoRequestKind, AgentRequestKind> = new Map([
  [ProtoRequestKind.QUESTION, "question"],
  [ProtoRequestKind.PERMISSION, "permission"],
  [ProtoRequestKind.LIST, "list"],
  [ProtoRequestKind.SCREEN, "screen"],
]);

const REQUEST_STATES: ReadonlyMap<ProtoRequestState, AgentRequestState> = new Map([
  [ProtoRequestState.WITH_BOT, "with_bot"],
  [ProtoRequestState.WAITS_FOR_OWNER, "waits_for_owner"],
  [ProtoRequestState.SENDING, "sending"],
  [ProtoRequestState.ANSWERED, "answered"],
  [ProtoRequestState.CORRECTED, "corrected"],
]);

const FILE_KINDS: ReadonlyMap<ProtoChangedFileKind, ChangedFile["kind"]> = new Map([
  [ProtoChangedFileKind.ADDED, "added"],
  [ProtoChangedFileKind.MODIFIED, "modified"],
  [ProtoChangedFileKind.DELETED, "deleted"],
  [ProtoChangedFileKind.RENAMED, "renamed"],
]);

const LEFT_OUT: ReadonlyMap<ProtoLeftOutReason, LeftOutPath["reason"]> = new Map([
  [ProtoLeftOutReason.TOO_LARGE, "too_large"],
  [ProtoLeftOutReason.NESTED_REPOSITORY, "nested_repository"],
]);

const FINDINGS: ReadonlyMap<ProtoChecklistFinding, ChecklistFinding> = new Map([
  [ProtoChecklistFinding.MET, "met"],
  [ProtoChecklistFinding.NOT_MET, "not_met"],
  [ProtoChecklistFinding.NOT_VERIFIED, "not_verified"],
]);

const NO_PATCH: ReadonlyMap<
  ProtoNoPatchReason,
  Extract<DeliveryChange, { noPatch: unknown }>["noPatch"]
> = new Map([
  [ProtoNoPatchReason.NOT_TEXT, "not_text"],
  [ProtoNoPatchReason.TOO_LONG, "too_long"],
  [ProtoNoPatchReason.GONE, "gone"],
]);

/** An unknown state fails the read: a guess could hide a decision or offer one that is closed. */
function known<T>(value: T | undefined): T {
  if (value === undefined) throw new BotConversationError("invalid_response");
  return value;
}

function decodeCaptured(proto: ProtoCapturedChanges): CapturedChanges {
  return {
    files: proto.files.map((file) => ({
      path: file.path,
      ...(file.previousPath !== undefined && { previousPath: file.previousPath }),
      kind: known(FILE_KINDS.get(file.kind)),
      ...(file.addedLines !== undefined &&
        file.removedLines !== undefined && {
          lines: { added: file.addedLines, removed: file.removedLines },
        }),
    })),
    totalFiles: proto.totalFiles,
    addedLines: proto.addedLines,
    removedLines: proto.removedLines,
    leftOut: proto.leftOut.map(({ path, reason }) => ({
      path,
      reason: known(LEFT_OUT.get(reason)),
    })),
  };
}

function decodeChanges({ changes }: ProtoDeliveryEvidence): DeliveryChanges {
  switch (changes.case) {
    case "captured":
      return { kind: "captured", ...decodeCaptured(changes.value) };
    case "noRepository":
      return { kind: "no_repository" };
    case "notCaptured":
      return { kind: "not_captured", why: changes.value };
    case undefined:
      throw new BotConversationError("invalid_response");
  }
}

function decodeCheck({ item, finding, note, basis }: ProtoChecklistCheck): ChecklistCheck {
  // A "met" that shows nothing is not one.
  if (finding === ProtoChecklistFinding.MET && basis.case === undefined)
    throw new BotConversationError("invalid_response");
  return {
    item,
    finding: known(FINDINGS.get(finding)),
    ...(note && { note }),
    ...(basis.case === "file" && { basis: { kind: "file", path: basis.value } }),
    ...(basis.case === "command" && {
      basis: {
        kind: "command",
        command: basis.value.command,
        ending: basis.value.ending,
        output: basis.value.output,
      },
    }),
  };
}

function decodeEvidence(proto: ProtoDeliveryEvidence): DeliveryEvidence {
  return { changes: decodeChanges(proto), checks: proto.checks.map(decodeCheck) };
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
    ...(proto.evidence && { evidence: decodeEvidence(proto.evidence) }),
    createdAt: proto.createdAt,
    ...(proto.startedAt !== undefined && { startedAt: proto.startedAt }),
    ...(proto.endedAt !== undefined && { endedAt: proto.endedAt }),
    ...(proto.limitResetsAt !== undefined && { limitResetsAt: proto.limitResetsAt }),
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

function decodeRequest(proto: ProtoAttemptRequest): AgentRequest {
  return {
    id: proto.id,
    attemptId: proto.attemptId,
    kind: known(REQUEST_KINDS.get(proto.kind)),
    state: known(REQUEST_STATES.get(proto.state)),
    about: proto.about,
    command: proto.command,
    files: proto.files.map(({ path, added, removed, lines }) => ({ path, added, removed, lines })),
    questions: proto.questions.map((question) => ({
      text: question.text,
      several: question.several,
      options: question.options.map(({ label, description }) => ({ label, description })),
      ownWords: question.ownWords,
    })),
    ...(proto.guardrail !== undefined && { guardrail: proto.guardrail }),
    canApprove: proto.canApprove,
    answeredByBot: proto.answeredByBot,
    answer: proto.answer,
    correction: proto.correction,
    correctionWaiting: proto.correctionWaiting,
  };
}

export function decodeLocalTask(reply: ProtoLocalTask | undefined): LocalTask {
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
    agentRequests: proto.agentRequests.map(decodeRequest),
    ...(proto.lent && { lent: decodeLentWork(proto.lent) }),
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

export async function answerAgentRequest(
  rpc: DaemonRpcClient,
  { answers, ...request }: AnswerAgentRequestRequest,
  signal?: AbortSignal,
): Promise<LocalTask> {
  const reply = await rpc.unary(
    BotsService.method.answerAgentRequest,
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
    BotsService.method.decideAgentGuardrail,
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
    BotsService.method.correctAgentAnswer,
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
    BotsService.method.readDeliveryChange,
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
