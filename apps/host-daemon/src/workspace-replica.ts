import { setTimeout as delay } from "node:timers/promises";

import { AccountApi } from "@sigo/accounts/client";
import { parsePersonalAccessToken } from "@sigo/accounts/contract";
import { GET_DOCUMENT_QUERY, workspaceDocumentSchema } from "@sigo/documents/contract";
import { readRelayOrigin } from "@sigo/relay/contract";
import { createWorkspaceHttpClient } from "@sigo/workspaces/client";
import { z } from "zod";

import type {
  WorkspaceReplicaMutation,
  WorkspaceReplicaReply,
  WorkspaceReplicaRequest,
} from "./workspace-replica-contract.ts";
import { createReplicaLiveManager } from "./workspace-replica-live.ts";
import { createReplicaScopeManager, type ReplicaCredential } from "./workspace-replica-scopes.ts";
import { startWorkspaceOutbox } from "./workspace-replica-sender.ts";
import { serveWorkspaceReplica } from "./workspace-replica-socket.ts";
import {
  openWorkspaceReplicaStore,
  workspaceScopeKey,
  type OpenReplicaStore,
} from "./workspace-replica-store.ts";
import { pullWorkspaceReplica, syncWorkspaceReplica } from "./workspace-replica-sync.ts";

export { forgetStoppedWorkspaceReplica } from "./workspace-replica-store.ts";
export type { WorkspaceReplicaState } from "./workspace-replica-scopes.ts";
import type { WorkspaceReplicaState } from "./workspace-replica-scopes.ts";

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
  const lifetime = new AbortController();

  const idleTimeoutMs = resolveIdleTimeoutMs(options.idleTimeoutMs);
  const refreshIntervalMs = options.refreshIntervalMs ?? defaultRefreshIntervalMs;
  const serviceDeadlineMs = options.serviceDeadlineMs ?? defaultServiceDeadlineMs;
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const syncWorkspace = options.syncWorkspace ?? syncWorkspaceReplica;
  const pullWorkspace = options.pullWorkspace ?? pullWorkspaceReplica;
  const startOutbox = options.startOutbox ?? startWorkspaceOutbox;

  const scopes = createReplicaScopeManager({
    stateDirectory,
    store,
    lifetime: lifetime.signal,
    idleTimeoutMs,
    startOutbox,
    fetch: fetchImpl,
    ...(options.onStateChange !== undefined && { onStateChange: options.onStateChange }),
  });
  const { forget, getOrCreateScope, linkMatches, maybePruneScope, scheduleIdle, ensureOutbox } =
    scopes;

  const live = createReplicaLiveManager({
    store,
    scopes,
    lifetime: lifetime.signal,
    refreshIntervalMs,
    serviceDeadlineMs,
    fetch: fetchImpl,
    syncWorkspace,
    pullWorkspace,
  });
  const { catchUpWorkspace, ensureLive, ensureWorkspaceStream, refreshCatalogOnce } = live;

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
    const cached = scopes.cachedToken(tokenKey);
    if (cached) {
      return { service: service.origin, accountId: cached.accountId, bearer: token };
    }

    const api = new AccountApi(service, { bearer: () => token, redirect: "error" });
    const session = await api.readSession(AbortSignal.any([lifetime.signal, signal]));
    if (!session) return signInRequired;
    const scope = { service: service.origin, accountId: session.user.id, bearer: token };
    if (linkMatches(scope)) {
      scopes.rememberToken(tokenKey, {
        scopeKey: workspaceScopeKey(scope),
        accountId: scope.accountId,
      });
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
      const localResult = store.readContent(credential, input);
      if (input.action === "document_view" && localResult.type === "document_view") {
        try {
          const client = createWorkspaceHttpClient({
            serviceOrigin: credential.service,
            workspaceId: input.id,
            getToken: () => credential.bearer,
            fetch: fetchImpl,
          });
          const response = await client.query(
            { type: GET_DOCUMENT_QUERY, payload: input.documentId },
            { signal: AbortSignal.any([lifetime.signal, requestSignal]) },
          );
          if (response.result !== null) {
            return {
              type: "document_view",
              workspace: localResult.workspace,
              document: workspaceDocumentSchema.parse(response.result),
              cache: { syncedAt: Date.now(), ageMs: 0 },
            };
          }
        } catch {
          // Offline or transient failure: fall back to the local replica metadata / queued entry.
        }
      }
      return localResult;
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
    state: scopes.snapshotState,
    async stop() {
      lifetime.abort();
      const outboxes = scopes.stopAll();
      await stopSocket();
      await Promise.allSettled(outboxes);
      store.close();
    },
  };
}
