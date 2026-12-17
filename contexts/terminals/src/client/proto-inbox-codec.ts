import {
  AgentState as ProtoAgentState,
  CONTROL_DENIED_DOMAIN_CODE,
  InboxGroup as ProtoInboxGroup,
  InboxMarkAction as ProtoInboxMarkAction,
  INVALID_REQUEST_DOMAIN_CODE,
  isDaemonRpcError,
  OperationApprovalDecision as ProtoOperationApprovalDecision,
  OperationApprovalState as ProtoOperationApprovalState,
  OUTCOME_UNKNOWN_DOMAIN_CODE,
  StatusCode,
  type ProtoAgentRequest,
  type ProtoAgentTerminalRef,
  type ProtoInboxCursor,
  type ProtoInboxEntry,
  type ProtoInboxPermissionPrompt,
  type ProtoInboxSnapshot,
  type ProtoOperationApproval,
  type ProtoStreamInboxResponse,
} from "@sigo/daemon-protocol";

import {
  inboxEntrySchema,
  inboxEventSchema,
  terminalInboxSchema,
  type AgentState,
  type ExtendedInboxMarkAction,
  type InboxCursor,
  type InboxEntry,
  type InboxEntryIdentity,
  type InboxEvent,
  type InboxGroup,
  type InboxPermissionPrompt,
  type InboxRequest,
  type TerminalInbox,
} from "../inbox.ts";
import {
  operationApprovalSchema,
  type OperationApproval,
  type OperationApprovalDecision,
  type OperationApprovalState,
} from "../operation-approval.ts";
import type { TerminalReference } from "../reference.ts";

export const INBOX_CORE_UNAVAILABLE_DOMAIN_CODE = "core_unavailable";
export const INBOX_SESSION_ENDED_DOMAIN_CODE = "session_ended";
export const INBOX_REQUEST_UNAVAILABLE_DOMAIN_CODE = "request_unavailable";

export type { ExtendedInboxMarkAction };

export class ProtoInboxCoreUnavailableError extends Error {
  constructor(message = "Local core is unavailable.") {
    super(message);
    this.name = "ProtoInboxCoreUnavailableError";
  }
}

export class ProtoInboxControlDeniedError extends Error {
  constructor(message = "This device can view this terminal but not type into it.") {
    super(message);
    this.name = "ProtoInboxControlDeniedError";
  }
}

export class ProtoInboxUnauthorizedError extends Error {
  constructor(message = "Local owner or trusted device session required.") {
    super(message);
    this.name = "ProtoInboxUnauthorizedError";
  }
}

export class ProtoInboxInvalidRequestError extends Error {
  constructor(message = "Invalid Inbox request.") {
    super(message);
    this.name = "ProtoInboxInvalidRequestError";
  }
}

export class ProtoInboxOutcomeUnknownError extends Error {
  constructor(message = "Quick reply outcome is unknown.") {
    super(message);
    this.name = "ProtoInboxOutcomeUnknownError";
  }
}

export class ProtoInboxSessionEndedError extends Error {
  constructor(message = "Session ended after quick reply was sent.") {
    super(message);
    this.name = "ProtoInboxSessionEndedError";
  }
}

export class ProtoInboxRequestUnavailableError extends Error {
  constructor(message = "Operation approval Request is no longer available.") {
    super(message);
    this.name = "ProtoInboxRequestUnavailableError";
  }
}

export function mapAgentStateFromProto(state: ProtoAgentState): AgentState | null {
  switch (state) {
    case ProtoAgentState.IDLE:
      return "idle";
    case ProtoAgentState.WORKING:
      return "working";
    case ProtoAgentState.DONE:
      return "done";
    case ProtoAgentState.BLOCKED:
      return "blocked";
    case ProtoAgentState.ERROR:
      return "error";
    default:
      return null;
  }
}

function mapAgentStateToProto(state: AgentState | null): ProtoAgentState {
  switch (state) {
    case "idle":
      return ProtoAgentState.IDLE;
    case "working":
      return ProtoAgentState.WORKING;
    case "done":
      return ProtoAgentState.DONE;
    case "blocked":
      return ProtoAgentState.BLOCKED;
    case "error":
      return ProtoAgentState.ERROR;
    default:
      return ProtoAgentState.UNSPECIFIED;
  }
}

export function mapInboxGroupFromProto(group: ProtoInboxGroup): InboxGroup {
  switch (group) {
    case ProtoInboxGroup.ATTENTION:
      return "attention";
    case ProtoInboxGroup.DONE:
      return "done";
    case ProtoInboxGroup.ACTIVE:
      return "active";
    default:
      return "idle";
  }
}

export function mapRefFromProto(ref: ProtoAgentTerminalRef | undefined): TerminalReference {
  if (!ref || !ref.environmentId || !ref.coreId || !ref.address) {
    throw new Error("Inbox proto message is missing a valid terminal reference.");
  }
  return {
    environmentId: ref.environmentId,
    coreId: ref.coreId,
    address: ref.address,
  };
}

function mapRequestFromProto(request: ProtoAgentRequest | undefined): InboxRequest | null {
  if (!request) return null;
  return {
    reference: mapRefFromProto(request.reference),
    createdAt: request.createdAt,
    turn: request.turn,
    blockedAt: request.blockedAt,
  };
}

function mapCursorFromProto(cursor: ProtoInboxCursor | undefined): InboxCursor | undefined {
  if (!cursor || !cursor.id || cursor.seq <= 0) return undefined;
  return { id: cursor.id, seq: cursor.seq };
}

export function mapPermissionPromptFromProto(
  prompt: ProtoInboxPermissionPrompt | undefined,
): InboxPermissionPrompt | undefined {
  if (!prompt) return undefined;
  return {
    question: prompt.question,
    ...(prompt.command !== undefined && { command: prompt.command }),
    options: prompt.options.map((opt) => ({ key: opt.key, text: opt.text })),
    ...(prompt.escape !== undefined && { escape: prompt.escape }),
  };
}

/** Decode a Protobuf `InboxEntry` into a schema-validated contract `InboxEntry`. */
export function decodeProtoInboxEntry(entry: ProtoInboxEntry): InboxEntry {
  const mark = entry.mark;
  const permission = mapPermissionPromptFromProto(entry.permission);
  return inboxEntrySchema.parse({
    reference: mapRefFromProto(entry.reference),
    createdAt: entry.hasCreatedAt ? entry.createdAt : null,
    group: mapInboxGroupFromProto(entry.group),
    state: mapAgentStateFromProto(entry.state),
    title: entry.title,
    agent: entry.agent.length > 0 ? entry.agent : null,
    kind: entry.kind.length > 0 ? entry.kind : null,
    message: entry.hasMessage ? entry.message : null,
    progress: entry.hasProgress ? entry.progress : null,
    since: entry.hasSince ? entry.since : null,
    turn: entry.turn,
    parent: entry.parent ? mapRefFromProto(entry.parent) : null,
    ...(entry.detached ? { detached: true as const } : {}),
    cwd: entry.cwd.length > 0 ? entry.cwd : null,
    request: mapRequestFromProto(entry.request),
    mark: {
      read: mark?.read ?? false,
      snoozedUntil: mark?.hasSnoozedUntil ? mark.snoozedUntil : null,
      remindedAt: mark?.hasRemindedAt ? mark.remindedAt : null,
      muted: mark?.muted ?? false,
      ...(mark?.pinned ? { pinned: true as const } : {}),
    },
    ...(permission && { permission }),
  });
}

function mapOperationApprovalStateFromProto(
  state: ProtoOperationApprovalState,
): OperationApprovalState {
  switch (state) {
    case ProtoOperationApprovalState.PENDING:
      return "pending";
    case ProtoOperationApprovalState.EXECUTING:
      return "executing";
    case ProtoOperationApprovalState.APPROVED:
      return "approved";
    case ProtoOperationApprovalState.DECLINED:
      return "declined";
    case ProtoOperationApprovalState.EXPIRED:
      return "expired";
    case ProtoOperationApprovalState.OUTCOME_UNKNOWN:
      return "outcome_unknown";
    default:
      return "unavailable";
  }
}

/** Decode a Protobuf `OperationApproval` into a schema-validated contract `OperationApproval`. */
export function decodeProtoOperationApproval(approval: ProtoOperationApproval): OperationApproval {
  return operationApprovalSchema.parse({
    id: approval.id,
    origin: approval.origin,
    agent: approval.agent,
    terminal: mapRefFromProto(approval.terminal),
    action: approval.action,
    target: approval.target,
    createdAt: approval.createdAt,
    expiresAt: approval.expiresAt,
    state: mapOperationApprovalStateFromProto(approval.state),
    ...(approval.decidedBy.length > 0 && { decidedBy: approval.decidedBy }),
    ...(approval.explainer && {
      explainer: {
        id: approval.explainer.id,
        version: approval.explainer.version,
        thumbnail: approval.explainer.thumbnail,
        workspaceName: approval.explainer.workspaceName,
        memberCount: approval.explainer.memberCount,
      },
    }),
  });
}

export function encodeProtoOperationApprovalDecision(
  decision: OperationApprovalDecision,
): ProtoOperationApprovalDecision {
  return decision === "approve"
    ? ProtoOperationApprovalDecision.APPROVE
    : ProtoOperationApprovalDecision.DECLINE;
}

/** Decode a Protobuf `InboxSnapshot` into a schema-validated contract `TerminalInbox`. */
export function decodeProtoInboxSnapshot(snapshot: ProtoInboxSnapshot): TerminalInbox {
  return terminalInboxSchema.parse({
    entries: snapshot.entries.map(decodeProtoInboxEntry),
    fallback: snapshot.hasFallback
      ? snapshot.fallback.map((item) => ({
          reference: mapRefFromProto(item.reference),
          title: item.title,
        }))
      : null,
    ...(snapshot.handoff && {
      handoff: {
        reference: mapRefFromProto(snapshot.handoff.reference),
        title: snapshot.handoff.title,
        leftAt: snapshot.handoff.leftAt,
        expiresAt: snapshot.handoff.expiresAt,
      },
    }),
    ...(snapshot.approvals.length > 0 && {
      approvals: snapshot.approvals.map(decodeProtoOperationApproval),
    }),
  });
}

/** Decode a Protobuf `StreamInboxResponse` into a schema-validated contract `InboxEvent`. */
export function decodeProtoInboxEvent(response: ProtoStreamInboxResponse): InboxEvent | undefined {
  const cursor = mapCursorFromProto(response.cursor);
  const { event } = response;
  if (event.case === "snapshot") {
    return inboxEventSchema.parse({
      kind: "snapshot",
      inbox: decodeProtoInboxSnapshot(event.value),
      ...(cursor && { cursor }),
    });
  }
  if (event.case === "entry") {
    return inboxEventSchema.parse({
      kind: "entry",
      entry: decodeProtoInboxEntry(event.value),
      ...(cursor && { cursor }),
    });
  }
  if (event.case === "removed") {
    return inboxEventSchema.parse({
      kind: "removed",
      reference: mapRefFromProto(event.value.reference),
      ...(cursor && { cursor }),
    });
  }
  if (event.case === "resumed" && cursor) {
    return inboxEventSchema.parse({ kind: "resumed", cursor });
  }
  return undefined;
}

export function encodeProtoInboxMarkAction(action: ExtendedInboxMarkAction): ProtoInboxMarkAction {
  switch (action) {
    case "read":
      return ProtoInboxMarkAction.READ;
    case "snooze":
      return ProtoInboxMarkAction.SNOOZE;
    case "mute":
      return ProtoInboxMarkAction.MUTE;
    case "unmute":
      return ProtoInboxMarkAction.UNMUTE;
    case "unread":
      return ProtoInboxMarkAction.UNREAD;
    case "pin":
      return ProtoInboxMarkAction.PIN;
    case "unpin":
      return ProtoInboxMarkAction.UNPIN;
  }
}

export interface ProtoInboxEntryIdentityInit {
  reference: {
    environmentId: string;
    coreId: string;
    address: string;
  };
  hasCreatedAt: boolean;
  createdAt: number;
  turn: number;
  state: ProtoAgentState;
  hasSince: boolean;
  since: number;
}

export function encodeProtoInboxEntryIdentity(
  entry: InboxEntryIdentity,
): ProtoInboxEntryIdentityInit {
  return {
    reference: {
      environmentId: entry.reference.environmentId,
      coreId: entry.reference.coreId,
      address: entry.reference.address,
    },
    hasCreatedAt: entry.createdAt !== null,
    createdAt: entry.createdAt ?? 0,
    turn: entry.turn,
    state: mapAgentStateToProto(entry.state),
    hasSince: entry.since !== null,
    since: entry.since ?? 0,
  };
}

export function mapInboxRpcError(error: unknown): never {
  if (isDaemonRpcError(error)) {
    if (
      error.domainCode === OUTCOME_UNKNOWN_DOMAIN_CODE ||
      error.status === StatusCode.DEADLINE_EXCEEDED
    ) {
      throw new ProtoInboxOutcomeUnknownError(error.message || "Quick reply outcome is unknown.");
    }
    if (error.domainCode === INBOX_SESSION_ENDED_DOMAIN_CODE) {
      throw new ProtoInboxSessionEndedError(error.message || "Session ended.");
    }
    if (
      error.domainCode === INBOX_CORE_UNAVAILABLE_DOMAIN_CODE ||
      (error.status === StatusCode.UNAVAILABLE && error.domainCode === "")
    ) {
      throw new ProtoInboxCoreUnavailableError(error.message || "Local core is unavailable.");
    }
    if (error.domainCode === CONTROL_DENIED_DOMAIN_CODE) {
      throw new ProtoInboxControlDeniedError(
        error.message || "This device can view this terminal but not type into it.",
      );
    }
    if (
      error.status === StatusCode.PERMISSION_DENIED ||
      error.status === StatusCode.UNAUTHENTICATED
    ) {
      throw new ProtoInboxUnauthorizedError(error.message || "Unauthorized Inbox access.");
    }
    if (
      error.domainCode === INBOX_REQUEST_UNAVAILABLE_DOMAIN_CODE ||
      error.status === StatusCode.NOT_FOUND
    ) {
      throw new ProtoInboxRequestUnavailableError(
        error.message || "Operation approval Request is no longer available.",
      );
    }
    if (
      error.domainCode === INVALID_REQUEST_DOMAIN_CODE ||
      error.status === StatusCode.INVALID_ARGUMENT
    ) {
      throw new ProtoInboxInvalidRequestError(error.message || "Invalid Inbox request.");
    }
  }
  throw error;
}
