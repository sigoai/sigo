import {
  assertEnvironmentCurrent,
  EnvironmentHelloRefused,
  environmentProtocolSession,
  EnvironmentUpdateRequired,
  requestEnvironmentHello,
} from "@sigo/environment/client";
import {
  ENVIRONMENT_HELLO_PATH,
  ENVIRONMENT_STREAM_PATH,
  environmentHello,
} from "@sigo/environment/contract";
import type { PrewarmIntent } from "@sigo/relay/channel-client";
import { remoteEnvironmentKey } from "@sigo/state";
import {
  FINISHED_TERMINAL_SCREEN_PATH,
  INBOX_DISPLAY_SUBSCRIPTION_PATH,
  finishedTerminalScreenSchema,
  SCRATCH_REMOVE_PATH,
  SCRATCH_SUMMON_PATH,
  scratchRemoveReceiptSchema,
  scratchSummonReceiptSchema,
  terminalRerunReceiptSchema,
  type ScratchSummonReceipt,
  type ScratchSummonTarget,
  type TerminalReference,
} from "@sigo/terminals/contract";
import ky, { type KyInstance } from "ky";

import { version } from "../../../package.json";
import { pageHrefOr, pageOrigin } from "../account/page-location.ts";
import { readDesktopBridge } from "../desktop/desktop-workbench.ts";
import { requestDesktopSecureChannel } from "../desktop/secure-channel-link.ts";
import {
  authorizeWebEnvironment,
  canUseWebLease,
  clearWebEnvironment,
  getWebAccessLease,
  webAccess,
  type WebAccessLease,
} from "../security/access-scopes.ts";
import { channelAccountId, LocalOwnerRequired } from "./channel-port.ts";
import {
  attachWebChannel,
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
  readonly api: KyInstance;
  readonly connection: RemoteConnection | undefined;
  readonly access?: WebAccessLease | undefined;
  channel(): Promise<WebChannelAttachment>;
  prewarm?(intent: PrewarmIntent): void;
  retainRoute?(): () => void;
  readonly topic?: WebChannelAttachment["topic"];
}

export function environmentKey(target: EnvironmentTarget): string {
  if (target.via === "local") return `local:${target.environmentId}`;
  return remoteEnvironmentKey({
    origin: target.service.origin,
    environmentId: target.environmentId,
  });
}

const METADATA_PATHS: ReadonlySet<string> = new Set([
  ENVIRONMENT_STREAM_PATH,
  INBOX_DISPLAY_SUBSCRIPTION_PATH,
  "/api/layout/watch",
  "/api/bots/stream",
]);

const localProtocol = environmentProtocolSession(
  environmentHello(import.meta.env.VITE_SIGO_RELEASE_SHA || version),
  (hello, signal) =>
    requestEnvironmentHello(fetch, new URL(ENVIRONMENT_HELLO_PATH, pageOrigin()), hello, signal),
);

function createClient(target: EnvironmentTarget, verification?: AbortSignal): EnvironmentClient {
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
  let routeReferences = 0;
  const available = new Set<(next: WebChannelAttachment) => void>();

  function assertAccess() {
    lifetime?.throwIfAborted();
    if (access && !canUseWebLease(access))
      throw new DOMException("Access scope is closed.", "AbortError");
  }

  async function attach(warm?: PrewarmIntent): Promise<WebChannelAttachment> {
    assertAccess();
    const desktop = readDesktopBridge();
    if (target.via === "local") {
      if (desktop && !desktop.secureChannel) throw new EnvironmentUpdateRequired("update_client");
      if (!desktop) {
        try {
          await localProtocol.ready();
        } catch (error) {
          if (error instanceof EnvironmentHelloRefused && error.status === 403)
            throw new LocalOwnerRequired();
          throw error;
        }
      }
      const url = new URL(pageHrefOr(pageOrigin()));
      return attachWebChannel(
        {
          type: "local",
          environmentId: target.environmentId,
          origin: `${url.protocol}//${url.host}`,
          desktop: !!desktop,
        },
        {
          ...(desktop && {
            readLocalCarrier: (signal) => requestDesktopSecureChannel(desktop, signal),
          }),
        },
        !!desktop,
      );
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
        readGrant: (key, signal) =>
          connection.grant(key, lifetime ? AbortSignal.any([lifetime, signal]) : signal),
        ...(access && {
          onRevoked: () =>
            void clearWebEnvironment(access, new RemoteAccessRefused("device_revoked")),
        }),
      },
      !!desktop,
      warm,
    );
  }

  function acquire(warm?: PrewarmIntent) {
    assertAccess();
    attachment ??= attach(warm)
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
    const next = await acquire();
    if (foreground) next.demand?.("current");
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
    return new Promise<WebChannelAttachment>((resolve, reject) => {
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

  return {
    target,
    access,
    connection,
    channel,
    prewarm,
    retainRoute() {
      routeReferences++;
      foreground = true;
      if (attached) attached.demand?.("current");
      else if (available.size) void channel().catch(() => undefined);
      return () => {
        if (--routeReferences) return;
        foreground = false;
        if (target.via === "relay") attached?.demand?.("recent");
      };
    },
    async *topic(topic, signal, seed) {
      const attachment =
        target.via === "relay" && !foreground
          ? await backgroundAttachment(signal)
          : await channel();
      yield* attachment.topic(topic, signal, seed);
    },
    api: ky.create({
      retry: 0,
      async fetch(input, init) {
        const request = new Request(input, init);
        const signal = lifetime ? AbortSignal.any([request.signal, lifetime]) : request.signal;
        signal.throwIfAborted();
        const { pathname, protocol, host, search } = new URL(request.url);
        const page = new URL(pageHrefOr(request.url));
        if (
          protocol !== page.protocol ||
          host !== page.host ||
          request.method !== "POST" ||
          search ||
          !pathname.startsWith("/api/")
        )
          throw new Error("Invalid Environment request.");
        const body: unknown = request.body ? await request.json() : {};
        signal.throwIfAborted();
        try {
          const stream = await channel();
          signal.throwIfAborted();
          assertAccess();
          const response = await stream.fetch(
            pathname,
            body,
            METADATA_PATHS.has(pathname) ? "metadata" : "control",
            signal,
          );
          await assertEnvironmentCurrent(response);
          try {
            assertAccess();
          } catch (error) {
            await response.body?.cancel();
            throw error;
          }
          return response;
        } catch (error) {
          if (access && error instanceof RemoteAccessRefused && error.reason === "device_revoked")
            void clearWebEnvironment(access, error);
          throw error;
        }
      },
    }),
  };
}

const clients = new Map<string, EnvironmentClient>();

/** Reuse the page's attachment while its Account scope is open. */
export function environmentClient(target: EnvironmentTarget): EnvironmentClient {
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
      await verification.api.post("/api/terminals", { signal, timeout: false }).json();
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

/** Workbench context required to resolve clients for other computers (satisfied by `Workbench`). */
export interface ComputerScope {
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
 * Resolves a computer's client when grouping by computer in the sidebar: local uses the Local owner channel
 * (shared between desktop and local browser), while other computers under the account use the Secure channel via Relay (ADR-0014, shared between desktop and local browser). Hosted web opens one computer per page (the main one).
 */
export function computerClient(scope: ComputerScope, environmentId: string): EnvironmentClient {
  const current = scope.client;
  if (environmentId === current.target.environmentId) return current;
  if (environmentId === scope.localEnvironmentId)
    return environmentClient({ via: "local", environmentId });
  if (scope.localEnvironmentId !== undefined && scope.service && scope.relayAccount)
    return environmentClient({
      via: "relay",
      service: scope.service,
      environmentId,
      account: scope.relayAccount,
    });
  return current;
}

/** Reruns an exited program: the Environment starts a new terminal and updates the layout pane to display it, returning the new terminal address. */
export async function rerunTerminal(
  client: EnvironmentClient,
  reference: TerminalReference,
  signal?: AbortSignal,
) {
  const reply = await client.api
    .post("/api/terminal/rerun", { json: { reference }, ...(signal && { signal }) })
    .json();
  return terminalRerunReceiptSchema.parse(reply).address;
}

/** Summon or reuse the per-root Scratch terminal for the focused terminal, File pane, or Space. */
export async function summonScratch(
  client: EnvironmentClient,
  targetOrReference: ScratchSummonTarget | TerminalReference,
  signal?: AbortSignal,
): Promise<ScratchSummonReceipt> {
  const target: ScratchSummonTarget =
    "kind" in targetOrReference
      ? targetOrReference
      : { kind: "terminal", reference: targetOrReference };
  const reply = await client.api
    .post(SCRATCH_SUMMON_PATH, { json: { target }, ...(signal && { signal }) })
    .json();
  return scratchSummonReceiptSchema.parse(reply);
}

/** Remove an exited Scratch terminal from core (`terminal.kill` + `terminal.rm`). */
export async function removeScratch(
  client: EnvironmentClient,
  reference: TerminalReference,
  signal?: AbortSignal,
): Promise<void> {
  const reply = await client.api
    .post(SCRATCH_REMOVE_PATH, { json: { reference }, ...(signal && { signal }) })
    .json();
  scratchRemoveReceiptSchema.parse(reply);
}

export async function finishedTerminalScreen(
  client: EnvironmentClient,
  reference: TerminalReference,
  signal: AbortSignal,
): Promise<string | null> {
  const reply = await client.api.post(FINISHED_TERMINAL_SCREEN_PATH, {
    json: { reference },
    signal,
    throwHttpErrors: (status) => status !== 404,
  });
  if (reply.status === 404) return null;
  return finishedTerminalScreenSchema.parse(await reply.json()).text;
}
