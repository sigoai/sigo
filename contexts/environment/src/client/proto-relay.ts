import type { ChannelGrantOptions } from "@sigo/access/channel-client";
import { AccessRefused, AddDeviceRefused, EnvironmentError } from "@sigo/access/client";
import { commitGrant, deviceVerificationCode } from "@sigo/access/client";
import {
  approvalStatusSchema,
  CHANNEL_ENROLLMENT_INTENT,
  challengeResponseSchema,
  DEVICE_ACCESS_PATHS,
  grantPendingSchema,
  type ChannelTicket,
} from "@sigo/access/contract";
import type {
  ChannelEnrollment,
  ChannelManagerOptions,
  ChannelRead,
} from "@sigo/relay/channel-client";
import { CHANNEL_PING_PATH } from "@sigo/relay/contract";
import type { Session } from "@sigo/secure-channel";

import { callProtoAccessRoute, isProtoAccessPath, type ProtoHttpReply } from "./proto-access.ts";

export {
  callProtoAccessRoute,
  isProtoAccessPath,
  mapPendingApproval,
  mapProtoAccessError,
  mapTicketState,
  mapTrustedDevice,
  type ProtoHttpReply,
} from "./proto-access.ts";

const encoder = new TextEncoder();

function jsonChannelRead(reply: ProtoHttpReply): ChannelRead {
  const bytes = encoder.encode(JSON.stringify(reply.body ?? {}));
  return {
    head: {
      status: reply.status,
      headers: { "content-type": "application/json" },
    },
    body: {
      async *[Symbol.asyncIterator]() {
        yield bytes;
      },
    },
  };
}

/**
 * BootstrapGrant enrollment over Protobuf (`DeviceAccessService/{RedeemGrant,GetApprovalStatus,Logout}`)
 * running on a Noise NK + mux `Session`.
 */
export async function beginProtoChannelGrant(
  options: ChannelGrantOptions,
  signal: AbortSignal,
): Promise<ChannelEnrollment> {
  signal.throwIfAborted();
  const grant = options.issueGrant(options.key, signal);
  void grant.catch(() => {});
  const { nonce, commitment } = await commitGrant(options.key, options.sha256);

  return {
    intent: {
      operation: CHANNEL_ENROLLMENT_INTENT,
      payload: encoder.encode(JSON.stringify({ commitment })),
    },
    async complete(session, challenge, active) {
      const proof = challengeResponseSchema.parse({ challenge });
      const reply = await callProtoAccessRoute(
        session,
        DEVICE_ACCESS_PATHS.grant,
        {
          grant: await grant,
          nonce,
          ...(options.label && { device: options.label }),
        },
        active,
      );
      if (!reply) throw new EnvironmentError(500);
      if (reply.status === 403) throw new AccessRefused("grant_rejected");
      if (reply.status === 200) return {};
      if (reply.status !== 202) {
        const errorCode =
          typeof reply.body === "object" &&
          reply.body !== null &&
          "error" in reply.body &&
          typeof reply.body.error === "string"
            ? reply.body.error
            : undefined;
        throw new EnvironmentError(reply.status, errorCode);
      }

      const {
        pending: { expiresAt },
      } = grantPendingSchema.parse(reply.body);
      const code = await deviceVerificationCode(
        options.pin,
        { ...proof, key: options.key },
        nonce,
        options.sha256,
      );
      options.pending?.({ code, expiresAt }, async (cancelSignal) => {
        const canceled = await callProtoAccessRoute(
          session,
          DEVICE_ACCESS_PATHS.logout,
          {},
          AbortSignal.any([active, cancelSignal]),
        );
        if (!canceled || canceled.status !== 200) {
          throw new EnvironmentError(canceled?.status ?? 500);
        }
      });
      return {
        approval: awaitProtoApproval(session, expiresAt, active, options.approvalChanged),
      };
    },
  };
}

async function awaitProtoApproval(
  session: Session,
  expiresAt: number,
  signal: AbortSignal,
  onStatus: ChannelGrantOptions["approvalChanged"],
): Promise<void> {
  while (Date.now() < expiresAt) {
    const reply = await callProtoAccessRoute(session, DEVICE_ACCESS_PATHS.approval, {}, signal);
    if (!reply || reply.status !== 200) throw new EnvironmentError(reply?.status ?? 500);
    const approval = approvalStatusSchema.parse(reply.body);
    onStatus?.(approval);
    if (approval.state === "approved") return;
    if (approval.state !== "pending") throw new AccessRefused("grant_rejected");
    await new Promise<void>((resolve) => {
      const stop = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", stop);
        resolve();
      };
      const timer = setTimeout(stop, 1_000);
      signal.addEventListener("abort", stop, { once: true });
      if (signal.aborted) stop();
    });
    signal.throwIfAborted();
  }
  onStatus?.({ state: "expired" });
  throw new AccessRefused("grant_rejected");
}

/** Redeem an AddDeviceTicket over Protobuf (`DeviceAccessService/RedeemTicket`). */
export async function redeemProtoChannelTicket(
  session: Session,
  ticket: ChannelTicket,
  signal: AbortSignal,
): Promise<void> {
  const reply = await callProtoAccessRoute(session, DEVICE_ACCESS_PATHS.ticket, ticket, signal);
  if (!reply) throw new EnvironmentError(500);
  if (reply.status === 403) {
    const code =
      typeof reply.body === "object" && reply.body !== null && "error" in reply.body
        ? reply.body.error
        : undefined;
    throw new AddDeviceRefused(code === "device_revoked" ? "device_revoked" : "invalid_ticket");
  }
  if (reply.status !== 200) throw new EnvironmentError(reply.status);
  if (
    typeof reply.body !== "object" ||
    reply.body === null ||
    !("trusted" in reply.body) ||
    reply.body.trusted !== true
  ) {
    throw new EnvironmentError(500);
  }
}

/**
 * Create a `ChannelManagerOptions["openProtoRequest"]` adapter dispatching device and owner Access
 * routes over Protobuf RPC on the live mux `Session` (removed by SIGO-993).
 */
export function createProtoChannelRequestHandler(): NonNullable<
  ChannelManagerOptions["openProtoRequest"]
> {
  return (session, path, body, options) => {
    if (path === CHANNEL_PING_PATH) return undefined;
    if (!isProtoAccessPath(path)) {
      return undefined;
    }
    return callProtoAccessRoute(session, path, body, options.signal).then((reply) => {
      if (!reply) {
        return jsonChannelRead({ status: 404, body: { error: "not_found" } });
      }
      return jsonChannelRead(reply);
    });
  };
}
