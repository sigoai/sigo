import {
  AgentRequestSchema,
  AgentTerminalRefSchema,
  createProto,
  InboxOpenStatus,
  NotificationsService,
  PushDeliveryState,
  PushPlatform,
  type DaemonRpcClient,
  type OpenInboxFromPushRequest,
  type OpenInboxFromPushResponse,
  type PushDeliveryStatus,
} from "@sigo/daemon-protocol";
import type { HandoffFocus, HandoffPresence, InboxResolution } from "@sigo/terminals/contract";

import type { InboxTarget, PushRegistrationForGatewayInput } from "../contract.ts";

// Client for `NotificationsService`. Failures keep their `DaemonRpcError` status and domain code.

export interface InboxDeliveryStatus {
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

/** Where a notification's item stands now, with the delivery record when the push named one. */
export type InboxOpenResult = InboxResolution & {
  readonly delivery?: InboxDeliveryStatus | undefined;
};

const DELIVERY_STATES: ReadonlyMap<PushDeliveryState, InboxDeliveryStatus["state"]> = new Map([
  [PushDeliveryState.PENDING, "pending"],
  [PushDeliveryState.SUBMITTED, "submitted"],
  [PushDeliveryState.PROVIDER_ACCEPTED, "provider_accepted"],
  [PushDeliveryState.FAILED, "failed"],
  [PushDeliveryState.SUPPRESSED, "suppressed"],
]);

function decodeDelivery(delivery: PushDeliveryStatus): InboxDeliveryStatus {
  return {
    state: DELIVERY_STATES.get(delivery.state) ?? "unknown",
    readAt: delivery.hasReadAt ? delivery.readAt : null,
    handledAt: delivery.hasHandledAt ? delivery.handledAt : null,
  };
}

function decodeResolution({ status, reference }: OpenInboxFromPushResponse): InboxResolution {
  switch (status) {
    case InboxOpenStatus.CURRENT: {
      if (!reference) return { status: "unverifiable" };
      const { environmentId, coreId, address } = reference;
      return { status: "current", reference: { environmentId, coreId, address } };
    }
    case InboxOpenStatus.HANDLED:
      return { status: "handled" };
    case InboxOpenStatus.SUPERSEDED:
      return { status: "superseded" };
    case InboxOpenStatus.TERMINAL_UNAVAILABLE:
      return { status: "terminal_unavailable" };
    case InboxOpenStatus.UNVERIFIABLE:
      return { status: "unverifiable" };
    default:
      return { status: "core_unavailable" };
  }
}

function encodeTarget(target: InboxTarget): OpenInboxFromPushRequest["target"] {
  if ("deliveryId" in target) return { case: "deliveryId", value: target.deliveryId };
  if ("request" in target)
    return { case: "request", value: createProto(AgentRequestSchema, target.request) };
  return { case: "terminal", value: createProto(AgentTerminalRefSchema, target.terminal) };
}

function callOptions(signal: AbortSignal | undefined) {
  return { priority: "control" as const, ...(signal && { signal }) };
}

/** Register this Trusted device for push notifications. */
export async function registerPush(
  rpc: DaemonRpcClient,
  input: PushRegistrationForGatewayInput,
  signal?: AbortSignal,
): Promise<void> {
  const { registration, encryptionKey, token, platform, liveActivity, gatewayCredential } = input;
  await rpc.unary(
    NotificationsService.method.registerPush,
    {
      registration,
      encryptionKey,
      token,
      platform: platform === "ios" ? PushPlatform.IOS : PushPlatform.ANDROID,
      hasDoneOnlyWhenAway: true,
      doneOnlyWhenAway: input.doneOnlyWhenAway ?? true,
      ...(liveActivity && { liveActivity }),
      ...(gatewayCredential && { gatewayCredential }),
    },
    callOptions(signal),
  );
}

/** Check whether the item behind a notification can still be opened. */
export async function openInboxFromPush(
  rpc: DaemonRpcClient,
  target: InboxTarget,
  signal?: AbortSignal,
): Promise<InboxOpenResult> {
  const reply = await rpc.unary(
    NotificationsService.method.openInboxFromPush,
    { target: encodeTarget(target) },
    callOptions(signal),
  );
  return {
    ...decodeResolution(reply),
    ...(reply.delivery && { delivery: decodeDelivery(reply.delivery) }),
  };
}

/** Report the last focused terminal on this computer (Handoff, ADR-0007). Local owner only. */
export async function reportHandoffFocus(
  rpc: DaemonRpcClient,
  { terminal, since }: HandoffFocus,
  signal?: AbortSignal,
): Promise<void> {
  await rpc.unary(
    NotificationsService.method.reportHandoffFocus,
    { ...(terminal && { terminal }), since },
    callOptions(signal),
  );
}

/** Report that the user left or returned to this computer. Local owner only. */
export async function reportHandoffPresence(
  rpc: DaemonRpcClient,
  { away, at }: HandoffPresence,
  signal?: AbortSignal,
): Promise<void> {
  await rpc.unary(
    NotificationsService.method.reportHandoffPresence,
    { away, at },
    callOptions(signal),
  );
}
