import {
  createDaemonRpcSession,
  type DaemonRpcClient,
  type DaemonRpcSession,
} from "@sigo/daemon-protocol";
import {
  endDeviceTrust,
  EnvironmentUpdateRequired,
  readEnvironmentDirectory,
} from "@sigo/environment/client";
import type { PrewarmIntent } from "@sigo/relay/channel-client";
import { remoteEnvironmentKey } from "@sigo/state";

import {
  createDesktopCarrierEnvironmentClient,
  getActiveDesktopHost,
} from "../desktop-host/carrier-opener.ts";
import { readDesktopHost, type DesktopHost } from "../desktop-host/desktop-host.ts";
import {
  authorizeWebEnvironment,
  canUseWebLease,
  clearWebEnvironment,
  getWebAccessLease,
  webAccess,
  type WebAccessLease,
} from "../security/access-scopes.ts";
import { channelAccountId, type ChannelDemand } from "./channel-port.ts";
import {
  attachWebChannel,
  isWebGateError,
  WebApprovalPending,
  type WebChannelAttachment,
} from "./channel-worker-bridge.ts";
import {
  EnvironmentNotInAccountError,
  remoteConnection,
  type RelayAccount,
  type RemoteConnection,
} from "./remote-connection.ts";
import { RemoteAccessRefused } from "./remote-refusal.ts";

/** Computer and account authority selected by the router. */
export type EnvironmentTarget =
  | { readonly via: "local"; readonly environmentId: string }
  | {
      readonly via: "relay";
      readonly service: URL;
      readonly environmentId: string;
      readonly account: RelayAccount;
    };

export interface EnvironmentClient {
  readonly target: EnvironmentTarget;
  /** Typed RPC over the shared Environment channel, attached on first use. */
  readonly rpc: DaemonRpcClient;
  readonly connection: RemoteConnection | undefined;
  readonly access?: WebAccessLease | undefined;
  /** Channel for a call. It asks for approval only while `retainRoute` holds the computer in front. */
  channel(): Promise<WebChannelAttachment>;
  /** Channel for background subscriptions that may share the bounded prewarm budget without taking foreground. */
  backgroundChannel?(signal: AbortSignal): Promise<WebChannelAttachment>;
  prewarm?(intent: PrewarmIntent): void;
  /** A person has this computer in front until the returned release: only then may it ask for approval. */
  retainRoute?(): () => void;
  /** Keeps the channel for a series of calls until the returned release, without asking for approval. */
  retainCalls?(): () => void;
  readonly topic: WebChannelAttachment["topic"];
}

export function environmentKey(target: EnvironmentTarget): string {
  if (target.via === "local") return `local:${target.environmentId}`;
  return remoteEnvironmentKey({
    origin: target.service.origin,
    environmentId: target.environmentId,
  });
}

function createClient(
  target: EnvironmentTarget,
  verification?: AbortSignal,
  /** Called instead of enrolling when the computer does not trust this browser. */
  untrusted?: () => void,
): EnvironmentClient {
  const access =
    target.via === "relay" && !verification
      ? getWebAccessLease({ origin: target.service.origin, environmentId: target.environmentId })
      : undefined;
  const lifetime = verification ?? access?.signal;
  const connection =
    target.via === "relay" ? remoteConnection(target, target.account, lifetime) : undefined;
  let attachment: Promise<WebChannelAttachment> | undefined;
  let attached: WebChannelAttachment | undefined;
  let foreground = false;
  let routes = 0;
  let calls = 0;
  let session: DaemonRpcSession | undefined;
  const available = new Set<(next: WebChannelAttachment) => void>();

  function assertAccess() {
    lifetime?.throwIfAborted();
    if (access && !canUseWebLease(access))
      throw new DOMException("Access scope is closed.", "AbortError");
  }

  /** A verification client exists because the person pressed Reconnect or signs out. */
  function wanted(): ChannelDemand {
    return routes > 0 || verification ? "current" : "call";
  }

  async function attach(demand: ChannelDemand): Promise<WebChannelAttachment> {
    assertAccess();
    if (target.via === "local") {
      throw new EnvironmentUpdateRequired("update_client");
    }
    if (!connection) throw new Error("Missing Account connection.");
    const [environment, token] = await Promise.all([
      connection.environment(),
      connection.credential(),
    ]);
    assertAccess();
    const accountId = channelAccountId(token, target.service.origin);
    if (!accountId) throw new RemoteAccessRefused("not_in_account");
    let firstAttempt = true;
    return attachWebChannel(
      {
        service: target.service.origin,
        environmentId: target.environmentId,
        identityPin: environment.publicKey,
        certificate: environment.channelKeyCertificate,
        label: connection.label(),
        accountId,
      },
      {
        async readCredential(signal) {
          const active = lifetime ? AbortSignal.any([lifetime, signal]) : signal;
          const directory = firstAttempt
            ? connection.environment()
            : connection.refreshEnvironment();
          firstAttempt = false;
          const [relay, credential, current] = await Promise.all([
            connection.relay(),
            connection.credential(),
            directory,
          ]).catch((error: unknown) => {
            if (error instanceof EnvironmentNotInAccountError)
              throw new RemoteAccessRefused("not_in_account");
            throw error;
          });
          active.throwIfAborted();
          if (current.publicKey !== environment.publicKey)
            throw new Error("The Environment identity changed.");
          return {
            relay: relay.origin,
            token: credential,
            online: current.online,
            certificate: current.channelKeyCertificate,
          };
        },
        readGrant(key, signal) {
          if (untrusted) {
            untrusted();
            return Promise.reject(new Error("Signing out never enrolls this browser."));
          }
          return connection.grant(key, lifetime ? AbortSignal.any([lifetime, signal]) : signal);
        },
        ...(access && {
          onRevoked: () =>
            void clearWebEnvironment(access, new RemoteAccessRefused("device_revoked")),
        }),
      },
      false,
      demand,
    );
  }

  function acquire(demand: ChannelDemand) {
    assertAccess();
    attachment ??= attach(demand)
      .then((next) => {
        if (lifetime?.aborted) {
          next.detach();
          lifetime.throwIfAborted();
        }
        attached = next;
        for (const inform of available) inform(next);
        return next;
      })
      .catch((error: unknown) => {
        attachment = undefined;
        throw error;
      });
    return attachment;
  }

  async function channel() {
    foreground = true;
    const next = await acquire(wanted());
    if (foreground) next.demand?.(wanted());
    return next;
  }

  function prewarm(intent: PrewarmIntent) {
    if (target.via !== "relay" || foreground || lifetime?.aborted) return;
    void Promise.resolve()
      .then(() => {
        if (!foreground)
          return acquire(intent).then((next) => {
            if (!foreground) next.demand?.(intent);
          });
      })
      .catch(() => undefined);
  }

  async function backgroundAttachment(signal: AbortSignal) {
    const active = lifetime ? AbortSignal.any([signal, lifetime]) : signal;
    active.throwIfAborted();
    if (attached) return attached;
    const ready = new Promise<WebChannelAttachment>((resolve, reject) => {
      const abort = () => {
        available.delete(ready);
        reject(active.reason);
      };
      const ready = (next: WebChannelAttachment) => {
        available.delete(ready);
        active.removeEventListener("abort", abort);
        resolve(next);
      };
      available.add(ready);
      active.addEventListener("abort", abort, { once: true });
    });
    if (target.via === "relay" && !foreground) prewarm("recent");
    return ready;
  }

  if (access && !access.signal.aborted) {
    const unwatch = webAccess.listen((scope) => {
      if (!access.signal.aborted || scope.origin !== access.scope.origin) return;
      if (scope.kind === "environment" && scope.environmentId !== access.scope.environmentId)
        return;
      unwatch();
      if (scope.kind === "service" || access.signal.reason instanceof RemoteAccessRefused)
        attached?.retire();
      else attached?.detach();
    });
  }

  function forgetRevokedAccess(error: unknown) {
    if (access && error instanceof RemoteAccessRefused && error.reason === "device_revoked")
      void clearWebEnvironment(access, error);
  }

  const rpcSession = createDaemonRpcSession({
    async open(options) {
      try {
        const attachment = await channel();
        assertAccess();
        session ??= attachment.protoSession();
        return session.openStream(options);
      } catch (error) {
        forgetRevokedAccess(error);
        throw error;
      }
    },
    isGateError: isWebGateError,
    ...(lifetime && { signal: lifetime }),
  });

  function raise() {
    foreground = true;
    if (attached) attached.demand?.(wanted());
    else if (available.size) void channel().catch(() => undefined);
  }

  function lower() {
    foreground = routes + calls > 0;
    if (target.via === "relay") attached?.demand?.(foreground ? wanted() : "recent");
  }

  async function backgroundChannel(signal: AbortSignal) {
    if (target.via === "relay" && !foreground) return backgroundAttachment(signal);
    return channel();
  }

  return {
    target,
    access,
    connection,
    rpc: rpcSession.rpc,
    channel,
    backgroundChannel,
    prewarm,
    retainRoute() {
      routes++;
      raise();
      return () => {
        routes--;
        lower();
      };
    },
    retainCalls() {
      calls++;
      raise();
      return () => {
        calls--;
        lower();
      };
    },
    async *topic(topic, signal, seed) {
      const attachment =
        target.via === "relay" && !foreground
          ? await backgroundAttachment(signal)
          : await channel();
      yield* attachment.topic(topic, signal, seed);
    },
  };
}

const clients = new Map<string, EnvironmentClient>();
const desktopCarrierClients = new WeakMap<DesktopHost, Map<string, EnvironmentClient>>();

/** Reuse the page's attachment while its Account scope is open. */
export function environmentClient(target: EnvironmentTarget): EnvironmentClient {
  const desktopHost = getActiveDesktopHost() ?? readDesktopHost();
  if (desktopHost) {
    let byKey = desktopCarrierClients.get(desktopHost);
    if (!byKey) {
      byKey = new Map();
      desktopCarrierClients.set(desktopHost, byKey);
    }
    const key = environmentKey(target);
    let client = byKey.get(key);
    if (!client) {
      client = createDesktopCarrierEnvironmentClient(desktopHost, target);
      byKey.set(key, client);
    }
    return client;
  }
  const key = environmentKey(target);
  let client = clients.get(key);
  if (!client || (client.access?.signal.aborted && !webAccess.isClosed(client.access.scope))) {
    client = createClient(target);
    clients.set(key, client);
  }
  return client;
}

/** Verify a user-initiated reconnect before reopening a fenced Environment. */
export async function reconnectRemoteEnvironment(
  client: EnvironmentClient,
): Promise<EnvironmentClient> {
  const deadline = AbortSignal.timeout(25_000);
  if (client.target.via !== "relay" || !client.access?.signal.aborted) {
    const channel = await client.channel();
    channel.probe();
    return client;
  }
  const { scope } = client.access;
  const serviceAccess = getWebAccessLease({ origin: scope.origin, environmentId: "" });
  if (!canUseWebLease(serviceAccess)) throw new Error("Account session required.");
  const signal = AbortSignal.any([serviceAccess.signal, deadline]);
  const verification = createClient(client.target, signal);
  const channel = await verification.channel();
  let reusable = false;
  try {
    try {
      await readEnvironmentDirectory(verification.rpc, {}, signal);
    } catch (error) {
      // The pinned Host can return a fresh pending request after the owner restores this device.
      // The next attachment joins the same pending channel and presents its verification code.
      if (!(error instanceof WebApprovalPending)) throw error;
    }
    signal.throwIfAborted();
    await authorizeWebEnvironment(scope);
    signal.throwIfAborted();
    // Keep foreground demand on the pending channel while replacing the verification attachment.
    const next = environmentClient(client.target);
    await next.channel();
    signal.throwIfAborted();
    reusable = true;
    return next;
  } finally {
    if (reusable) channel.detach();
    else channel.retire();
  }
}

/**
 * End this browser's trust on one computer while signing out. It uses its own attachment, so it also
 * works for a computer that this page already disconnected from.
 */
export async function endRemoteDeviceTrust(
  target: Extract<EnvironmentTarget, { via: "relay" }>,
  signal: AbortSignal,
): Promise<void> {
  let trusted = true;
  const client = createClient(target, signal, () => {
    trusted = false;
  });
  const channel = await client.channel();
  try {
    await endDeviceTrust(client.rpc, signal);
  } catch (error) {
    // Never approved, already revoked, or no longer on the account: there is no trust to end.
    if (!trusted || error instanceof WebApprovalPending || error instanceof RemoteAccessRefused)
      return;
    throw error;
  } finally {
    channel.retire();
  }
}

/** Workbench context required to resolve clients for other computers (satisfied by `Workbench`). */
export interface ComputerScope {
  /** Whether a native shell hosts this page; its Environment carrier reaches every computer. */
  readonly host: boolean;
  /** Client for the computer in the main pane. */
  readonly client: EnvironmentClient;
  /** Local Environment ID under a local environment connection. */
  readonly localEnvironmentId: string | undefined;
  /** Service used to open other computers via Relay: selected Service in browser, or configured account Service on desktop. */
  readonly service: URL | undefined;
  /** Source of account credentials when opening other computers via Relay; undefined if no Service is configured. */
  readonly relayAccount: RelayAccount | undefined;
}

/**
 * Resolves a computer's client when accessing another computer under the signed-in account:
 * the local computer uses the Local owner channel when available, while other computers under
 * the account use the Secure channel via Relay (ADR-0014). On Desktop the native carrier routes by
 * Environment ID, so no computer falls back to the current one.
 */
export function computerClient(scope: ComputerScope, environmentId: string): EnvironmentClient {
  const current = scope.client;
  if (environmentId === current.target.environmentId) return current;
  if (scope.host || environmentId === scope.localEnvironmentId)
    return environmentClient({ via: "local", environmentId });
  if (scope.service && scope.relayAccount)
    return environmentClient({
      via: "relay",
      service: scope.service,
      environmentId,
      account: scope.relayAccount,
    });
  return current;
}
