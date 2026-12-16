import { AddDeviceRefused } from "@sigo/access/client";
import { type ChannelTicket } from "@sigo/access/contract";
import {
  createDaemonRpcClient,
  isDaemonRpcError,
  SourceComparisonService,
  StatusCode,
} from "@sigo/daemon-protocol";
import { ENVIRONMENT_STREAM_PATH } from "@sigo/environment/contract";
import {
  followUpAuthorizationPath,
  followUpAuthorizationRequestSchema,
} from "@sigo/explainers/contract";
import {
  ChannelPendingTrust,
  ChannelPrewarm,
  createChannelManager,
  markPhase,
  type ChannelManager,
  type ChannelTopic,
  type PrewarmIntent,
} from "@sigo/relay/channel-client";
import { CHANNEL_PING_PATH, type TopicCursor } from "@sigo/relay/contract";
import { createStore } from "@sigo/state";
import { openProtoTerminalRecordsStream } from "@sigo/terminals/client";
import {
  INBOX_DISPLAY_SUBSCRIPTION_PATH,
  INBOX_SUBSCRIPTION_PATH,
  TERMINAL_RECORDS_PATH,
} from "@sigo/terminals/contract";

import { authorizeMobileEnvironment, mobileAccess } from "../security/access-scopes.ts";
import { EnvironmentError, type EnvironmentConnection } from "./connection.ts";
import { AccessRefused } from "./join.ts";
import { createMobileConnector } from "./relay-connect.ts";
import { channelKey, lightEnvironment, makeTarget, type Target } from "./relay-target.ts";
const targets = new Map<string, Target>();
const connections = new Map<string, Target>();
const speculative = new Set<string>();

const PROTO_MOBILE_INBOX_PATHS = new Set([
  "/api/inbox",
  "/api/inbox/mark",
  "/api/inbox/preview",
  "/api/inbox/reply",
  "/api/inbox/approval",
]);

const PROTO_MOBILE_NOTIFICATIONS_PATHS = new Set(["/api/push/register", "/api/inbox/open"]);

const protoMobileHandlers = {
  openProtoRequest(
    session: Parameters<
      NonNullable<Parameters<typeof createChannelManager>[0]["openProtoRequest"]>
    >[0],
    path: string,
    body: unknown,
    options: Parameters<
      NonNullable<Parameters<typeof createChannelManager>[0]["openProtoRequest"]>
    >[3],
  ) {
    if (path === CHANNEL_PING_PATH) return undefined;
    return import("@sigo/environment/proto-relay").then(async (mod) => {
      const pending = mod.createProtoChannelRequestHandler()(session, path, body, options);
      if (pending) return pending;
      const encoder = new TextEncoder();
      if (path === INBOX_DISPLAY_SUBSCRIPTION_PATH) {
        const { openProtoInboxDisplayChannelRead } = await import("@sigo/terminals/proto-inbox");
        return openProtoInboxDisplayChannelRead(session, body, options.signal);
      }
      if (path === followUpAuthorizationPath) {
        const parsed = followUpAuthorizationRequestSchema.safeParse(body);
        const encodeJson = (status: number, payload: unknown) => {
          const bytes = encoder.encode(JSON.stringify(payload));
          return {
            head: { status, headers: { "content-type": "application/json" } },
            body: {
              async *[Symbol.asyncIterator]() {
                yield bytes;
              },
            },
          };
        };
        if (!parsed.success) return encodeJson(400, { code: "invalid_request" });
        const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
        try {
          const operationId =
            globalThis.crypto?.randomUUID?.() ?? (await import("expo-crypto")).randomUUID();
          const result = await rpc.unary(
            SourceComparisonService.method.authorizeFollowUp,
            { operationId, ...parsed.data },
            { ...(options.signal && { signal: options.signal }), deadlineMs: 11_000 },
          );
          return encodeJson(200, { capability: result.capability });
        } catch (error) {
          if (isDaemonRpcError(error)) {
            const status =
              error.status === StatusCode.UNAUTHENTICATED
                ? 401
                : error.status === StatusCode.PERMISSION_DENIED
                  ? 403
                  : error.status === StatusCode.NOT_FOUND
                    ? 404
                    : error.status === StatusCode.INVALID_ARGUMENT
                      ? 400
                      : 503;
            return encodeJson(status, {
              code: error.domainCode || "follow_up_authorization_unavailable",
            });
          }
          return encodeJson(503, { code: "follow_up_authorization_unavailable" });
        } finally {
          rpc.dispose();
        }
      }
      if (PROTO_MOBILE_INBOX_PATHS.has(path)) {
        const { callProtoInboxChannelRoute } = await import("@sigo/terminals/proto-inbox");
        const reply = await callProtoInboxChannelRoute(session, path, body, options.signal);
        if (reply) {
          const bytes = encoder.encode(JSON.stringify(reply.body ?? {}));
          return {
            head: { status: reply.status, headers: { "content-type": "application/json" } },
            body: {
              async *[Symbol.asyncIterator]() {
                yield bytes;
              },
            },
          };
        }
      }
      if (PROTO_MOBILE_NOTIFICATIONS_PATHS.has(path)) {
        const { callProtoNotificationsChannelRoute } = await import("@sigo/notifications/proto");
        const reply = await callProtoNotificationsChannelRoute(session, path, body, options.signal);
        if (reply) {
          const bytes = encoder.encode(JSON.stringify(reply.body ?? {}));
          return {
            head: { status: reply.status, headers: { "content-type": "application/json" } },
            body: {
              async *[Symbol.asyncIterator]() {
                yield bytes;
              },
            },
          };
        }
      }
      return {
        head: { status: 404, headers: { "content-type": "application/json" } },
        body: {
          async *[Symbol.asyncIterator]() {
            yield encoder.encode(JSON.stringify({ error: "not_found" }));
          },
        },
      };
    });
  },
  openProtoTopic(
    session: Parameters<
      NonNullable<Parameters<typeof createChannelManager>[0]["openProtoTopic"]>
    >[0],
    topic: ChannelTopic<unknown>,
    cursor: TopicCursor | undefined,
    signal: AbortSignal,
  ) {
    if (topic.path === INBOX_SUBSCRIPTION_PATH) {
      return (async function* () {
        const { streamProtoInboxTopic } = await import("@sigo/terminals/proto-inbox");
        yield* streamProtoInboxTopic(session, cursor, signal);
      })();
    }
    if (topic.path !== ENVIRONMENT_STREAM_PATH) {
      return undefined;
    }
    return (async function* () {
      const { createProtoChannelTopicHandler } = await import("@sigo/environment/proto-relay");
      const stream = createProtoChannelTopicHandler()(session, topic, cursor, signal);
      if (stream) yield* stream;
    })();
  },
  acceptProtoEarlyTopic(
    stream: Parameters<
      NonNullable<Parameters<typeof createChannelManager>[0]["acceptProtoEarlyTopic"]>
    >[0],
    topic: ChannelTopic<unknown>,
    cursor: TopicCursor | undefined,
    signal: AbortSignal,
  ) {
    if (topic.path !== INBOX_SUBSCRIPTION_PATH) return undefined;
    return (async function* () {
      const { acceptProtoEarlyInboxTopic } = await import("@sigo/terminals/proto-inbox");
      const accepted = acceptProtoEarlyInboxTopic(stream, cursor, signal);
      if (!accepted) {
        stream.reset();
        throw new Error("Unexpected early topic stream.");
      }
      yield* accepted;
    })();
  },
  openProtoStream(
    session: Parameters<
      NonNullable<Parameters<typeof createChannelManager>[0]["openProtoStream"]>
    >[0],
    path: string,
    options: Parameters<
      NonNullable<Parameters<typeof createChannelManager>[0]["openProtoStream"]>
    >[2],
    signal?: AbortSignal,
  ) {
    if (path !== TERMINAL_RECORDS_PATH) return undefined;
    return Promise.resolve(openProtoTerminalRecordsStream(session, options, signal));
  },
};

const manager: ChannelManager = createChannelManager({
  connect: createMobileConnector(targets, speculative, () => manager),
  mobile: true,
  retryPendingTrust: (key) => !speculative.has(key),
  ...(__DEV__ && {
    mark(key, phase) {
      const target = targets.get(key);
      if (target) markPhase(target.environmentId, phase);
    },
  }),
  ...protoMobileHandlers,
});

export function relayConnectionFor(service: URL, environmentId: string): EnvironmentConnection {
  const id = channelKey(service, environmentId);
  let target = connections.get(id);
  if (
    !target ||
    (target.lifetime.aborted && !mobileAccess.isClosed({ origin: service.origin, environmentId }))
  ) {
    target = makeTarget(service, environmentId, false, { targets, speculative, manager });
    connections.set(id, target);
  }
  if (!targets.has(id) && !target.lifetime.aborted) targets.set(id, target);
  return target.connection;
}

async function verifyRestored(target: Target, signal: AbortSignal, allowEnrollment = false) {
  const { service, environmentId, connection } = target;
  const active = AbortSignal.any([signal, target.lifetime]);
  const ping = () => manager.request(connection.id, CHANNEL_PING_PATH, {}, { signal: active });
  try {
    await ping().catch((error: unknown) => {
      // Owner restoration removes the revocation marker. A verified untrusted reply then
      // permits this explicit reconnect to attempt enrollment with a fresh grant.
      if (
        !allowEnrollment ||
        !(error instanceof ChannelPendingTrust) ||
        targets.get(connection.id) !== target
      )
        throw error;
      target.enroll = true;
      return ping();
    });
    active.throwIfAborted();
    if (targets.get(connection.id) !== target)
      throw new EnvironmentError(503, "channel_unavailable");
    await authorizeMobileEnvironment({ origin: service.origin, environmentId });
    active.throwIfAborted();
  } finally {
    if (targets.get(connection.id) === target) {
      manager.disconnect(connection.id);
      targets.delete(connection.id);
      const previous = connections.get(connection.id);
      if (previous && !previous.lifetime.aborted) targets.set(connection.id, previous);
    }
  }
  return relayConnectionFor(service, environmentId);
}

/** A user-requested reconnect verifies restored device trust before reopening cached access. */
export async function reconnectMobileEnvironment(service: URL, environmentId: string) {
  const current = relayConnectionFor(service, environmentId);
  const signal = AbortSignal.timeout(10_000);
  if (!current.access?.signal.aborted) {
    await current.join(signal);
    return current;
  }
  const pending = targets.get(current.id)?.restoration;
  if (pending) return pending;
  const target = makeTarget(service, environmentId, true, { targets, speculative, manager });
  manager.disconnect(current.id);
  targets.set(current.id, target);
  target.restoration = verifyRestored(target, signal, true);
  return target.restoration;
}

/** Redeem one Add phone ticket, using only the environment identity verified from its QR code. */
export async function redeemMobileTicket(
  service: URL,
  environmentId: string,
  pin: string,
  ticket: ChannelTicket,
  signal: AbortSignal,
) {
  const id = channelKey(service, environmentId);
  manager.disconnect(id);
  const target = makeTarget(service, environmentId, true, { targets, speculative, manager });
  target.pin = pin;
  target.ticket = ticket;
  targets.set(id, target);
  try {
    await verifyRestored(target, signal);
  } catch (error) {
    if (error instanceof AccessRefused && error.reason === "device_revoked")
      throw new AddDeviceRefused("device_revoked");
    throw error;
  }
}

export function probeMobileChannels() {
  for (const [id, target] of targets) {
    if (!target.lifetime.aborted) manager.probe(id);
  }
}

const candidates = new Map<string, { service: URL; environmentId: string }>();
const wanted = new Map<string, string>();
let current: string | undefined;
export const mobileChannelDemand = createStore((): ReadonlySet<string> => new Set());

function publishDemand() {
  const ids = new Set([...speculative, ...(current ? [current] : [])]);
  const previous = mobileChannelDemand.getState();
  if (previous.size !== ids.size || [...ids].some((id) => !previous.has(id)))
    mobileChannelDemand.setState(ids, true);
}

const prewarm = new ChannelPrewarm((key) => {
  const candidate = candidates.get(key);
  if (!candidate) return () => {};
  const connection = relayConnectionFor(candidate.service, candidate.environmentId);
  if (connection.access?.signal.aborted) return () => {};
  speculative.add(key);
  publishDemand();
  const release = manager.subscribe(key, lightEnvironment, () => {});
  return () => {
    speculative.delete(key);
    release();
    if (key !== current) manager.pause(key);
    publishDemand();
  };
});

function requestMobilePrewarm(service: URL, environmentId: string, intent: PrewarmIntent) {
  const key = channelKey(service, environmentId);
  candidates.set(key, { service, environmentId });
  wanted.set(key, service.origin);
  prewarm.set(key, key, intent);
}

/** Call before handling a verified notification's navigation. */
export function prewarmMobileNotification(service: URL, environmentId: string) {
  if (__DEV__) markPhase(environmentId, "prewarm:notification");
  requestMobilePrewarm(service, environmentId, "notification");
}

export function selectMobileComputer(service: URL, environmentId: string | undefined) {
  const next = environmentId ? channelKey(service, environmentId) : undefined;
  if (next === current) return;
  const previous = current ? candidates.get(current) : undefined;
  current = next;
  if (next && environmentId) {
    candidates.set(next, { service, environmentId });
    prewarm.set("current", next, "current");
    targets.get(next)?.connection.enableEnrollment?.();
    manager.probe(next);
  } else prewarm.delete("current");
  if (previous?.service.origin === service.origin)
    requestMobilePrewarm(previous.service, previous.environmentId, "recent");
  publishDemand();
}

/** The Account list is advisory. The authenticated connector verifies that a speculative target is online. */
export function syncMobilePrewarm(
  service: URL,
  environments: readonly { id: string; online: boolean; lastSeenAt?: Date | null }[],
) {
  const recent = environments
    .filter(({ id, online }) => online && channelKey(service, id) !== current)
    .sort((a, b) => (b.lastSeenAt?.getTime() ?? 0) - (a.lastSeenAt?.getTime() ?? 0))
    .slice(0, 4);
  const enabled = new Set(
    environments.filter(({ online }) => online).map(({ id }) => channelKey(service, id)),
  );
  for (const [key, origin] of wanted) {
    if (origin !== service.origin || !enabled.has(key)) {
      prewarm.delete(key);
      wanted.delete(key);
      if (key !== current) candidates.delete(key);
    }
  }
  for (const { id } of recent) {
    const key = channelKey(service, id);
    if (!wanted.has(key)) requestMobilePrewarm(service, id, "recent");
  }
}

export function isMobileForegroundComputer(connectionId: string): boolean {
  return current === connectionId;
}

export function setMobileChannelForeground(active: boolean) {
  manager.setForeground(active);
}

mobileAccess.listen((scope) => {
  for (const [key, { service }] of candidates) {
    if (
      service.origin !== scope.origin ||
      (scope.kind === "environment" && key !== channelKey(service, scope.environmentId))
    )
      continue;
    prewarm.delete(key);
    wanted.delete(key);
    candidates.delete(key);
  }
  if (current && !candidates.has(current)) {
    current = undefined;
    prewarm.delete("current");
    publishDemand();
  }
});
