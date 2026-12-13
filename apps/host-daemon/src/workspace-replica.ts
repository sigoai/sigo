import { setTimeout as delay } from "node:timers/promises";

import { AccountApi } from "@sigo/accounts/client";
import { parsePersonalAccessToken } from "@sigo/accounts/contract";
import { loadAccountLink } from "@sigo/environment/server";
import { readRelayOrigin } from "@sigo/relay/contract";
import { WORKSPACES_PATH, workspaceListSchema, type Workspace } from "@sigo/workspaces/contract";
import { z } from "zod";

import type {
  WorkspaceReplicaMutation,
  WorkspaceReplicaReply,
  WorkspaceReplicaRequest,
} from "./workspace-replica-contract.ts";
import { startWorkspaceOutbox } from "./workspace-replica-sender.ts";
import { serveWorkspaceReplica } from "./workspace-replica-socket.ts";
import {
  openWorkspaceReplicaStore,
  workspaceScopeKey,
  type OpenReplicaStore,
  type WorkspaceReplicaScope,
} from "./workspace-replica-store.ts";
import {
  pullWorkspaceReplica,
  syncWorkspaceReplica,
  type WorkspacePullOutcome,
} from "./workspace-replica-sync.ts";

export { forgetStoppedWorkspaceReplica } from "./workspace-replica-store.ts";

export interface WorkspaceReplicaState {
  readonly activeScopes: number;
  readonly liveScopes: number;
  readonly liveStreams: number;
  readonly activeOutboxes: number;
}

export interface WorkspaceReplicaOptions {
  readonly openStore?: OpenReplicaStore;
  readonly readCredential: (
    service: URL,
  ) => Promise<
    { readonly bearer: string; readonly accountId: string; readonly receiptId: string } | undefined
  >;
  readonly idleTimeoutMs?: number;
  readonly refreshIntervalMs?: number;
  readonly serviceDeadlineMs?: number;
  readonly fetch?: typeof globalThis.fetch;
  readonly syncWorkspace?: typeof syncWorkspaceReplica;
  readonly pullWorkspace?: typeof pullWorkspaceReplica;
  readonly startOutbox?: typeof startWorkspaceOutbox;
  readonly onStateChange?: (state: WorkspaceReplicaState) => void;
}

type ReplicaError = Extract<WorkspaceReplicaReply, { type: "error" }>;
type ReplicaCredential = WorkspaceReplicaScope & { readonly bearer: string };
type CatalogRefreshOutcome =
  | { readonly status: "synced"; readonly workspaces: readonly Workspace[] }
  | { readonly status: "unauthorized" }
  | { readonly status: "offline" };

type LiveStream = {
  readonly controller: AbortController;
  caughtUp: boolean;
};

type LiveSession = {
  readonly controller: AbortController;
  readonly streams: Map<string, LiveStream>;
  catalogSynced: boolean;
  rosterRevision: number;
  refreshTimer: ReturnType<typeof setTimeout> | undefined;
  idleTimer: ReturnType<typeof setTimeout> | undefined;
};

type OutboxRunner = {
  readonly controller: AbortController;
  readonly sender: ReturnType<typeof startWorkspaceOutbox>;
};

type ActiveScope = {
  credential: ReplicaCredential;
  inFlight: number;
  live: LiveSession | undefined;
  outbox: OutboxRunner | undefined;
};

const defaultRefreshIntervalMs = 15_000;
const defaultIdleTimeoutMs = 15_000;
const defaultServiceDeadlineMs = 2_500;
const idleEnvSchema = z.coerce.number().int().min(50).max(3_600_000);

const signInRequired: ReplicaError = {
  type: "error",
  code: "sign_in_required",
  message: "Sign in to synchronize your Workspaces.",
};
const unavailableWorkspace: ReplicaError = {
  type: "error",
  code: "usage",
  message: "That Workspace is unavailable in the replica.",
};

function resolveIdleTimeoutMs(explicit: number | undefined): number {
  if (explicit !== undefined) return explicit;
  const raw = process.env.SIGO_WORKSPACE_REPLICA_IDLE_MS;
  if (raw === undefined) return defaultIdleTimeoutMs;
  const parsed = idleEnvSchema.safeParse(raw);
  return parsed.success ? parsed.data : defaultIdleTimeoutMs;
}

export async function startWorkspaceReplica(
  stateDirectory: string,
  options: WorkspaceReplicaOptions,
): Promise<{ stop(): Promise<void>; state(): WorkspaceReplicaState }> {
  const store = openWorkspaceReplicaStore(stateDirectory, options.openStore);
  const active = new Map<string, ActiveScope>();
  const tokens = new Map<string, { readonly scopeKey: string; readonly accountId: string }>();
  const generations = new Map<string, number>();
  const inFlightCatalog = new Map<string, Promise<CatalogRefreshOutcome>>();
  const inFlightPull = new Map<string, Promise<WorkspacePullOutcome>>();
  const lifetime = new AbortController();

  const idleTimeoutMs = resolveIdleTimeoutMs(options.idleTimeoutMs);
  const refreshIntervalMs = options.refreshIntervalMs ?? defaultRefreshIntervalMs;
  const serviceDeadlineMs = options.serviceDeadlineMs ?? defaultServiceDeadlineMs;
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const syncWorkspace = options.syncWorkspace ?? syncWorkspaceReplica;
  const pullWorkspace = options.pullWorkspace ?? pullWorkspaceReplica;
  const startOutbox = options.startOutbox ?? startWorkspaceOutbox;

  function snapshotState(): WorkspaceReplicaState {
    let liveScopes = 0;
    let liveStreams = 0;
    let activeOutboxes = 0;
    for (const scope of active.values()) {
      if (scope.live) {
        liveScopes++;
        liveStreams += scope.live.streams.size;
      }
      if (scope.outbox) activeOutboxes++;
    }
    return { activeScopes: active.size, liveScopes, liveStreams, activeOutboxes };
  }

  function emitState() {
    options.onStateChange?.(snapshotState());
  }

  function generationOf(key: string): number {
    return generations.get(key) ?? 0;
  }

  function linkMatches(scope: WorkspaceReplicaScope) {
    const link = loadAccountLink(stateDirectory);
    return (
      !link ||
      link.unlinkedAt !== undefined ||
      (link.service === scope.service && link.accountId === scope.accountId)
    );
  }

  function stopLive(scope: ActiveScope) {
    const { live } = scope;
    if (!live) return;
    scope.live = undefined;
    clearTimeout(live.refreshTimer);
    clearTimeout(live.idleTimer);
    live.controller.abort();
    for (const stream of live.streams.values()) stream.controller.abort();
    live.streams.clear();
  }

  function stopOutbox(scope: ActiveScope) {
    const { outbox } = scope;
    if (!outbox) return;
    scope.outbox = undefined;
    outbox.controller.abort();
  }

  function maybePruneScope(key: string) {
    const scope = active.get(key);
    if (!scope || scope.inFlight > 0 || scope.live || scope.outbox) return;
    active.delete(key);
  }

  function forget(scope: WorkspaceReplicaScope) {
    const key = workspaceScopeKey(scope);
    generations.set(key, generationOf(key) + 1);
    const existing = active.get(key);
    if (existing) {
      stopLive(existing);
      stopOutbox(existing);
      active.delete(key);
    }
    for (const [token, entry] of tokens) {
      if (entry.scopeKey === key) tokens.delete(token);
    }
    store.forget(scope);
    emitState();
  }

  function getOrCreateScope(credential: ReplicaCredential): ActiveScope {
    const key = workspaceScopeKey(credential);
    const existing = active.get(key);
    if (existing) {
      if (
        existing.credential.bearer !== credential.bearer ||
        existing.credential.receiptId !== credential.receiptId
      ) {
        stopLive(existing);
        stopOutbox(existing);
        existing.credential = credential;
        emitState();
      }
      return existing;
    }
    const created: ActiveScope = {
      credential,
      inFlight: 0,
      live: undefined,
      outbox: undefined,
    };
    active.set(key, created);
    return created;
  }

  function scheduleIdle(key: string, scope: ActiveScope) {
    const { live } = scope;
    if (!live || live.controller.signal.aborted) return;
    clearTimeout(live.idleTimer);
    live.idleTimer = setTimeout(() => {
      if (scope.live !== live || live.controller.signal.aborted) return;
      if (scope.inFlight > 0) {
        scheduleIdle(key, scope);
        return;
      }
      stopLive(scope);
      maybePruneScope(key);
      emitState();
    }, idleTimeoutMs);
    live.idleTimer.unref();
  }

  function ensureOutbox(credential: ReplicaCredential): OutboxRunner | undefined {
    if (lifetime.signal.aborted || !linkMatches(credential) || store.receiptRevoked(credential)) {
      return undefined;
    }
    if (!store.nextMutation(credential)) return undefined;
    const key = workspaceScopeKey(credential);
    const scope = getOrCreateScope(credential);
    if (scope.outbox && !scope.outbox.controller.signal.aborted) {
      scope.outbox.sender.wake();
      return scope.outbox;
    }

    const controller = new AbortController();
    const sender = startOutbox({
      scope: credential,
      store,
      signal: controller.signal,
      canSend: () =>
        !lifetime.signal.aborted && linkMatches(credential) && !store.receiptRevoked(credential),
      exitWhenEmpty: true,
      fetch: fetchImpl,
    });
    const runner: OutboxRunner = { controller, sender };
    scope.outbox = runner;
    emitState();

    void sender.done
      .catch(() => {
        if (scope.outbox !== runner) return;
        controller.abort();
        console.error("The Workspace outbox stopped. A new command can retry queued writes.");
      })
      .finally(() => {
        if (scope.outbox !== runner) return;
        scope.outbox = undefined;
        if (
          !lifetime.signal.aborted &&
          !controller.signal.aborted &&
          active.get(key) === scope &&
          linkMatches(scope.credential) &&
          !store.receiptRevoked(scope.credential) &&
          store.nextMutation(scope.credential)
        ) {
          ensureOutbox(scope.credential);
          return;
        }
        maybePruneScope(key);
        emitState();
      });

    return runner;
  }

  async function refreshCatalogOnce(
    credential: ReplicaCredential,
    signal: AbortSignal,
  ): Promise<CatalogRefreshOutcome> {
    const key = workspaceScopeKey(credential);
    const existing = inFlightCatalog.get(key);
    if (existing) return existing;

    const generation = generationOf(key);
    const run = (async (): Promise<CatalogRefreshOutcome> => {
      if (lifetime.signal.aborted || !linkMatches(credential) || store.receiptRevoked(credential)) {
        return { status: "unauthorized" };
      }
      const liveBefore = active.get(key)?.live;
      const revision = liveBefore?.rosterRevision ?? 0;
      try {
        const response = await fetchImpl(new URL(WORKSPACES_PATH, credential.service), {
          headers: { Authorization: `Bearer ${credential.bearer}` },
          redirect: "error",
          signal: AbortSignal.any([lifetime.signal, signal]),
        });
        if (lifetime.signal.aborted || generation !== generationOf(key)) {
          return { status: "offline" };
        }
        if (response.status === 401) {
          forget(credential);
          return { status: "unauthorized" };
        }
        if (!response.ok) return { status: "offline" };
        const rows = workspaceListSchema.parse(await response.json());
        if (lifetime.signal.aborted || generation !== generationOf(key)) {
          return { status: "offline" };
        }
        const liveAfter = active.get(key)?.live;
        if (liveBefore && liveAfter === liveBefore && revision !== liveAfter.rosterRevision) {
          return { status: "synced", workspaces: rows };
        }
        if (!store.saveCatalog(credential, rows)) return { status: "unauthorized" };
        if (liveAfter) {
          const retained = new Set(rows.map((row) => row.id));
          for (const [id, stream] of liveAfter.streams) {
            if (!retained.has(id)) {
              stream.controller.abort();
              liveAfter.streams.delete(id);
            }
          }
          liveAfter.catalogSynced = true;
          emitState();
        }
        return { status: "synced", workspaces: rows };
      } catch {
        // Retain the last validated catalog across temporary Service or network failures.
        return { status: "offline" };
      }
    })();

    inFlightCatalog.set(key, run);
    try {
      return await run;
    } finally {
      if (inFlightCatalog.get(key) === run) inFlightCatalog.delete(key);
    }
  }

  function ensureLive(credential: ReplicaCredential): LiveSession | undefined {
    if (lifetime.signal.aborted || !linkMatches(credential) || store.receiptRevoked(credential)) {
      return undefined;
    }
    const key = workspaceScopeKey(credential);
    const scope = getOrCreateScope(credential);
    if (scope.live && !scope.live.controller.signal.aborted) {
      scheduleIdle(key, scope);
      return scope.live;
    }

    const controller = new AbortController();
    const live: LiveSession = {
      controller,
      streams: new Map(),
      catalogSynced: false,
      rosterRevision: 0,
      refreshTimer: undefined,
      idleTimer: undefined,
    };
    scope.live = live;

    function scheduleRefresh() {
      if (scope.live !== live || live.controller.signal.aborted) return;
      live.refreshTimer = setTimeout(() => {
        if (scope.live !== live || live.controller.signal.aborted) return;
        const deadline = AbortSignal.any([
          live.controller.signal,
          AbortSignal.timeout(serviceDeadlineMs),
        ]);
        void refreshCatalogOnce(scope.credential, deadline).finally(() => {
          scheduleRefresh();
        });
      }, refreshIntervalMs);
      live.refreshTimer.unref();
    }

    scheduleRefresh();
    scheduleIdle(key, scope);
    emitState();
    return live;
  }

  function ensureWorkspaceStream(credential: ReplicaCredential, workspaceId: string) {
    const live = ensureLive(credential);
    if (!live || live.streams.has(workspaceId)) return;
    const streamController = new AbortController();
    const entry: LiveStream = { controller: streamController, caughtUp: false };
    live.streams.set(workspaceId, entry);
    emitState();
    void syncWorkspace({
      store,
      credential,
      workspaceId,
      signal: streamController.signal,
      onRosterChanged() {
        live.rosterRevision++;
      },
      onCaughtUp() {
        if (live.streams.get(workspaceId) === entry) entry.caughtUp = true;
      },
      onRevoked() {
        live.rosterRevision++;
        streamController.abort();
        if (live.streams.get(workspaceId) === entry) live.streams.delete(workspaceId);
        store.removeWorkspace(credential, workspaceId);
        emitState();
      },
    })
      .catch(() => {
        // Retry on the next consumer read or catalog refresh.
      })
      .finally(() => {
        if (live.streams.get(workspaceId) === entry) {
          live.streams.delete(workspaceId);
          emitState();
        }
      });
  }

  async function catchUpWorkspace(
    credential: ReplicaCredential,
    workspaceId: string,
    signal: AbortSignal,
  ): Promise<WorkspacePullOutcome> {
    const key = workspaceScopeKey(credential);
    const pullKey = JSON.stringify([key, workspaceId]);
    const existing = inFlightPull.get(pullKey);
    if (existing) return existing;

    const generation = generationOf(key);
    const run = (async (): Promise<WorkspacePullOutcome> => {
      const outcome = await pullWorkspace({
        store,
        credential,
        workspaceId,
        signal: AbortSignal.any([lifetime.signal, signal]),
        fetch: fetchImpl,
      });
      if (lifetime.signal.aborted || generation !== generationOf(key)) {
        return { status: "offline" };
      }
      return outcome;
    })();

    inFlightPull.set(pullKey, run);
    try {
      return await run;
    } finally {
      if (inFlightPull.get(pullKey) === run) inFlightPull.delete(pullKey);
    }
  }

  async function resolveCredential(
    service: URL,
    token: string | undefined,
    signal: AbortSignal,
  ): Promise<ReplicaCredential | ReplicaError> {
    if (token === undefined) {
      const saved = await options.readCredential(service);
      return saved ? { service: service.origin, ...saved } : signInRequired;
    }
    if (!parsePersonalAccessToken(token).ok) return signInRequired;
    const tokenKey = JSON.stringify([service.origin, token]);
    const cached = tokens.get(tokenKey);
    if (cached) {
      return { service: service.origin, accountId: cached.accountId, bearer: token };
    }

    const api = new AccountApi(service, { bearer: () => token, redirect: "error" });
    const session = await api.readSession(AbortSignal.any([lifetime.signal, signal]));
    if (!session) return signInRequired;
    const scope = { service: service.origin, accountId: session.user.id, bearer: token };
    if (linkMatches(scope)) {
      tokens.set(tokenKey, { scopeKey: workspaceScopeKey(scope), accountId: scope.accountId });
    }
    return scope;
  }

  async function queueMutation(
    credential: ReplicaCredential,
    input: WorkspaceReplicaMutation,
  ): Promise<WorkspaceReplicaReply> {
    const { mutationId } = input.mutation;
    const enqueued = store.enqueue(credential, input.id, input.mutation);
    if (enqueued !== "ok") {
      return {
        type: "error",
        code: "usage",
        message:
          enqueued === "guest"
            ? "Guests can only view this Workspace."
            : "That Workspace is unavailable in the replica.",
      };
    }
    const runner = ensureOutbox(credential);
    if (!runner) return signInRequired;
    const waitSignal = AbortSignal.any([lifetime.signal, runner.controller.signal]);
    const deadline = Date.now() + (input.wait ? 2000 : 0);
    while (!waitSignal.aborted && Date.now() < deadline) {
      const outcome = store.outcome(credential, input.id, mutationId);
      if (outcome?.status === "confirmed") {
        ensureWorkspaceStream(credential, input.id);
        return { type: "mutation", mutationId, queued: false, result: outcome.result };
      }
      if (outcome?.status === "rejected") {
        if (outcome.code === "sign_in_required") return signInRequired;
        return {
          type: "error",
          code: outcome.code === "usage" ? "usage" : "failed",
          message:
            outcome.code === "unconfirmed"
              ? "The previous write could not be confirmed safely. Check current data before retrying."
              : (outcome.message ??
                "The Service rejected the Workspace write. Check the inputs and current data."),
        };
      }
      if (!outcome) return unavailableWorkspace;
      await delay(Math.min(50, Math.max(0, deadline - Date.now())), undefined, {
        signal: waitSignal,
        ref: false,
      }).catch(() => undefined);
    }
    if (waitSignal.aborted) return signInRequired;
    return { type: "mutation", mutationId, queued: true };
  }

  async function dispatch(input: WorkspaceReplicaRequest): Promise<WorkspaceReplicaReply> {
    if (input.action === "forget") {
      forget(input);
      return { type: "ok" };
    }
    const requestSignal = AbortSignal.timeout(serviceDeadlineMs);
    const service = new URL(input.service);
    const credential = await resolveCredential(service, input.token, requestSignal);
    lifetime.signal.throwIfAborted();
    if ("type" in credential) return credential;
    if (!linkMatches(credential)) {
      return {
        type: "error",
        code: "account_mismatch",
        message: "This Computer is linked to a different account or Service.",
      };
    }
    if (store.receiptRevoked(credential)) return signInRequired;

    const key = workspaceScopeKey(credential);
    const scope = getOrCreateScope(credential);
    scope.inFlight++;
    try {
      if (store.nextMutation(credential)) ensureOutbox(credential);
      if (input.action === "mutate") return await queueMutation(credential, input);

      if (input.action === "catalog" || input.action === "select") {
        if (!scope.live?.catalogSynced) {
          const refreshed = await refreshCatalogOnce(credential, requestSignal);
          if (refreshed.status === "unauthorized") return signInRequired;
          if (refreshed.status === "synced") {
            const live = ensureLive(credential);
            if (live) live.catalogSynced = true;
          }
        }
        if (lifetime.signal.aborted || store.receiptRevoked(credential)) return signInRequired;
        if (input.action === "select") {
          return store.select(credential, input.id) ? { type: "ok" } : unavailableWorkspace;
        }
        return (
          store.catalog(credential) ?? {
            type: "error",
            code: "sync_pending",
            message: "The Workspace replica is waiting for its first synchronization.",
          }
        );
      }

      const streamCaughtUp = scope.live?.streams.get(input.id)?.caughtUp === true;
      if (!streamCaughtUp) {
        let pulled = await catchUpWorkspace(credential, input.id, requestSignal);
        if (pulled.status === "unavailable") {
          const refreshed = await refreshCatalogOnce(credential, requestSignal);
          if (refreshed.status === "unauthorized") return signInRequired;
          if (refreshed.status === "synced") {
            pulled = await catchUpWorkspace(credential, input.id, requestSignal);
          }
        }
        if (pulled.status === "unauthorized") {
          forget(credential);
          return signInRequired;
        }
        if (pulled.status === "revoked") {
          store.removeWorkspace(credential, input.id);
          return unavailableWorkspace;
        }
        if (pulled.status === "synced") {
          ensureWorkspaceStream(credential, input.id);
        }
      }
      if (lifetime.signal.aborted || store.receiptRevoked(credential)) return signInRequired;
      return store.readContent(credential, input);
    } finally {
      scope.inFlight--;
      if (scope.live) scheduleIdle(key, scope);
      maybePruneScope(key);
    }
  }

  let stopSocket: () => Promise<void>;
  try {
    stopSocket = await serveWorkspaceReplica(stateDirectory, dispatch);
  } catch (error) {
    store.close();
    throw error;
  }

  // Only start outbox delivery at boot for scopes with persisted pending writes; stay idle otherwise.
  for (const origin of store.pendingServices()) {
    const service = readRelayOrigin(origin);
    if (!service) continue;
    void options
      .readCredential(service)
      .then((saved) => {
        if (saved && !lifetime.signal.aborted) ensureOutbox({ service: origin, ...saved });
      })
      .catch(() => {
        // A locked credential store can be retried by the next command.
      });
  }

  return {
    state: snapshotState,
    async stop() {
      lifetime.abort();
      const scopes = [...active.values()];
      const outboxes = scopes.flatMap((scope) => (scope.outbox ? [scope.outbox.sender.done] : []));
      for (const scope of scopes) {
        stopLive(scope);
        stopOutbox(scope);
      }
      active.clear();
      await stopSocket();
      await Promise.allSettled(outboxes);
      store.close();
    },
  };
}
