import {
  accessSessionKeeper,
  memorySessionStore,
  type AccessSessionStore,
  type AccessSessionKeeper,
  type AccessSessionLease,
} from "@sigo/access/client";
import type { DeviceProof } from "@sigo/access/contract";
import {
  assertEnvironmentCurrent,
  environmentProtocolSession,
  requestEnvironmentHello,
} from "@sigo/environment/client";
import { ENVIRONMENT_HELLO_PATH } from "@sigo/environment/contract";
import { remoteEnvironmentKey } from "@sigo/state";
import {
  FINISHED_TERMINAL_SCREEN_PATH,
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
import ky, { HTTPError, type KyInstance } from "ky";

import { pageOrigin } from "../account/page-location.ts";
import { readDesktopBridge } from "../desktop/desktop-workbench.ts";
import {
  authorizeWebEnvironment,
  canUseWebLease,
  clearWebEnvironment,
  getWebAccessLease,
  webAccess,
  type WebAccessLease,
} from "../security/access-scopes.ts";
import { getOrCreateDeviceKey, loadDeviceKey } from "./device-key.ts";
import { proveDevice } from "./device-proof.ts";
import { localEnvironmentProtocol, webEnvironmentHello } from "./protocol-session.ts";
import type { RelayFetchSession } from "./relay-api.ts";
import {
  clearWaitingApproval,
  joinRemoteEnvironment,
  remoteRefusal,
  RemoteAccessRefused,
  type WaitingApproval,
} from "./remote-access.ts";
import {
  relaySessionStore,
  remoteConnection,
  type RelayAccount,
  type RemoteConnection,
} from "./remote-connection.ts";

/**
 * Target computer to open in the workbench and how to connect to it (ADR-0014):
 * - `local`: local computer, connecting to the local Host daemon via same-origin `/api` as the Local owner
 *   without device proof. The local browser sends cookies directly over loopback; same-origin requests
 *   from the desktop window are forwarded to Host daemon over the workbench protocol (`sigo-local://`);
 * - `relay`: via the selected Service's Relay as a Trusted device; account credentials are provided by
 *   `account` (the browser requests the account Service directly; desktop delegates via the main process, SIGO-167).
 * Derived from route params and router context rather than reading constants from the address bar.
 */
export type EnvironmentTarget =
  | { readonly via: "local"; readonly environmentId: string }
  | {
      readonly via: "relay";
      readonly service: URL;
      readonly environmentId: string;
      readonly account: RelayAccount;
    };

/**
 * AccessSession of a computer opened via Relay (shared with mobile through `accessSessionKeeper`): the session
 * lives in this tab, proof-bearing requests pin it with a lease, and joins coalesce (SIGO-306).
 */
export interface RelaySession {
  readonly keeper: AccessSessionKeeper<WaitingApproval | undefined>;
  /** Environment API whose requests all carry the lease's session. */
  api(lease: AccessSessionLease): KyInstance;
}

/** Environment client for a computer and its Relay connection material; shared per target (session and tunnel material are cached by target). */
export interface EnvironmentClient {
  readonly target: EnvironmentTarget;
  /** Requests on the current session; proof-bearing requests go through `leaseSession` instead. */
  readonly api: KyInstance;
  /** Environment public key and JWT provided by the account when connecting via Relay; undefined for local. */
  readonly connection: RemoteConnection | undefined;
  /** Relay AccessSession; undefined for local (the Local owner cookie needs no lease). */
  readonly session: RelaySession | undefined;
  /** Scope of the device key in IndexedDB: different Services and Environments see different device public keys. */
  readonly keyScope: string;
  readonly access?: WebAccessLease | undefined;
  readonly resetProtocol?: () => void;
}

/** Browser fetch via Relay: opens an end-to-end encrypted tunnel for each `/api/*` request (lazy-loads relay-api). */
function relayFetch(
  remote: { service: URL; environmentId: string },
  connection: RemoteConnection,
  session: RelayFetchSession,
): typeof fetch {
  const transport = import("./relay-api.ts").then(({ createRelayFetch }) =>
    createRelayFetch(remote, connection, session),
  );
  return async (input, init) => (await transport)(input, init);
}

/** Target identity: the same Environment on the same Service shares one client and session. */
export function environmentKey(target: EnvironmentTarget): string {
  if (target.via === "local") return `local:${target.environmentId}`;
  return remoteEnvironmentKey({
    origin: target.service.origin,
    environmentId: target.environmentId,
  });
}

function createClient(
  target: EnvironmentTarget,
  verification?: { readonly signal: AbortSignal; readonly store: AccessSessionStore },
): EnvironmentClient {
  // Local: same-origin `/api` (browser attaches cookies automatically; desktop forwards via workbench protocol); no device key needed.
  if (target.via === "local")
    return {
      target,
      api: ky.create({
        retry: 0,
        async fetch(input, init) {
          const request = new Request(input, init);
          if (readDesktopBridge()) {
            const response = await fetch(request);
            await assertEnvironmentCurrent(response);
            return response;
          }
          await localEnvironmentProtocol.ready(request.signal);
          try {
            return await fetch(request);
          } catch (error) {
            if (!request.signal.aborted) localEnvironmentProtocol.reset();
            throw error;
          }
        },
      }),
      connection: undefined,
      session: undefined,
      keyScope: "local",
      resetProtocol: () => localEnvironmentProtocol.reset(),
    };
  const access = verification
    ? undefined
    : getWebAccessLease({
        origin: target.service.origin,
        environmentId: target.environmentId,
      });
  const lifetime = verification?.signal ?? access?.signal;
  if (!lifetime) throw new Error("Missing remote access scope.");
  const connection = remoteConnection(target, target.account, lifetime);
  const keyScope = `device:${target.service.origin}:${target.environmentId}`;
  const keeper = accessSessionKeeper<WaitingApproval | undefined>({
    store: verification?.store ?? relaySessionStore(target),
    join: async (signal) => {
      const active = AbortSignal.any([signal, lifetime]);
      active.throwIfAborted();
      return joinRemoteEnvironment(client, await getOrCreateDeviceKey(keyScope), active);
    },
  });
  const helloFetch = relayFetch(target, connection, { read: keeper.current, accept() {} });
  const protocol = environmentProtocolSession(
    webEnvironmentHello,
    (hello, signal) =>
      requestEnvironmentHello(
        helloFetch,
        new URL(ENVIRONMENT_HELLO_PATH, pageOrigin()),
        hello,
        signal,
      ),
    lifetime,
  );
  const api = (read: () => string | null) => {
    const fetchRelay = relayFetch(target, connection, {
      read,
      accept(session) {
        if (!lifetime.aborted && (!access || canUseWebLease(access))) keeper.accept(session);
      },
    });
    return ky.create({
      retry: 0,
      fetch: async (input, init) => {
        const request = new Request(input, init);
        const signal = AbortSignal.any([request.signal, lifetime]);
        const assertActive = () => {
          signal.throwIfAborted();
          if (access && !canUseWebLease(access))
            throw new DOMException("Access scope is closed.", "AbortError");
        };
        assertActive();
        await protocol.ready(signal);
        const response = await fetchRelay(request, { signal }).catch((error: unknown) => {
          if (!signal.aborted) protocol.reset();
          throw error;
        });
        if (response.status === 503) protocol.reset();
        if (access && response.status === 403) {
          const body: unknown = await response
            .clone()
            .json()
            .catch(() => undefined);
          assertActive();
          if (
            body &&
            typeof body === "object" &&
            "error" in body &&
            (body.error === "device_revoked" || body.error === "access_revoked")
          ) {
            const refusal = new RemoteAccessRefused("device_revoked");
            void clearWebEnvironment(access, refusal);
            throw refusal;
          }
        }
        assertActive();
        return response;
      },
    });
  };
  const client: EnvironmentClient = {
    target,
    api: api(keeper.current),
    connection,
    session: { keeper, api: ({ session }) => api(() => session) },
    keyScope,
    access,
    resetProtocol: () => protocol.reset(),
  };
  if (access && !access.signal.aborted)
    webAccess.track(access, () => {
      keeper.accept(null);
      clearWaitingApproval(target);
    });
  return client;
}

const clients = new Map<string, EnvironmentClient>();

/** Environment client for a computer; preserved across in-app navigation between computers without a full page reload. */
export function environmentClient(target: EnvironmentTarget): EnvironmentClient {
  const key = environmentKey(target);
  let client = clients.get(key);
  if (!client || (client.access?.signal.aborted && !webAccess.isClosed(client.access.scope))) {
    client = createClient(target);
    clients.set(key, client);
  }
  return client;
}

/** A direct, user-initiated reconnect verifies trust before replacing a fenced connection. */
export async function reconnectRemoteEnvironment(
  client: EnvironmentClient,
): Promise<EnvironmentClient> {
  if (client.target.via !== "relay" || !client.access?.signal.aborted) {
    await joinSession(client);
    return client;
  }
  const { scope } = client.access;
  const serviceAccess = getWebAccessLease({ origin: scope.origin, environmentId: "" });
  if (!canUseWebLease(serviceAccess)) throw new Error("Account session required.");
  const store = memorySessionStore();
  const verification = createClient(client.target, { signal: serviceAccess.signal, store });
  if (await joinSession(verification)) throw new Error("Computer approval required.");
  serviceAccess.signal.throwIfAborted();
  await authorizeWebEnvironment(scope);
  serviceAccess.signal.throwIfAborted();
  const next = environmentClient(client.target);
  next.session?.keeper.accept(store.read());
  return next;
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
 * Resolves a computer's client when grouping by computer in the sidebar: local uses same-origin `/api`
 * (shared between desktop and local browser), while other computers under the account use the web Relay
 * client (ADR-0014, shared between desktop and local browser). Hosted web opens one computer per page (the main one).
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

/** One session for a proof-bearing request: fetch the challenge and present the proof through `api`. */
export interface EnvironmentLease {
  readonly client: EnvironmentClient;
  readonly api: KyInstance;
  /** Pinned Relay session; undefined for local. */
  readonly session: AccessSessionLease | undefined;
}

/** Pin the computer's current session (local requests need no pinning and use the client's API). */
export function leaseSession(client: EnvironmentClient): EnvironmentLease {
  if (!client.session) return { client, api: client.api, session: undefined };
  const session = client.session.keeper.lease();
  return { client, api: client.session.api(session), session };
}

/**
 * Join the computer via Relay (coalesced with concurrent joins). `stale` is the lease a rejected request used: when
 * another join has already replaced that session, this returns without joining. Returns this device's verification
 * code when the computer requires approval.
 */
export async function joinSession(
  client: EnvironmentClient,
  signal: AbortSignal = new AbortController().signal,
  stale?: EnvironmentLease,
): Promise<WaitingApproval | undefined> {
  if (!client.session) throw new Error("Missing remote environment connection.");
  const active = client.access ? AbortSignal.any([signal, client.access.signal]) : signal;
  active.throwIfAborted();
  try {
    return await client.session.keeper.join(active, stale?.session);
  } catch (error) {
    if (client.access && remoteRefusal(error)) void clearWebEnvironment(client.access, error);
    throw error;
  }
}

function isUnauthorized(error: unknown) {
  return error instanceof HTTPError && error.response.status === 401;
}

export interface WorkbenchProof {
  /** Key-possession proof; empty for the Local owner. */
  readonly proof: DeviceProof | Record<string, never>;
  /** Session the challenge was issued on: send the proof-bearing request through `lease.api`. */
  readonly lease: EnvironmentLease;
}

/**
 * Key-possession proof for workbench requests: not needed for Local owner; signed via Relay with this device's key on
 * the target Environment, on one session lease. With `join`, a missing session (challenge 401, e.g. on cold start) joins
 * once, coalesced with any concurrent join, and retries on a fresh lease; callers that must not reconnect on their
 * own (signed out) leave it off.
 */
export async function workbenchProof(
  client: EnvironmentClient,
  purpose:
    | "directory"
    | "layout-read"
    | "layout-edit"
    | "observe"
    | "inbox"
    | "bots"
    | "operation-approval",
  signal?: AbortSignal,
  options: { readonly join?: boolean } = {},
): Promise<WorkbenchProof> {
  const lease = leaseSession(client);
  if (client.target.via !== "relay") return { proof: {}, lease };
  const key = await loadDeviceKey(client.keyScope);
  if (!key) throw new Error("Missing device key.");
  try {
    return { proof: await proveDevice(lease, purpose, key, signal), lease };
  } catch (error) {
    if (!options.join || !isUnauthorized(error)) throw error;
    // Waiting for approval: no session to retry on; the caller sees the original 401.
    if (await joinSession(client, signal, lease)) throw error;
  }
  const renewed = leaseSession(client);
  return { proof: await proveDevice(renewed, purpose, key, signal), lease: renewed };
}

/** Reruns an exited program: the Environment starts a new terminal and updates the layout pane to display it, returning the new terminal address. */
export async function rerunTerminal(
  client: EnvironmentClient,
  reference: TerminalReference,
  signal?: AbortSignal,
) {
  const { proof, lease } = await workbenchProof(client, "layout-edit", signal);
  const reply = await lease.api
    .post("/api/terminal/rerun", { json: { ...proof, reference }, ...(signal && { signal }) })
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
  const { proof, lease } = await workbenchProof(client, "layout-edit", signal);
  const reply = await lease.api
    .post(SCRATCH_SUMMON_PATH, { json: { ...proof, target }, ...(signal && { signal }) })
    .json();
  return scratchSummonReceiptSchema.parse(reply);
}

/** Remove an exited Scratch terminal from core (`terminal.kill` + `terminal.rm`). */
export async function removeScratch(
  client: EnvironmentClient,
  reference: TerminalReference,
  signal?: AbortSignal,
): Promise<void> {
  const { proof, lease } = await workbenchProof(client, "layout-edit", signal);
  const reply = await lease.api
    .post(SCRATCH_REMOVE_PATH, { json: { ...proof, reference }, ...(signal && { signal }) })
    .json();
  scratchRemoveReceiptSchema.parse(reply);
}

export async function finishedTerminalScreen(
  client: EnvironmentClient,
  reference: TerminalReference,
  signal: AbortSignal,
): Promise<string | null> {
  const { proof, lease } = await workbenchProof(client, "observe", signal);
  const reply = await lease.api.post(FINISHED_TERMINAL_SCREEN_PATH, {
    json: { ...proof, reference },
    signal,
    throwHttpErrors: (status) => status !== 404,
  });
  if (reply.status === 404) return null;
  return finishedTerminalScreenSchema.parse(await reply.json()).text;
}
