import { setTimeout as delay } from "node:timers/promises";

import { AccountApi } from "@sigo/accounts/client";
import { parsePersonalAccessToken } from "@sigo/accounts/contract";
import { loadAccountLink } from "@sigo/environment/server";
import { readRelayOrigin } from "@sigo/relay/contract";
import { WORKSPACES_PATH, workspaceListSchema, type Workspace } from "@sigo/workspaces/contract";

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
import { syncWorkspaceReplica } from "./workspace-replica-sync.ts";

export { forgetStoppedWorkspaceReplica } from "./workspace-replica-store.ts";

export interface WorkspaceReplicaOptions {
  readonly openStore?: OpenReplicaStore;
  readonly readCredential: (
    service: URL,
  ) => Promise<
    { readonly bearer: string; readonly accountId: string; readonly receiptId: string } | undefined
  >;
}

type ReplicaError = Extract<WorkspaceReplicaReply, { type: "error" }>;
type ReplicaCredential = WorkspaceReplicaScope & { readonly bearer: string };
type ActiveScope = {
  readonly credential: ReplicaCredential;
  readonly controller: AbortController;
  readonly outbox: ReturnType<typeof startWorkspaceOutbox>;
};

const refreshIntervalMs = 15_000;
const serviceDeadlineMs = 3000;
const signInRequired: ReplicaError = {
  type: "error",
  code: "sign_in_required",
  message: "Sign in to synchronize your Workspaces.",
};

export async function startWorkspaceReplica(
  stateDirectory: string,
  options: WorkspaceReplicaOptions,
): Promise<{ stop(): Promise<void> }> {
  const store = openWorkspaceReplicaStore(stateDirectory, options.openStore);
  const active = new Map<string, ActiveScope>();
  const tokens = new Map<string, string>();
  const lifetime = new AbortController();

  function linkMatches(scope: WorkspaceReplicaScope) {
    const link = loadAccountLink(stateDirectory);
    return (
      !link ||
      link.unlinkedAt !== undefined ||
      (link.service === scope.service && link.accountId === scope.accountId)
    );
  }

  function forget(scope: WorkspaceReplicaScope) {
    const key = workspaceScopeKey(scope);
    active.get(key)?.controller.abort();
    active.delete(key);
    for (const [token, accountScope] of tokens) {
      if (accountScope === key) tokens.delete(token);
    }
    store.forget(scope);
  }

  async function resolveCredential(
    service: URL,
    token?: string,
  ): Promise<ReplicaCredential | ReplicaError> {
    if (token === undefined) {
      const saved = await options.readCredential(service);
      return saved ? { service: service.origin, ...saved } : signInRequired;
    }
    if (!parsePersonalAccessToken(token).ok) return signInRequired;
    const tokenKey = JSON.stringify([service.origin, token]);
    const key = tokens.get(tokenKey);
    const running = key && active.get(key);
    if (running) {
      return { service: service.origin, accountId: running.credential.accountId, bearer: token };
    }

    const api = new AccountApi(service, { bearer: () => token, redirect: "error" });
    const session = await api.readSession(
      AbortSignal.any([lifetime.signal, AbortSignal.timeout(serviceDeadlineMs)]),
    );
    if (!session) return signInRequired;
    const scope = { service: service.origin, accountId: session.user.id, bearer: token };
    if (linkMatches(scope)) tokens.set(tokenKey, workspaceScopeKey(scope));
    return scope;
  }

  function beginRefresh(credential: ReplicaCredential) {
    if (!linkMatches(credential) || store.receiptRevoked(credential)) return;
    const key = workspaceScopeKey(credential);
    const previous = active.get(key);
    if (
      previous?.credential.bearer === credential.bearer &&
      previous.credential.receiptId === credential.receiptId
    )
      return;
    previous?.controller.abort();

    const controller = new AbortController();
    const { signal } = controller;
    const outbox = startWorkspaceOutbox({
      scope: credential,
      store,
      signal,
      canSend: () => linkMatches(credential) && !store.receiptRevoked(credential),
    });
    const scope = { credential, controller, outbox };
    active.set(key, scope);
    void outbox.done.catch(() => {
      if (active.get(key) !== scope) return;
      active.delete(key);
      controller.abort();
      console.error("The Workspace outbox stopped. A new command can retry queued writes.");
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    let rosterRevision = 0;
    const streams = new Map<string, AbortController>();
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        for (const stream of streams.values()) stream.abort();
      },
      { once: true },
    );

    function synchronize(rows: readonly Workspace[]) {
      const available = new Set(rows.map((row) => row.id));
      for (const [id, stream] of streams) {
        if (!available.has(id)) {
          stream.abort();
          streams.delete(id);
        }
      }
      for (const { id } of rows) {
        if (streams.has(id)) continue;
        const stream = new AbortController();
        streams.set(id, stream);
        void syncWorkspaceReplica({
          store,
          credential,
          workspaceId: id,
          signal: stream.signal,
          onRosterChanged() {
            rosterRevision++;
          },
          onRevoked() {
            rosterRevision++;
            stream.abort();
            streams.delete(id);
            store.removeWorkspace(credential, id);
          },
        }).catch(() => {
          // Retry a failed local read at the next successful catalog refresh.
          if (streams.get(id) === stream) streams.delete(id);
        });
      }
    }

    async function refresh() {
      try {
        if (!linkMatches(credential) || store.receiptRevoked(credential)) {
          controller.abort();
          active.delete(key);
          return;
        }
        const revision = rosterRevision;
        const response = await fetch(new URL(WORKSPACES_PATH, credential.service), {
          headers: { Authorization: `Bearer ${credential.bearer}` },
          redirect: "error",
          signal: AbortSignal.any([signal, AbortSignal.timeout(serviceDeadlineMs)]),
        });
        if (signal.aborted) return;
        if (response.status === 401) {
          forget(credential);
          return;
        }
        if (response.ok) {
          const rows = workspaceListSchema.parse(await response.json());
          if (
            !signal.aborted &&
            revision === rosterRevision &&
            store.saveCatalog(credential, rows)
          ) {
            synchronize(rows);
          }
        }
      } catch {
        // Retain the last validated catalog across temporary Service or network failures.
      }
      if (!signal.aborted) {
        timer = setTimeout(() => void refresh(), refreshIntervalMs);
        timer.unref();
      }
    }
    synchronize(store.catalog(credential)?.workspaces ?? []);
    void refresh();
  }

  async function queueMutation(
    credential: ReplicaCredential,
    input: WorkspaceReplicaMutation,
  ): Promise<WorkspaceReplicaReply> {
    const scope = active.get(workspaceScopeKey(credential));
    if (!scope || scope.controller.signal.aborted) return signInRequired;
    const { mutationId } = input.mutation;
    const { signal } = scope.controller;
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
    scope.outbox.wake();
    const deadline = Date.now() + (input.wait ? 2000 : 0);
    while (!signal.aborted && Date.now() < deadline) {
      const outcome = store.outcome(credential, input.id, mutationId);
      if (outcome?.status === "confirmed")
        return { type: "mutation", mutationId, queued: false, result: outcome.result };
      if (outcome?.status === "rejected") {
        if (outcome.code === "sign_in_required") return signInRequired;
        return {
          type: "error",
          code: outcome.code === "usage" ? "usage" : "failed",
          message:
            outcome.code === "unconfirmed"
              ? "The previous write could not be confirmed safely. Check current data before retrying."
              : "The Service rejected the Workspace write. Check the inputs and current data.",
        };
      }
      if (!outcome)
        return {
          type: "error",
          code: "usage",
          message: "That Workspace is unavailable in the replica.",
        };
      await delay(Math.min(50, Math.max(0, deadline - Date.now())), undefined, {
        signal,
        ref: false,
      }).catch(() => undefined);
    }
    if (signal.aborted) return signInRequired;
    return { type: "mutation", mutationId, queued: true };
  }

  async function dispatch(input: WorkspaceReplicaRequest): Promise<WorkspaceReplicaReply> {
    if (input.action === "forget") {
      forget(input);
      return { type: "ok" };
    }
    const service = new URL(input.service);
    const credential = await resolveCredential(service, input.token);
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
    beginRefresh(credential);
    if (input.action === "mutate") return queueMutation(credential, input);
    if (input.action === "select") {
      return store.select(credential, input.id)
        ? { type: "ok" }
        : {
            type: "error",
            code: "usage",
            message: "That Workspace is unavailable in the replica.",
          };
    }
    if (
      input.action === "task_list" ||
      input.action === "task_view" ||
      input.action === "project_list" ||
      input.action === "project_view"
    ) {
      return store.readContent(credential, input);
    }
    return (
      store.catalog(credential) ?? {
        type: "error",
        code: "sync_pending",
        message: "The Workspace replica is waiting for its first synchronization.",
      }
    );
  }

  let stopSocket: () => Promise<void>;
  try {
    stopSocket = await serveWorkspaceReplica(stateDirectory, dispatch);
  } catch (error) {
    store.close();
    throw error;
  }
  for (const origin of store.services()) {
    const service = readRelayOrigin(origin);
    if (!service) continue;
    void options
      .readCredential(service)
      .then((saved) => {
        if (saved && !lifetime.signal.aborted) beginRefresh({ service: origin, ...saved });
      })
      .catch(() => {
        // A locked credential store can be retried by the next command.
      });
  }
  return {
    async stop() {
      lifetime.abort();
      const scopes = [...active.values()];
      for (const scope of scopes) scope.controller.abort();
      await stopSocket();
      await Promise.allSettled(scopes.map((scope) => scope.outbox.done));
      store.close();
    },
  };
}
