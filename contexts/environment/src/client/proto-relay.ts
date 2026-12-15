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
import {
  TopicUnavailable,
  type ChannelEnrollment,
  type ChannelManagerOptions,
  type ChannelRead,
  type TopicPublication,
} from "@sigo/relay/channel-client";
import { CHANNEL_PING_PATH, type TopicCursor } from "@sigo/relay/contract";
import type { Session } from "@sigo/secure-channel";

import {
  ENVIRONMENT_STREAM_PATH,
  type EnvironmentStreamEvent,
} from "../environment-stream-contract.ts";

type EnvironmentSnapshotEvent = Extract<EnvironmentStreamEvent, { kind: "snapshot" }>;
import {
  callProtoAccessOrCatalogRoute,
  isProtoAccessOrCatalogPath,
  type ProtoHttpReply,
} from "./proto-access.ts";
import { ProtoCoreUnavailableError, streamProtoEnvironment } from "./proto-stream.ts";

export {
  callProtoAccessOrCatalogRoute,
  isProtoAccessOrCatalogPath,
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
      const reply = await callProtoAccessOrCatalogRoute(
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
        const canceled = await callProtoAccessOrCatalogRoute(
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
    const reply = await callProtoAccessOrCatalogRoute(
      session,
      DEVICE_ACCESS_PATHS.approval,
      {},
      signal,
    );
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
  const reply = await callProtoAccessOrCatalogRoute(
    session,
    DEVICE_ACCESS_PATHS.ticket,
    ticket,
    signal,
  );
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
 * Create a `ChannelManagerOptions["openProtoRequest"]` adapter dispatching supported Access and
 * Terminal catalog routes over Protobuf RPC on the live mux `Session`.
 */
export function createProtoChannelRequestHandler(): NonNullable<
  ChannelManagerOptions["openProtoRequest"]
> {
  return (session, path, body, options) => {
    if (path === CHANNEL_PING_PATH || !isProtoAccessOrCatalogPath(path)) {
      return undefined;
    }
    return callProtoAccessOrCatalogRoute(session, path, body, options.signal).then((reply) => {
      if (!reply) {
        return jsonChannelRead({ status: 404, body: { error: "not_found" } });
      }
      return jsonChannelRead(reply);
    });
  };
}

function applyEnvironmentEvent(
  current: EnvironmentSnapshotEvent,
  event: EnvironmentStreamEvent,
): EnvironmentSnapshotEvent {
  if (event.kind === "snapshot") return event;
  if (event.kind === "status") {
    return {
      ...current,
      revision: event.revision,
      generation: event.generation,
      localCore: event.localCore,
      directory: {
        ...current.directory,
        freshness: event.freshness,
        coreStatus: event.localCore,
      },
      ...(event.machines !== undefined && { machines: event.machines }),
    };
  }
  if (event.kind === "delta") {
    let cores = current.directory.cores;
    if (event.removeCore) {
      cores = cores.filter((core) => core.coreId !== event.coreId);
    } else if (event.core) {
      const exists = cores.some((core) => core.coreId === event.coreId);
      cores = exists
        ? cores.map((core) => (core.coreId === event.coreId ? event.core! : core))
        : [...cores, event.core];
    } else if (event.upserts || event.removes) {
      const removed = new Set(event.removes ?? []);
      const upserted = new Map((event.upserts ?? []).map((t) => [t.address, t]));
      cores = cores.map((core) => {
        if (core.coreId !== event.coreId) return core;
        const kept = core.terminals
          .filter((t) => !removed.has(t.address))
          .map((t) => {
            const replacement = upserted.get(t.address);
            if (replacement) {
              upserted.delete(t.address);
              return replacement;
            }
            return t;
          });
        return {
          ...core,
          ...(event.freshness !== undefined && { freshness: event.freshness }),
          terminals: [...kept, ...upserted.values()],
        };
      });
    }
    return {
      ...current,
      revision: event.revision,
      generation: event.generation,
      directory: {
        ...current.directory,
        ...(event.freshness !== undefined && { freshness: event.freshness }),
        cores,
      },
    };
  }
  return current;
}

const INBOX_STREAM_PATH = "/api/channel/topics/inbox";

function projectFallbackInbox(snapshot: EnvironmentSnapshotEvent): {
  entries: [];
  fallback: {
    reference: { environmentId: string; coreId: string; address: string };
    title: string;
  }[];
} {
  const { environmentId, cores } = snapshot.directory;
  const fallback: {
    reference: { environmentId: string; coreId: string; address: string };
    title: string;
  }[] = [];
  for (const core of cores) {
    for (const terminal of core.terminals) {
      if (terminal.scratch) continue;
      fallback.push({
        reference: {
          environmentId,
          coreId: core.coreId,
          address: terminal.address,
        },
        title: terminal.name || terminal.title || terminal.address,
      });
    }
  }
  return { entries: [], fallback };
}

async function* streamProtoEnvironmentTopic(
  session: Session,
  signal: AbortSignal,
  project: (snapshot: EnvironmentSnapshotEvent) => unknown = (value) => value,
): AsyncGenerator<TopicPublication<unknown>, void, undefined> {
  let generation = "";
  let seq = 0;
  let current: EnvironmentSnapshotEvent | undefined;
  try {
    for await (const event of streamProtoEnvironment(session, signal)) {
      if (event.kind === "heartbeat") continue;
      if (event.kind === "snapshot") {
        const initial = !current;
        current = event;
        if (!generation) {
          generation = event.incarnation ?? crypto.randomUUID();
        }
        seq = Math.max(seq + 1, current.revision, 1);
        const cursor: TopicCursor = { generation, seq };
        const value = project(current);
        yield { kind: "snapshot", cursor, apply: () => value };
        if (initial) {
          yield { kind: "caught-up", cursor };
        }
        continue;
      }
      if (!current) continue;
      current = applyEnvironmentEvent(current, event);
      seq = Math.max(seq + 1, current.revision, 1);
      const cursor: TopicCursor = { generation, seq };
      const value = project(current);
      yield { kind: "snapshot", cursor, apply: () => value };
    }
  } catch (error) {
    if (error instanceof ProtoCoreUnavailableError) {
      throw new TopicUnavailable();
    }
    throw error;
  }
}

/**
 * Create a `ChannelManagerOptions["openProtoTopic"]` adapter serving `/api/environment/stream`
 * (and fallback `/api/inbox/stream` terminal list until SIGO-846 adds `InboxService/StreamInbox`)
 * over Protobuf `EnvironmentStreamService/StreamEnvironment` on the live mux `Session`.
 */
export function createProtoChannelTopicHandler(): NonNullable<
  ChannelManagerOptions["openProtoTopic"]
> {
  return (session, topic, _cursor, signal) => {
    if (topic.path === ENVIRONMENT_STREAM_PATH) {
      return streamProtoEnvironmentTopic(session, signal);
    }
    if (topic.path === INBOX_STREAM_PATH) {
      return streamProtoEnvironmentTopic(session, signal, projectFallbackInbox);
    }
    return undefined;
  };
}
