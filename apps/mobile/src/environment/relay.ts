import { AddDeviceRefused } from "@sigo/access/client";
import { type AddDeviceCodeRedemption } from "@sigo/access/contract";
import { createDaemonRpcClient } from "@sigo/daemon-protocol";
import { environmentTopic, listTrustedDevices } from "@sigo/environment/client";
import {
  ChannelPendingTrust,
  ChannelPrewarm,
  createChannelManager,
  markPhase,
  type ChannelManager,
  type PrewarmIntent,
} from "@sigo/relay/channel-client";
import type { ConnectedChannel } from "@sigo/relay/channel-client";
import { createStore } from "@sigo/state";

import { AccountSessionExpired } from "../account/account-api.ts";
import { readBearer } from "../account/account-client.ts";
import { authorizeMobileEnvironment, mobileAccess } from "../security/access-scopes.ts";
import { EnvironmentError, type EnvironmentConnection } from "./connection.ts";
import { AccessRefused, ApprovalPending } from "./join.ts";
import {
  createMobileConnector,
  requestMobileComputerUpdate,
  type PhoneConnectionOptions,
  type RelayTarget,
} from "./relay-connect.ts";
import { channelKey, makeTarget, type Target } from "./relay-target.ts";
const targets = new Map<string, Target>();
const connections = new Map<string, Target>();
const speculative = new Set<string>();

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
});

const targetDeps = { targets, speculative, manager, requestUpdate: requestMobileComputerUpdate };

export function relayConnectionFor(service: URL, environmentId: string): EnvironmentConnection {
  const id = channelKey(service, environmentId);
  let target = connections.get(id);
  if (
    !target ||
    (target.lifetime.aborted && !mobileAccess.isClosed({ origin: service.origin, environmentId }))
  ) {
    target = makeTarget(service, environmentId, false, targetDeps);
    connections.set(id, target);
  }
  if (!targets.has(id) && !target.lifetime.aborted) targets.set(id, target);
  return target.connection;
}

async function verifyRestored(target: Target, signal: AbortSignal, allowEnrollment = false) {
  const { service, environmentId, connection } = target;
  const active = AbortSignal.any([signal, target.lifetime]);
  const ping = () => manager.ping(connection.id, active);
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
      return connection.join(active).catch((outcome: unknown) => {
        // A pending request shows that the computer no longer refuses this phone. The reopened
        // connection asks again and shows its Verification code.
        if (!(outcome instanceof ApprovalPending)) throw outcome;
      });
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
  const reopened = relayConnectionFor(service, environmentId);
  const next = targets.get(reopened.id);
  // A phone that is already trusted again needs no second grant.
  if (next) next.trusted = target.trusted;
  return reopened;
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
  const target = makeTarget(service, environmentId, true, targetDeps);
  manager.disconnect(current.id);
  targets.set(current.id, target);
  target.restoration = verifyRestored(target, signal, true);
  const reopened = await target.restoration;
  // Closing access also cleared the foreground computer. Only the foreground computer may ask for
  // approval, so the one that the user reconnects becomes it again.
  selectMobileComputer(service, environmentId);
  return reopened;
}

/** Emitted only when the phone can open the target Computer over an admitted Access session. */
export interface PhoneConnectionComplete {
  readonly serviceOrigin: string;
  readonly environmentId: string;
  dispose(): void;
  verify(signal: AbortSignal): Promise<void>;
  promote(): Promise<void>;
}

/** Redeem one Add-device code, using only the environment identity verified from its QR code. */
export async function redeemAddDeviceCode(
  service: URL,
  environmentId: string,
  pin: string,
  redemption: AddDeviceCodeRedemption,
  signal: AbortSignal,
  options?: PhoneConnectionOptions,
): Promise<PhoneConnectionComplete> {
  const id = channelKey(service, environmentId);
  const lifetime = new AbortController();
  const active = AbortSignal.any([signal, lifetime.signal]);
  const bearer = options?.bearer ?? (await readBearer(service));
  if (!bearer) throw new AccountSessionExpired();
  const target: RelayTarget = {
    service,
    environmentId,
    pin,
    addDeviceCode: redemption,
    attempt: { ...options, bearer },
    lifetime: lifetime.signal,
    enroll: false,
    trusted: false,
  };
  const connect = createMobileConnector(new Map([[id, target]]), new Set());
  let connected: ConnectedChannel | undefined;
  const dispose = () => {
    lifetime.abort();
    connected?.session.close();
  };
  async function confirmAccess(verifySignal: AbortSignal) {
    const verification = AbortSignal.any([active, verifySignal]);
    verification.throwIfAborted();
    const session = connected?.session;
    if (!session) throw new EnvironmentError(503, "channel_unavailable");
    const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
    try {
      await listTrustedDevices(rpc, verification);
    } finally {
      rpc.dispose();
    }
    verification.throwIfAborted();
  }

  try {
    connected = await connect(id, undefined, active);
    await confirmAccess(active);
    const complete = {
      serviceOrigin: service.origin,
      environmentId,
      dispose,
      verify: confirmAccess,
      async promote() {
        active.throwIfAborted();
        await authorizeMobileEnvironment({ origin: service.origin, environmentId });
      },
    };
    if (!options) {
      await complete.promote();
      dispose();
    }
    return complete;
  } catch (error) {
    dispose();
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
  const release = manager.subscribe(key, environmentTopic, () => {});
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
