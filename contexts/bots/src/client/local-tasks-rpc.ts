import {
  BotsService,
  ChangedFileKind as ProtoChangedFileKind,
  ChecklistFinding as ProtoChecklistFinding,
  DeliveryReviewState as ProtoReviewState,
  LeftOutReason as ProtoLeftOutReason,
  LocalTaskState as ProtoTaskState,
  NoPatchReason as ProtoNoPatchReason,
  TaskAttemptFailure as ProtoAttemptFailure,
  TaskAttemptOrigin as ProtoAttemptOrigin,
  TaskAttemptState as ProtoAttemptState,
  type DaemonRpcClient,
  type LocalTask as ProtoLocalTask,
  type CapturedChanges as ProtoCapturedChanges,
  type ChecklistCheck as ProtoChecklistCheck,
  type DeliveryEvidence as ProtoDeliveryEvidence,
  type KeptWorktree as ProtoKeptWorktree,
  type OpenTaskDecision as ProtoOpenTaskDecision,
  type TaskAttempt as ProtoTaskAttempt,
  type TaskDeliveryRevision as ProtoRevision,
} from "@sigo/daemon-protocol";

import type {
  AcceptDeliveryRequest,
  AnswerTaskFailureRequest,
  CancelLocalTaskRequest,
  CapturedChanges,
  ChangedFile,
  ChecklistCheck,
  ChecklistFinding,
  DeliveryChange,
  DeliveryChanges,
  DeliveryEvidence,
  DeliveryReviewState,
  DiscardKeptWorktreeRequest,
  EditLocalTaskRequest,
  KeptWorktree,
  LocalTask,
  LeftOutPath,
  LocalTaskState,
  OpenFollowUpTaskRequest,
  OpenTaskDecision,
  ReadDeliveryChangeRequest,
  RequestDeliveryChangesRequest,
  TaskAttempt,
  TaskAttemptFailure,
  TaskAttemptOrigin,
  TaskAttemptState,
  TaskDeliveryRevision,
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

const ORIGINS: ReadonlyMap<ProtoAttemptOrigin, TaskAttemptOrigin> = new Map([
  [ProtoAttemptOrigin.DISPATCHED, "dispatched"],
  [ProtoAttemptOrigin.LENT, "lent"],
  [ProtoAttemptOrigin.SENT_BACK, "sent_back"],
  [ProtoAttemptOrigin.CHANGES_REQUESTED, "changes_requested"],
  [ProtoAttemptOrigin.RESTARTED, "restarted"],
]);

const FAILURES: ReadonlyMap<ProtoAttemptFailure, TaskAttemptFailure> = new Map([
  [ProtoAttemptFailure.NO_DIRECTORY, "no_directory"],
  [ProtoAttemptFailure.NOT_STARTED, "not_started"],
  [ProtoAttemptFailure.GAVE_UP, "gave_up"],
  [ProtoAttemptFailure.TERMINAL_GONE, "terminal_gone"],
]);

const REVIEW_STATES: ReadonlyMap<ProtoReviewState, DeliveryReviewState> = new Map([
  [ProtoReviewState.OPEN, "open"],
  [ProtoReviewState.ACCEPTED, "accepted"],
  [ProtoReviewState.CHANGES_REQUESTED, "changes_requested"],
  [ProtoReviewState.SUPERSEDED, "superseded"],
  [ProtoReviewState.EXPIRED, "expired"],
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
    origin: known(ORIGINS.get(proto.origin)),
    ...(proto.failure !== undefined && { failure: known(FAILURES.get(proto.failure)) }),
    ...(proto.endingNote && { endingNote: proto.endingNote }),
    ...(proto.lentTerminal && {
      lentTerminal: {
        coreId: proto.lentTerminal.coreId,
        terminalId: proto.lentTerminal.terminalId,
      },
    }),
    ...(proto.botTerminal && {
      botTerminal: {
        coreId: proto.botTerminal.coreId,
        terminalId: proto.botTerminal.terminalId,
      },
    }),
    requirementsVersion: proto.requirementsVersion,
    ...(proto.evidence && { evidence: decodeEvidence(proto.evidence) }),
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

function decodeRevision(proto: ProtoRevision): TaskDeliveryRevision {
  const review = known(REVIEW_STATES.get(proto.review));
  // Without the newer one there is nothing to lead to.
  if (review === "superseded") known(proto.supersededBy);
  return {
    number: proto.number,
    attemptId: proto.attemptId,
    review,
    summary: proto.summary,
    presentedAt: proto.presentedAt,
    ...(proto.supersededBy !== undefined && { supersededBy: proto.supersededBy }),
    ...(proto.answer && { answeredAt: proto.answer.answeredAt }),
  };
}

function decodeKeptWorktree(proto: ProtoKeptWorktree): KeptWorktree {
  return {
    attemptId: proto.attemptId,
    directory: proto.directory,
    reason: proto.reason,
    ...(proto.changes && { changes: decodeCaptured(proto.changes) }),
    ...(proto.discardToken !== undefined && { discardToken: proto.discardToken }),
  };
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
    revisions: proto.revisions.map(decodeRevision),
    openDecisions: proto.openDecisions.map(decodeDecision),
    keptWorktrees: proto.keptWorktrees.map(decodeKeptWorktree),
    ...(proto.resultDirectory !== undefined && { resultDirectory: proto.resultDirectory }),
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

export async function openFollowUpTask(
  rpc: DaemonRpcClient,
  request: OpenFollowUpTaskRequest,
  signal?: AbortSignal,
): Promise<LocalTask> {
  const reply = await rpc.unary(
    BotsService.method.openFollowUpTask,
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
    BotsService.method.discardKeptWorktree,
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
