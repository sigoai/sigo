// Reads a Local Task from the protocol. What this version cannot name is refused, never guessed.
import {
  AgentRequestKind as ProtoRequestKind,
  AgentRequestState as ProtoRequestState,
  ChangedFileKind as ProtoChangedFileKind,
  ChecklistFinding as ProtoChecklistFinding,
  DeliveryReviewState as ProtoReviewState,
  LeftOutReason as ProtoLeftOutReason,
  LocalTaskState as ProtoTaskState,
  MessageWaitReason as ProtoMessageWaitReason,
  TaskAttemptFailure as ProtoAttemptFailure,
  TaskAttemptOrigin as ProtoAttemptOrigin,
  TaskAttemptState as ProtoAttemptState,
  type AttemptRequest as ProtoAttemptRequest,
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
  AgentRequest,
  AgentRequestKind,
  AgentRequestState,
  CapturedChanges,
  ChangedFile,
  ChecklistCheck,
  ChecklistFinding,
  DeliveryChanges,
  DeliveryEvidence,
  DeliveryReviewState,
  KeptWorktree,
  LocalTask,
  LeftOutPath,
  LocalTaskState,
  MessageWaitReason,
  OpenTaskDecision,
  TaskAttempt,
  TaskAttemptFailure,
  TaskAttemptOrigin,
  TaskAttemptState,
  TaskDeliveryRevision,
} from "../contract.ts";
import { BotConversationError } from "./bot-conversation-protocol.ts";
import { decodeBotAttachment } from "./bots-codec.ts";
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

const MESSAGE_WAITS: ReadonlyMap<ProtoMessageWaitReason, MessageWaitReason> = new Map([
  [ProtoMessageWaitReason.UNSENT_TEXT, "unsent_text"],
  [ProtoMessageWaitReason.FIELD_NOT_READABLE, "field_not_readable"],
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

/** An unknown state fails the read: a guess could hide a decision or offer one that is closed. */
export function known<T>(value: T | undefined): T {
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
  return {
    changes: decodeChanges(proto),
    checks: proto.checks.map(decodeCheck),
    ...(proto.preview && {
      preview: { title: proto.preview.title, asleep: proto.preview.asleep },
    }),
  };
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
        inUse: proto.botTerminal.inUse,
      },
    }),
    ...(proto.conversation && {
      conversation: { agent: proto.conversation.agent, id: proto.conversation.id },
    }),
    requirementsVersion: proto.requirementsVersion,
    ...(proto.evidence && { evidence: decodeEvidence(proto.evidence) }),
    createdAt: proto.createdAt,
    ...(proto.startedAt !== undefined && { startedAt: proto.startedAt }),
    ...(proto.endedAt !== undefined && { endedAt: proto.endedAt }),
    ...(proto.limitResetsAt !== undefined && { limitResetsAt: proto.limitResetsAt }),
    ...(proto.messageWaits !== undefined && {
      messageWaits: known(MESSAGE_WAITS.get(proto.messageWaits)),
    }),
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
    ...(proto.conclusion && { conclusion: proto.conclusion }),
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
    ...(proto.reason && { reason: proto.reason }),
    correction: proto.correction,
    correctionWaiting: proto.correctionWaiting,
    askedAt: proto.askedAt,
    ...(proto.answeredAt !== undefined && { answeredAt: proto.answeredAt }),
    cut: proto.cut,
    ...(proto.agentNotSignedIn && { agentNotSignedIn: true }),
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
    ...(proto.attachments.length > 0 && {
      attachments: proto.attachments.map(({ conversationId, attachment }) => ({
        conversationId,
        attachment: decodeBotAttachment(known(attachment)),
      })),
    }),
    attempts: proto.attempts.map(decodeAttempt),
    revisions: proto.revisions.map(decodeRevision),
    openDecisions: proto.openDecisions.map(decodeDecision),
    keptWorktrees: proto.keptWorktrees.map(decodeKeptWorktree),
    ...(proto.resultDirectory !== undefined && { resultDirectory: proto.resultDirectory }),
    ...(proto.branch.case === "resultBranch" && { resultBranch: proto.branch.value }),
    ...(proto.branch.case === "resultBranchProblem" && {
      resultBranchProblem: proto.branch.value,
    }),
    ...(proto.coreUnreachable && { coreUnreachable: true }),
    agentRequests: proto.agentRequests.map(decodeRequest),
    ...(proto.lent && { lent: decodeLentWork(proto.lent) }),
    ...(proto.conversationId !== undefined && { conversationId: proto.conversationId }),
    ...(proto.askedIn !== undefined && { askedIn: proto.askedIn }),
    ...(proto.outsideOrigin && { outsideOrigin: proto.outsideOrigin }),
  };
}

/** The Local Tasks a Bot works, newest first. */
