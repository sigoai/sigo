import { sha256 } from "@noble/hashes/sha2.js";
import { beginChannelGrant } from "@sigo/access/channel-client";
import { AddDeviceRefused } from "@sigo/access/client";
import {
  DEVICE_ACCESS_PATHS,
  type ApprovalStatus,
  type ChannelTicket,
} from "@sigo/access/contract";
import { MOBILE_APP_ORIGIN } from "@sigo/accounts/contract";
import {
  CONVERSATIONS_CHANNEL_PATH,
  MAX_CONVERSATIONS_MESSAGE_BYTES,
} from "@sigo/conversations/contract";
import { EnvironmentUpdateRequired } from "@sigo/environment/client";
import { ENVIRONMENT_STREAM_PATH } from "@sigo/environment/contract";
import { FILES_CHANNEL_PATH, MAX_FILES_FRAME_BYTES } from "@sigo/files/contract";
import { INBOX_PATHS } from "@sigo/notifications/contract";
import {
  ChannelCertificateRejected,
  ChannelPendingTrust,
  ChannelPrewarm,
  ChannelRevoked,
  createCertifiedChannelConnector,
  createChannelManager,
  markPhase,
  openRelayCarrier,
  readChannelStream,
  RelayCloseError,
  requestChannelSession,
  type ChannelManagerOptions,
  type ChannelTopic,
  type PrewarmIntent,
  topicUpdates,
  valueTopic,
} from "@sigo/relay/channel-client";
import {
  CHANNEL_PING_PATH,
  RELAY_V2_CLOSE,
  type ChannelKeyCertificate,
} from "@sigo/relay/contract";
import { createStore, remoteEnvironmentKey } from "@sigo/state";
import {
  INBOX_DISPLAY_SUBSCRIPTION_PATH,
  MAX_TERMINAL_RECORDS_MESSAGE_BYTES,
  TERMINAL_RECORDS_PATH,
} from "@sigo/terminals/contract";
import { z } from "zod";

import { accountApi, AccountSessionExpired, GrantRefused } from "../account/account-api.ts";
import { readBearer } from "../account/account-client.ts";
import { readServiceRelay } from "../account/service-relay.ts";
import {
  authorizeMobileEnvironment,
  clearMobileEnvironment,
  mobileAccess,
} from "../security/access-scopes.ts";
import { EnvironmentError, type EnvironmentConnection, type StreamChannel } from "./connection.ts";
import { loadDevice, loadOrCreateDevice } from "./device-key.ts";
import { mobileDeviceLabel } from "./device-label.ts";
import { AccessRefused, ApprovalPending, type WaitingApproval } from "./join.ts";
import { countRelayTraffic } from "./relay-traffic.ts";

const TOKEN_REFRESH_MS = 10 * 60 * 1000;
const ADMISSION_TIMEOUT_MS = 15_000;
const trustedTicket = z.object({ trusted: z.literal(true) });

const routes = {
  terminal: {
    path: TERMINAL_RECORDS_PATH,
    maxBytes: MAX_TERMINAL_RECORDS_MESSAGE_BYTES,
    priority: "interactive-terminal",
  },
  conversations: {
    path: CONVERSATIONS_CHANNEL_PATH,
    maxBytes: MAX_CONVERSATIONS_MESSAGE_BYTES,
    priority: "metadata",
  },
  files: { path: FILES_CHANNEL_PATH, maxBytes: MAX_FILES_FRAME_BYTES, priority: "bulk" },
} as const satisfies Record<StreamChannel, { path: string; maxBytes: number; priority: string }>;

type NativeWebSocket = new (
  url: string,
  protocols: string[],
  options: { headers: Record<string, string> },
) => WebSocket;

const openSocket = countRelayTraffic((url, protocols) => {
  // React Native's WebSocket accepts request headers in its third argument.
  const Socket = WebSocket as unknown as NativeWebSocket;
  return new Socket(url.href, protocols, { headers: { Origin: MOBILE_APP_ORIGIN } });
});

interface PendingApproval {
  waiting: WaitingApproval;
  status: ApprovalStatus;
  cancel(signal: AbortSignal): Promise<void>;
}

interface Target {
  readonly service: URL;
  readonly environmentId: string;
  readonly connection: EnvironmentConnection;
  readonly lifetime: AbortSignal;
  pin?: string;
  certificate?: ChannelKeyCertificate;
  session?: string;
  credential?: { token: string; issuedAt: number };
  pending?: PendingApproval;
  ticket?: ChannelTicket;
  restoration?: Promise<EnvironmentConnection>;
  enroll: boolean;
  trusted: boolean;
}

const targets = new Map<string, Target>();
const connections = new Map<string, Target>();
const speculative = new Set<string>();

function channelKey(service: URL, environmentId: string) {
  return remoteEnvironmentKey({ origin: service.origin, environmentId });
}

function revoked(target: Target): never {
  const error = new AccessRefused("device_revoked");
  const access = target.connection.access;
  if (access?.scope.environmentId)
    void clearMobileEnvironment(access, error).catch(() => undefined);
  throw error;
}

function updateRequired(error: unknown) {
  return (
    error instanceof RelayCloseError && error.code === RELAY_V2_CLOSE.environment_update_required
  );
}

const connect: ChannelManagerOptions["connect"] = async (key, early, signal) => {
  const target = targets.get(key);
  if (!target) throw new EnvironmentError(401);
  const { service, environmentId } = target;
  const warmOnly = () => speculative.has(key);
  const scope = `relay:${service.origin}|${environmentId}`;
  const active = AbortSignal.any([signal, target.lifetime]);
  const prepare = AbortSignal.any([active, AbortSignal.timeout(ADMISSION_TIMEOUT_MS)]);
  prepare.throwIfAborted();
  const session = await readBearer(service);
  prepare.throwIfAborted();
  if (!session || (target.session && target.session !== session)) throw new AccountSessionExpired();
  target.session = session;
  const account = accountApi(service);
  const [relay, entry, token, device] = await Promise.all([
    readServiceRelay(service, prepare),
    target.pin && target.certificate && target.certificate.notAfter > Date.now()
      ? undefined
      : account.readEnvironments(prepare).then(({ environments }) => {
          const found = environments.find(({ id }) => id === environmentId);
          if (!found) throw new AccessRefused("not_in_account");
          return found;
        }),
    target.credential && Date.now() - target.credential.issuedAt < TOKEN_REFRESH_MS
      ? target.credential.token
      : account.readAccountToken(prepare).then((token) => {
          prepare.throwIfAborted();
          target.credential = { token, issuedAt: Date.now() };
          return token;
        }),
    warmOnly() ? loadDevice(scope) : loadOrCreateDevice(scope),
  ]);
  prepare.throwIfAborted();
  if (!device || (entry && warmOnly() && !entry.online)) throw new ChannelPendingTrust();
  if (entry) {
    if (target.pin && target.pin !== entry.publicKey) throw new ChannelCertificateRejected();
    target.pin = entry.publicKey;
    if (entry.channelKeyCertificate) target.certificate = entry.channelKeyCertificate;
    else delete target.certificate;
  }
  const { pin, certificate } = target;
  const carrier = (attemptSignal: AbortSignal) =>
    openRelayCarrier(relay, environmentId, token, attemptSignal, openSocket);
  if (!pin || !certificate || certificate.notAfter <= Date.now()) {
    // Only Relay can distinguish a reachable legacy Host from an offline Computer without a certificate.
    const { carrier: transport, paired } = carrier(prepare);
    try {
      await paired;
      throw new Error("The Environment channel certificate is not available yet.");
    } finally {
      transport.close();
    }
  }

  const ticket = target.ticket;
  let attemptApproval: PendingApproval | undefined;
  const connector = createCertifiedChannelConnector({
    environmentId,
    identityPin: pin,
    certificate,
    device,
    carrier: (attemptSignal) => carrier(attemptSignal).carrier,
    ...(ticket && {
      async redeemTicket(transport, attemptSignal) {
        const reply = await requestChannelSession(
          transport,
          DEVICE_ACCESS_PATHS.ticket,
          ticket,
          attemptSignal,
        );
        if (reply.status === 403) throw new AddDeviceRefused("invalid_ticket");
        if (reply.status !== 200) throw new EnvironmentError(reply.status);
        trustedTicket.parse(reply.body);
      },
    }),
    ...(target.enroll &&
      !warmOnly() &&
      !ticket && {
        enrollment: (attemptSignal) =>
          beginChannelGrant(
            {
              key: device.key,
              pin,
              sha256,
              label: mobileDeviceLabel(),
              issueGrant: async (publicKey, grantSignal) => {
                try {
                  return await account.requestBootstrapGrant(environmentId, publicKey, grantSignal);
                } catch (error) {
                  if (error instanceof GrantRefused || error instanceof AccountSessionExpired)
                    throw new AccessRefused("not_in_account");
                  throw error;
                }
              },
              pending(waiting, cancel) {
                attemptApproval = {
                  waiting,
                  cancel,
                  status: { state: "pending", expiresAt: waiting.expiresAt },
                };
                target.pending = attemptApproval;
              },
              approvalChanged(status) {
                if (attemptApproval) attemptApproval.status = status;
              },
            },
            attemptSignal,
          ),
      }),
  });

  let connected;
  try {
    connected = await connector(early, active);
  } catch (error) {
    if (error instanceof ChannelRevoked) return revoked(target);
    if (error instanceof ChannelPendingTrust) target.trusted = false;
    throw error;
  }
  if (ticket) delete target.ticket;
  if (!connected.approval) {
    target.trusted = true;
    target.enroll = false;
    delete target.pending;
    return connected;
  }
  const pending = attemptApproval;
  const approval = connected.approval.then(
    () => {
      target.trusted = true;
      target.enroll = false;
    },
    (error: unknown) => {
      if (pending?.status.state === "pending") pending.status = { state: "expired" };
      throw error;
    },
  );
  // A waiting screen can release its subscription without retiring the channel that owns its code.
  void manager.request(key, CHANNEL_PING_PATH, {}, { signal: active }).catch(() => undefined);
  return { ...connected, approval };
};

const manager = createChannelManager({
  connect,
  mobile: true,
  retryPendingTrust: (key) => !speculative.has(key),
  ...(__DEV__ && {
    mark(key, phase) {
      const target = targets.get(key);
      if (target) markPhase(target.environmentId, phase);
    },
  }),
});

function makeTarget(service: URL, environmentId: string, enrollmentOnly = false): Target {
  const id = channelKey(service, environmentId);
  const access = mobileAccess.lease({
    origin: service.origin,
    environmentId: enrollmentOnly ? "" : environmentId,
  });

  async function run<T>(
    signal: AbortSignal,
    operation: (active: AbortSignal) => Promise<T>,
    waitForApproval = false,
  ) {
    const approvalController = new AbortController();
    const active = AbortSignal.any([signal, access.signal, approvalController.signal]);
    active.throwIfAborted();
    if (targets.get(id) !== target) throw new EnvironmentError(503, "channel_unavailable");
    const unobserve = manager.observe(id, ({ status }) => {
      if (
        waitForApproval ||
        status !== "pending-approval" ||
        target.pending?.status.state !== "pending"
      )
        return;
      approvalController.abort(new ApprovalPending(target.pending.waiting));
    });
    try {
      return await operation(active);
    } catch (error) {
      if (updateRequired(error)) throw new EnvironmentUpdateRequired("update_daemon");
      throw error;
    } finally {
      unobserve();
    }
  }

  const topicDefinitions = new Map<
    string,
    { definition: ChannelTopic<unknown>; references: number }
  >();
  const connection: EnvironmentConnection = {
    id,
    access,
    async post(path, body, signal, beforeSend) {
      const lifetime = new AbortController();
      const scope = AbortSignal.any([signal, lifetime.signal]);
      const metadata =
        path === ENVIRONMENT_STREAM_PATH ||
        path === INBOX_PATHS.stream ||
        path === INBOX_DISPLAY_SUBSCRIPTION_PATH ||
        path === "/api/layout/watch" ||
        (path === "/api/terminal/previews" && !!body && "subscription" in body);
      const response = await run(scope, (active) =>
        manager.openRequest(id, path, body, {
          signal: active,
          priority: metadata ? "metadata" : "control",
          compressible: true,
          ...(beforeSend && { beforeSend }),
        }),
      );
      return {
        status: response.head.status,
        async *chunks() {
          yield* response.body;
        },
        async discard() {
          lifetime.abort();
        },
      };
    },
    topic(path, parameters, signal, seed) {
      const definition =
        path === ENVIRONMENT_STREAM_PATH && Object.keys(parameters).length === 0
          ? lightEnvironment
          : valueTopic(path, parameters);
      const key = definition.key ?? path;
      const lifetime = access?.signal ? AbortSignal.any([signal, access.signal]) : signal;
      return topicUpdates((push, fail) => {
        const entry = topicDefinitions.get(key) ?? { definition, references: 0 };
        topicDefinitions.set(key, entry);
        entry.references++;
        const offValue = manager.subscribe(id, entry.definition, push, seed);
        const offState = manager.observe(id, ({ status, failure }) => {
          if (status === "pending-approval" && target.pending?.status.state === "pending")
            fail(new ApprovalPending(target.pending.waiting));
          else if (failure === "revoked") fail(new AccessRefused("device_revoked"));
          else if (status === "update-required")
            fail(new EnvironmentUpdateRequired("update_daemon"));
          else if (failure === "certificate") fail(new ChannelCertificateRejected());
        });
        return () => {
          offState();
          offValue();
          if (--entry.references === 0) topicDefinitions.delete(key);
        };
      }, lifetime);
    },
    async openRecords(signal, channel = "terminal") {
      const { path, priority, maxBytes } = routes[channel];
      return run(signal, async (active) => {
        const stream = await manager.openStream(
          id,
          path,
          {
            priority,
            compressible: channel !== "terminal",
          },
          active,
        );
        try {
          const response = await readChannelStream(stream);
          return {
            head: response.head,
            body: {
              async *[Symbol.asyncIterator]() {
                try {
                  for await (const bytes of response.body) {
                    if (bytes.byteLength > maxBytes)
                      throw new Error("Secure channel record exceeds the route limit.");
                    yield bytes;
                  }
                } finally {
                  stream.reset();
                }
              },
            },
            send: (bytes: Uint8Array) => {
              if (bytes.byteLength > maxBytes)
                throw new Error("Secure channel record exceeds the route limit.");
              return stream.send(Uint8Array.from(bytes));
            },
            close: () => stream.reset(),
          };
        } catch (error) {
          stream.reset();
          throw error;
        }
      });
    },
    async join(signal) {
      await run(signal, (active) => manager.request(id, CHANNEL_PING_PATH, {}, { signal: active }));
    },
    enableEnrollment() {
      if (!target.trusted && !speculative.has(id)) target.enroll = true;
    },
    approvalStatus(waiting) {
      const pending = target.pending;
      return pending && (!waiting || pending.waiting === waiting) ? pending.status : undefined;
    },
    async cancelApproval(signal, verificationCode) {
      const pending = target.pending;
      if (
        pending?.status.state !== "pending" ||
        (verificationCode && verificationCode !== pending.waiting.code)
      )
        return;
      target.enroll = false;
      try {
        await pending.cancel(signal);
      } finally {
        pending.status = { state: "expired" };
        if (targets.get(id) === target) manager.disconnect(id);
      }
    },
  };
  const target: Target = {
    service,
    environmentId,
    connection,
    lifetime: access.signal,
    enroll: false,
    trusted: false,
  };
  access.signal.addEventListener(
    "abort",
    () => {
      if (targets.get(id) !== target) return;
      manager.disconnect(id);
      targets.delete(id);
      delete target.credential;
      delete target.pending;
      delete target.ticket;
      delete target.session;
    },
    { once: true },
  );
  return target;
}

export function relayConnectionFor(service: URL, environmentId: string): EnvironmentConnection {
  const id = channelKey(service, environmentId);
  let target = connections.get(id);
  if (
    !target ||
    (target.lifetime.aborted && !mobileAccess.isClosed({ origin: service.origin, environmentId }))
  ) {
    target = makeTarget(service, environmentId);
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
  const target = makeTarget(service, environmentId, true);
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
  const target = makeTarget(service, environmentId, true);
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

const lightEnvironment = valueTopic(ENVIRONMENT_STREAM_PATH, {});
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
