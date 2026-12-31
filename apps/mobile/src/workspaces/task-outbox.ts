import {
  subjectKey,
  POST_COMMENT_MUTATION,
  postCommentResultSchema,
} from "@sigo/comments/contract";
import { createStore } from "@sigo/state";
import {
  classifyWorkspaceMutationRejection,
  createWorkspaceHttpClient,
  SyncUpgradeRequiredError,
} from "@sigo/workspaces/client";
import { WORKSPACE_SYNC_CONTRACT_VERSION } from "@sigo/workspaces/contract";
import { workspaceErrorCode } from "@sigo/workspaces/headless";
import { onlineManager, type QueryClient } from "@tanstack/react-query";
import { randomUUID } from "expo-crypto";

import { readStoredBearer } from "../account/account-client.ts";
import { bearerReceipt, mobileAccess } from "../security/access-scopes.ts";
import {
  emptyReply,
  eraseWorkspace,
  loadReplies,
  restore,
  saveReply,
  type Draft,
  type Reply,
  type Scope,
  type Thread,
} from "./task-storage.ts";

export function workspaceClient(service: URL, workspaceId: string, session: string) {
  return createWorkspaceHttpClient({
    serviceOrigin: service.origin,
    workspaceId,
    getToken: () => {
      const bearer = readStoredBearer(service);
      if (!bearer || bearerReceipt(bearer) !== session)
        throw new Error("Sign in to open this Task.");
      return bearer;
    },
  });
}

export function needsUpdate(error: unknown) {
  return (
    error instanceof SyncUpgradeRequiredError &&
    (error.requiredVersion === null || error.requiredVersion > WORKSPACE_SYNC_CONTRACT_VERSION)
  );
}

export function threadKey({ workspaceId, subject, threadId }: Thread) {
  return JSON.stringify([workspaceId, subjectKey(subject), threadId]);
}

function body({ text, mentions }: Draft) {
  let result = text;
  for (const { accountId, label, start } of mentions.toReversed()) {
    const escaped = label.replace(/[\]\\[]/g, "\\$&");
    result =
      result.slice(0, start) +
      "[" +
      escaped +
      "](sigo://member/" +
      encodeURIComponent(accountId) +
      ")" +
      result.slice(start + label.length);
  }
  return result;
}

type Entry = { thread: Thread; reply: Reply; sending: boolean };
type State = {
  scope?: Scope;
  ready: boolean;
  suspended: ReadonlySet<string>;
  failed: boolean;
  entries: ReadonlyMap<string, Entry>;
};

export class TaskOutbox {
  readonly store = createStore<State>(() => ({
    ready: false,
    failed: false,
    entries: new Map(),
    suspended: new Set(),
  }));
  private cache: QueryClient;
  private active = false;
  private readonly saving = new Set<string>();
  private readonly failedSaves = new Map<string, "failed" | "retrying">();
  private readonly requests = new Set<AbortController>();

  constructor(cache: QueryClient) {
    this.cache = cache;
  }

  start(service: URL) {
    const bearer = readStoredBearer(service);
    if (!bearer || mobileAccess.isClosed({ origin: service.origin, environmentId: "" })) return;
    const scope = { origin: service.origin, session: bearerReceipt(bearer) };
    const reset = () => {
      for (const request of this.requests) request.abort();
      this.saving.clear();
      this.failedSaves.clear();
      this.store.setState(this.store.getInitialState(), true);
    };
    const stop = mobileAccess.listen((closed) => {
      if (closed.kind === "service" && closed.origin === scope.origin) reset();
    });
    this.store.setState({ scope });
    this.load(scope);
    return () => {
      stop();
      reset();
    };
  }

  private load(scope: Scope) {
    void loadReplies(scope)
      .then((rows) => {
        if (this.store.getState().scope !== scope) return;
        const entries = new Map<string, Entry>();
        for (const row of rows ?? []) {
          if (!this.store.getState().suspended.has(row.thread.workspaceId))
            entries.set(threadKey(row.thread), { ...row, sending: false });
        }
        this.store.setState({ entries, ready: true });
        this.flush();
      })
      .catch(() => {
        if (this.store.getState().scope === scope) this.store.setState({ failed: true });
      });
  }

  private retry() {
    const { scope, ready, failed, entries } = this.store.getState();
    if (!scope || !failed) return this.flush();
    if (!ready) {
      this.store.setState({ failed: false });
      this.load(scope);
      return;
    }
    for (const [key, status] of this.failedSaves) {
      const entry = entries.get(key);
      if (entry && status === "failed") void this.persist(scope, entry);
    }
  }

  resume() {
    this.active = true;
    this.retry();
    const stop = onlineManager.subscribe((online) => {
      if (online) this.flush();
    });
    const retry = setInterval(() => this.retry(), 15_000);
    return () => {
      this.active = false;
      stop();
      clearInterval(retry);
    };
  }

  private flush() {
    const { scope, entries } = this.store.getState();
    if (!scope || !this.active || !onlineManager.isOnline()) return;
    for (const entry of entries.values()) {
      if (
        entry.reply.pending &&
        !entry.reply.pending.paused &&
        !entry.sending &&
        !this.saving.has(entry.reply.pending.id)
      )
        this.deliver(scope, entry);
    }
  }

  private update(scope: Scope, entry: Entry) {
    if (this.store.getState().scope !== scope) return;
    const entries = new Map(this.store.getState().entries);
    entries.set(threadKey(entry.thread), entry);
    this.store.setState({ entries });
  }

  private persist(scope: Scope, entry: Entry) {
    this.update(scope, entry);
    const key = threadKey(entry.thread);
    if (this.failedSaves.has(key)) this.failedSaves.set(key, "retrying");
    const updateFailed = (saved: boolean) => {
      const current = this.store.getState();
      if (current.scope !== scope) return saved;
      if (saved) this.failedSaves.delete(key);
      else this.failedSaves.set(key, "failed");
      const failed = this.failedSaves.size > 0;
      if (current.failed !== failed) {
        this.store.setState({ failed });
        if (!failed) this.flush();
      }
      return saved;
    };
    return saveReply(scope, entry.thread, entry.reply).then(
      () => updateFailed(true),
      () => updateFailed(false),
    );
  }

  change(thread: Thread, draft: Draft) {
    const { scope, entries, ready } = this.store.getState();
    if (!scope || !ready || this.store.getState().suspended.has(thread.workspaceId)) return;
    const entry = entries.get(threadKey(thread));
    void this.persist(scope, {
      thread,
      reply: { ...entry?.reply, draft },
      sending: entry?.sending ?? false,
    });
  }

  send(thread: Thread) {
    const { scope, entries, failed } = this.store.getState();
    const reply = entries.get(threadKey(thread))?.reply;
    if (!scope || failed || !reply || reply.pending || !reply.draft.text.trim()) return;
    const pending = {
      draft: reply.draft,
      body: body(reply.draft),
      id: randomUUID(),
      mutationId: randomUUID(),
      version: WORKSPACE_SYNC_CONTRACT_VERSION,
      paused: false,
    };
    this.saving.add(pending.id);
    void this.persist(scope, { thread, reply: { ...emptyReply, pending }, sending: false }).then(
      (saved) => {
        this.saving.delete(pending.id);
        if (saved) {
          this.flush();
          return;
        }
        // Include anything typed while the queue write was outstanding. Persist the restored
        // draft after any intervening saves that may have included this pending reply.
        const state = this.store.getState();
        const current = state.entries.get(threadKey(thread));
        if (state.scope !== scope || current?.reply.pending?.id !== pending.id) return;
        const restored = restore(current.reply, "Could not queue this reply.");
        void this.persist(scope, { thread, reply: restored, sending: false });
      },
    );
  }

  private deliver(scope: Scope, entry: Entry) {
    const { thread, reply } = entry;
    const { pending } = reply;
    if (!pending || this.store.getState().failed) return;
    const service = new URL(scope.origin);

    this.update(scope, { ...entry, sending: true });
    const mutation = {
      type: POST_COMMENT_MUTATION,
      mutationId: pending.mutationId,
      payload: {
        id: pending.id,
        ...(thread.threadId ? { threadId: thread.threadId } : { subject: thread.subject }),
        body: pending.body,
      },
    };
    const controller = new AbortController();
    this.requests.add(controller);
    const timeout = setTimeout(() => controller.abort(), 30_000);
    void workspaceClient(service, thread.workspaceId, scope.session)
      .mutate(mutation, { signal: controller.signal })
      .then(({ result }) => {
        if (postCommentResultSchema.parse(result).comment.id !== pending.id)
          throw new Error("Unexpected comment ID.");
        this.finish(scope, thread);
      })
      .catch((error: unknown) => {
        const current = this.store.getState().entries.get(threadKey(thread));
        if (!current || this.store.getState().scope !== scope) return;
        const rejection = classifyWorkspaceMutationRejection(error, mutation);
        if (workspaceErrorCode(error) === "MEMBER_PAUSED") {
          this.suspend(thread.workspaceId);
        } else if (needsUpdate(error)) {
          this.pause(thread.workspaceId);
        } else if (rejection?.code === "CONFLICT" && rejection.data == null) {
          // comments.post reports an existing comment ID after the receipt expires.
          this.finish(scope, thread);
        } else if (rejection) {
          this.finish(scope, thread, rejection.reason);
        } else {
          this.update(scope, { ...current, sending: false });
        }
      })
      .finally(() => {
        clearTimeout(timeout);
        this.requests.delete(controller);
      });
  }

  suspend(workspaceId: string) {
    const { scope, entries, suspended } = this.store.getState();
    if (!scope || suspended.has(workspaceId)) return;
    this.store.setState({
      suspended: new Set([...suspended, workspaceId]),
      entries: new Map(
        [...entries].filter(([, entry]) => entry.thread.workspaceId !== workspaceId),
      ),
    });
    this.cache.removeQueries({
      queryKey: ["task-snapshot", scope.session, scope.origin, workspaceId],
    });
    void eraseWorkspace(scope, workspaceId).catch(() => {
      if (this.store.getState().scope === scope) this.store.setState({ failed: true });
    });
  }

  restoreAccess(workspaceId: string) {
    const suspended = new Set(this.store.getState().suspended);
    if (suspended.delete(workspaceId)) this.store.setState({ suspended });
  }

  pause(workspaceId: string) {
    const { scope, entries } = this.store.getState();
    if (!scope) return;
    for (const current of entries.values()) {
      const { pending } = current.reply;
      if (!pending || pending.paused || current.thread.workspaceId !== workspaceId) continue;
      void this.persist(scope, {
        ...current,
        reply: { ...current.reply, pending: { ...pending, paused: true } },
      });
    }
  }

  private finish(scope: Scope, thread: Thread, reason?: string) {
    const current = this.store.getState().entries.get(threadKey(thread));
    if (!current || this.store.getState().scope !== scope) return;
    const reply = reason ? restore(current.reply, reason) : { draft: current.reply.draft };
    void this.persist(scope, { thread, reply, sending: false });
    void this.cache.invalidateQueries({
      queryKey: ["task-detail", scope.origin, thread.workspaceId, subjectKey(thread.subject)],
    });
  }
}
