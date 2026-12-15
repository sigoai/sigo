import {
  AgentRequestSchema,
  AgentTerminalRefSchema,
  createDaemonRpcClient,
  createProto,
  DELIVERY_UNAVAILABLE_DOMAIN_CODE,
  DEVICE_ONLY_DOMAIN_CODE,
  InboxOpenStatus,
  INVALID_REQUEST_DOMAIN_CODE,
  isDaemonRpcError,
  NOT_FOUND_DOMAIN_CODE,
  NotificationsService,
  PushDeliveryState,
  PushPlatform,
  StatusCode,
  type ProtoOpenInboxFromPushRequest,
  type ProtoOpenInboxFromPushResponse,
  type ProtoPushDeliveryStatus,
} from "@sigo/daemon-protocol";
import type { Session } from "@sigo/secure-channel";
import {
  HANDOFF_PATHS,
  handoffFocusSchema,
  handoffPresenceSchema,
  type HandoffFocus,
  type HandoffPresence,
  type InboxResolution,
} from "@sigo/terminals/contract";

import {
  INBOX_PATHS,
  inboxOpenResponseSchema,
  inboxTargetSchema,
  pushRegistrationForGatewaySchema,
  type InboxTarget,
  type PushRegistrationForGatewayInput,
} from "../contract.ts";

export interface ProtoDeliveryStatusResult {
  readonly state:
    | "pending"
    | "submitted"
    | "provider_accepted"
    | "failed"
    | "unknown"
    | "suppressed";
  readonly readAt: number | null;
  readonly handledAt: number | null;
}

export type ProtoInboxOpenResponse = InboxResolution & {
  delivery?: ProtoDeliveryStatusResult | undefined;
};

export interface ProtoNotificationsHttpReply {
  readonly status: number;
  readonly body: unknown;
}

export const PROTO_NOTIFICATIONS_PATHS: ReadonlySet<string> = new Set([
  INBOX_PATHS.pushRegister,
  INBOX_PATHS.open,
  HANDOFF_PATHS.focus,
  HANDOFF_PATHS.presence,
]);

export function isProtoNotificationsPath(path: string): boolean {
  return PROTO_NOTIFICATIONS_PATHS.has(path);
}

function decodeDeliveryState(
  state: PushDeliveryState,
): "pending" | "submitted" | "provider_accepted" | "failed" | "unknown" | "suppressed" {
  switch (state) {
    case PushDeliveryState.PENDING:
      return "pending";
    case PushDeliveryState.SUBMITTED:
      return "submitted";
    case PushDeliveryState.PROVIDER_ACCEPTED:
      return "provider_accepted";
    case PushDeliveryState.FAILED:
      return "failed";
    case PushDeliveryState.SUPPRESSED:
      return "suppressed";
    default:
      return "unknown";
  }
}

function decodeDeliveryStatus(delivery: ProtoPushDeliveryStatus): ProtoDeliveryStatusResult {
  return {
    state: decodeDeliveryState(delivery.state),
    readAt: delivery.hasReadAt ? delivery.readAt : null,
    handledAt: delivery.hasHandledAt ? delivery.handledAt : null,
  };
}

function decodeOpenResponse(response: ProtoOpenInboxFromPushResponse): ProtoInboxOpenResponse {
  const delivery = response.delivery ? decodeDeliveryStatus(response.delivery) : undefined;
  switch (response.status) {
    case InboxOpenStatus.CURRENT: {
      const ref = response.reference;
      if (!ref) {
        return inboxOpenResponseSchema.parse({
          status: "unverifiable",
          ...(delivery && { delivery }),
        });
      }
      return inboxOpenResponseSchema.parse({
        status: "current",
        reference: {
          environmentId: ref.environmentId,
          coreId: ref.coreId,
          address: ref.address,
        },
        ...(delivery && { delivery }),
      });
    }
    case InboxOpenStatus.HANDLED:
      return inboxOpenResponseSchema.parse({ status: "handled", ...(delivery && { delivery }) });
    case InboxOpenStatus.SUPERSEDED:
      return inboxOpenResponseSchema.parse({ status: "superseded", ...(delivery && { delivery }) });
    case InboxOpenStatus.TERMINAL_UNAVAILABLE:
      return inboxOpenResponseSchema.parse({
        status: "terminal_unavailable",
        ...(delivery && { delivery }),
      });
    case InboxOpenStatus.UNVERIFIABLE:
      return inboxOpenResponseSchema.parse({
        status: "unverifiable",
        ...(delivery && { delivery }),
      });
    default:
      return inboxOpenResponseSchema.parse({
        status: "core_unavailable",
        ...(delivery && { delivery }),
      });
  }
}

function mapNotificationsError(error: unknown): ProtoNotificationsHttpReply | undefined {
  if (!isDaemonRpcError(error)) return undefined;
  if (
    error.domainCode === DELIVERY_UNAVAILABLE_DOMAIN_CODE ||
    (error.status === StatusCode.NOT_FOUND && error.domainCode === DELIVERY_UNAVAILABLE_DOMAIN_CODE)
  ) {
    return { status: 404, body: { error: "delivery_unavailable" } };
  }
  if (error.domainCode === NOT_FOUND_DOMAIN_CODE || error.status === StatusCode.NOT_FOUND) {
    return { status: 404, body: { error: "not_found" } };
  }
  if (error.domainCode === DEVICE_ONLY_DOMAIN_CODE) {
    return { status: 403, body: { error: "device_only" } };
  }
  if (error.domainCode === "invalid_proof") {
    return { status: 403, body: { error: "invalid_proof" } };
  }
  if (error.domainCode === "session_required" || error.status === StatusCode.UNAUTHENTICATED) {
    return { status: 401, body: { error: "session_required" } };
  }
  if (
    error.domainCode === INVALID_REQUEST_DOMAIN_CODE ||
    error.status === StatusCode.INVALID_ARGUMENT
  ) {
    return { status: 400, body: { error: "invalid_request" } };
  }
  if (error.status === StatusCode.PERMISSION_DENIED) {
    return { status: 403, body: { error: error.domainCode || "permission_denied" } };
  }
  return undefined;
}

/** Calls `NotificationsService/RegisterPush` over an established mux `Session`. */
export async function registerProtoPush(
  session: Session,
  input: PushRegistrationForGatewayInput,
  signal?: AbortSignal,
): Promise<{ readonly registered: true }> {
  const parsed = pushRegistrationForGatewaySchema.parse(input);
  const client = createDaemonRpcClient(session, { acceptServerStreams: false });
  try {
    await client.unary(
      NotificationsService.method.registerPush,
      {
        registration: parsed.registration,
        encryptionKey: parsed.encryptionKey,
        token: parsed.token,
        platform: parsed.platform === "ios" ? PushPlatform.IOS : PushPlatform.ANDROID,
        hasDoneOnlyWhenAway: true,
        doneOnlyWhenAway: parsed.doneOnlyWhenAway,
        ...(parsed.liveActivity && {
          liveActivity: {
            installation: parsed.liveActivity.installation,
            displayKey: parsed.liveActivity.displayKey,
          },
        }),
        ...(parsed.gatewayCredential && {
          gatewayCredential: {
            gateway: parsed.gatewayCredential.gateway,
            credential: parsed.gatewayCredential.credential,
          },
        }),
      },
      signal ? { signal, priority: "control" } : { priority: "control" },
    );
    return { registered: true };
  } finally {
    client.dispose();
  }
}

/** Calls `NotificationsService/OpenInboxFromPush` over an established mux `Session`. */
export async function openProtoInboxFromPush(
  session: Session,
  target: InboxTarget,
  signal?: AbortSignal,
): Promise<ProtoInboxOpenResponse> {
  const client = createDaemonRpcClient(session, { acceptServerStreams: false });
  try {
    let requestTarget: ProtoOpenInboxFromPushRequest["target"];
    if ("deliveryId" in target) {
      requestTarget = { case: "deliveryId", value: target.deliveryId };
    } else if ("request" in target) {
      requestTarget = {
        case: "request",
        value: createProto(AgentRequestSchema, {
          reference: {
            environmentId: target.request.reference.environmentId,
            coreId: target.request.reference.coreId,
            address: target.request.reference.address,
          },
          createdAt: target.request.createdAt,
          turn: target.request.turn,
          blockedAt: target.request.blockedAt,
        }),
      };
    } else {
      requestTarget = {
        case: "terminal",
        value: createProto(AgentTerminalRefSchema, {
          environmentId: target.terminal.environmentId,
          coreId: target.terminal.coreId,
          address: target.terminal.address,
        }),
      };
    }
    const response = await client.unary(
      NotificationsService.method.openInboxFromPush,
      { target: requestTarget },
      signal ? { signal, priority: "control" } : { priority: "control" },
    );
    return decodeOpenResponse(response);
  } finally {
    client.dispose();
  }
}

/** Calls `NotificationsService/ReportHandoffFocus` over an established mux `Session`. */
export async function reportProtoHandoffFocus(
  session: Session,
  focus: HandoffFocus,
  signal?: AbortSignal,
): Promise<{ readonly reported: true }> {
  const client = createDaemonRpcClient(session, { acceptServerStreams: false });
  try {
    await client.unary(
      NotificationsService.method.reportHandoffFocus,
      {
        ...(focus.terminal && {
          terminal: {
            coreId: focus.terminal.coreId,
            address: focus.terminal.address,
          },
        }),
        since: focus.since,
      },
      signal ? { signal, priority: "control" } : { priority: "control" },
    );
    return { reported: true };
  } finally {
    client.dispose();
  }
}

/** Calls `NotificationsService/ReportHandoffPresence` over an established mux `Session`. */
export async function reportProtoHandoffPresence(
  session: Session,
  presence: HandoffPresence,
  signal?: AbortSignal,
): Promise<{ readonly reported: true }> {
  const client = createDaemonRpcClient(session, { acceptServerStreams: false });
  try {
    await client.unary(
      NotificationsService.method.reportHandoffPresence,
      { away: presence.away, at: presence.at },
      signal ? { signal, priority: "control" } : { priority: "control" },
    );
    return { reported: true };
  } finally {
    client.dispose();
  }
}

/**
 * Dispatches `/api/push/register`, `/api/inbox/open`, `/api/handoff/focus`, and
 * `/api/handoff/presence` onto `NotificationsService` over a live mux `Session`.
 */
export async function callProtoNotificationsChannelRoute(
  session: Session,
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<ProtoNotificationsHttpReply | undefined> {
  if (!isProtoNotificationsPath(path)) return undefined;
  try {
    if (path === INBOX_PATHS.pushRegister) {
      const parsed = pushRegistrationForGatewaySchema.safeParse(body);
      if (!parsed.success) {
        return { status: 400, body: { error: "invalid_request" } };
      }
      const reply = await registerProtoPush(session, parsed.data, signal);
      return { status: 200, body: reply };
    }
    if (path === INBOX_PATHS.open) {
      const parsed = inboxTargetSchema.safeParse(body);
      if (!parsed.success) {
        return { status: 400, body: { error: "invalid_request" } };
      }
      const reply = await openProtoInboxFromPush(session, parsed.data, signal);
      return { status: 200, body: reply };
    }
    if (path === HANDOFF_PATHS.focus) {
      const parsed = handoffFocusSchema.safeParse(body);
      if (!parsed.success) {
        // Probe the daemon with an empty target so Trusted devices receive 404 `not_found`
        // while Local owners receive 400 `invalid_request` (matching `handoff-report` contract).
        await reportProtoHandoffFocus(
          session,
          { terminal: { coreId: "", address: "" }, since: 0 },
          signal,
        );
        return { status: 400, body: { error: "invalid_request" } };
      }
      const reply = await reportProtoHandoffFocus(session, parsed.data, signal);
      return { status: 200, body: reply };
    }
    if (path === HANDOFF_PATHS.presence) {
      const parsed = handoffPresenceSchema.safeParse(body);
      if (!parsed.success) {
        await reportProtoHandoffFocus(
          session,
          { terminal: { coreId: "", address: "" }, since: 0 },
          signal,
        );
        return { status: 400, body: { error: "invalid_request" } };
      }
      const reply = await reportProtoHandoffPresence(session, parsed.data, signal);
      return { status: 200, body: reply };
    }
    return undefined;
  } catch (error) {
    const mapped = mapNotificationsError(error);
    if (mapped) return mapped;
    throw error;
  }
}
