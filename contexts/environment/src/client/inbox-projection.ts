import { createStore } from "@sigo/state";

import { pauseWithWake, withJitter } from "./stream-recovery.ts";

const RESUBSCRIBE_MS = 3_000;
const FIRST_INBOX_TIMEOUT_MS = 15_000;
const MAX_REFUSED_WAIT_MS = 5 * 60_000;

export interface InboxProjection<T> {
  readonly inbox: T | undefined;
  readonly connected: boolean;
  readonly failure?: { disconnectedAt: number | null } | undefined;
  readonly refused: string | undefined;
}

export const EMPTY_INBOX_PROJECTION: InboxProjection<never> = {
  inbox: undefined,
  connected: false,
  refused: undefined,
};

export interface InboxProjectionOptions<T> {
  follow(signal: AbortSignal): AsyncIterable<T>;
  snapshotOnly?(): boolean;
  subscribeMode?(refresh: () => void): () => void;
  refusalOf?(error: unknown): string | undefined;
  onSnapshot?(inbox: T): void;
  onRefused?(): void;
  retryMs?: number;
  /** Asks a computer that refused again after this long, then less and less often. Without it only `retry` does. */
  refusedRetryMs?: number | undefined;
  graceMs?: number;
  preserveSnapshot?: boolean;
}

export interface InboxSnapshotCache<T> {
  load(environmentId: string): T | undefined | Promise<T | undefined>;
  save(environmentId: string, inbox: T): void | Promise<void>;
  remove(environmentId: string): void | Promise<void>;
}

function isPromiseLike<T>(value: T | PromiseLike<T>): value is PromiseLike<T> {
  return (
    typeof value === "object" &&
    value !== null &&
    "then" in value &&
    typeof value.then === "function"
  );
}

/** A single Environment's Inbox stream, shared by all consumers of that Environment. */
export class InboxProjectionStore<T> {
  readonly #state = createStore((): InboxProjection<T> => EMPTY_INBOX_PROJECTION);
  readonly #options: InboxProjectionOptions<T>;
  #controller: AbortController | undefined;
  #cycle: AbortController | undefined;
  #release: ReturnType<typeof setTimeout> | undefined;
  #consumers = 0;
  #token: symbol | undefined;
  #blocked = false;

  readonly getState: () => InboxProjection<T> = this.#state.getState;
  readonly getInitialState: () => InboxProjection<T> = this.#state.getInitialState;
  readonly subscribe: (listener: () => void) => () => void = this.#state.subscribe;

  constructor(options: InboxProjectionOptions<T>) {
    this.#options = options;
  }

  retain(): () => void {
    clearTimeout(this.#release);
    this.#consumers += 1;
    this.#start();
    let retained = true;
    return () => {
      if (!retained) return;
      retained = false;
      if (--this.#consumers > 0) return;
      const grace = this.#options.graceMs ?? 0;
      if (grace) this.#release = setTimeout(() => this.#suspend(), grace);
      else this.#suspend();
    };
  }

  retry(): void {
    const state = this.getState();
    if (this.#blocked || this.#consumers === 0 || state.connected) return;
    this.#stop();
    if (state.refused) this.#state.setState({ refused: undefined });
    this.#start();
  }

  block(): void {
    this.#blocked = true;
    this.#stop();
    this.#state.setState(EMPTY_INBOX_PROJECTION, true);
  }

  unblock(): void {
    this.#blocked = false;
    if (this.#consumers > 0) this.#start();
  }

  /** Populate an offline cold-start snapshot only when no live snapshot or refusal exists yet. */
  hydrate(inbox: T): void {
    if (this.#blocked) return;
    const current = this.getState();
    if (current.inbox !== undefined || current.connected || current.refused) return;
    this.#state.setState({ inbox });
  }

  dispose(): void {
    clearTimeout(this.#release);
    this.block();
    this.#state.dispose();
  }

  connectionToken(): symbol | undefined {
    return this.getState().connected ? this.#token : undefined;
  }

  #suspend(): void {
    this.#stop();
    if (!this.getState().refused && !this.#options.preserveSnapshot) {
      this.#state.setState(EMPTY_INBOX_PROJECTION, true);
    } else if (this.getState().connected) {
      this.#state.setState({ connected: false });
    }
  }

  #stop(): void {
    this.#controller?.abort();
    this.#controller = undefined;
    this.#cycle = undefined;
  }

  #start(): void {
    if (this.#controller || this.#blocked) return;
    if (this.getState().refused && this.#options.refusedRetryMs === undefined) return;
    const controller = new AbortController();
    this.#controller = controller;
    void this.#run(controller.signal).finally(() => {
      if (this.#controller === controller) this.#controller = undefined;
    });
  }

  async #run(signal: AbortSignal): Promise<void> {
    const { refusedRetryMs } = this.#options;
    let refusedWait = refusedRetryMs;
    const releaseMode = this.#options.subscribeMode?.(() => this.#cycle?.abort());
    try {
      while (!signal.aborted) {
        const cycle = new AbortController();
        this.#cycle = cycle;
        // A connection may stay open without ever delivering its first Inbox.
        // Only the initial snapshot has a deadline. A live Inbox can be quiet indefinitely.
        const initial = new AbortController();
        const reading = AbortSignal.any([signal, cycle.signal, initial.signal]);
        const timer = setTimeout(() => initial.abort(), FIRST_INBOX_TIMEOUT_MS);
        const snapshotOnly = this.#options.snapshotOnly?.() ?? false;
        let updated = false;
        let refused: string | undefined;
        try {
          for await (const inbox of this.#options.follow(reading)) {
            if (reading.aborted) break;
            if (!updated) clearTimeout(timer);
            if (!this.getState().connected) this.#token = Symbol();
            this.#state.setState({
              inbox,
              connected: true,
              refused: undefined,
              failure: undefined,
            });
            this.#options.onSnapshot?.(inbox);
            updated = true;
            refusedWait = refusedRetryMs;
          }
        } catch (error) {
          if (!reading.aborted) refused = this.#options.refusalOf?.(error);
        } finally {
          clearTimeout(timer);
        }
        // A mode change or a stop supersedes this read. A timeout is a normal failure
        // and follows the existing backoff without discarding the cached Inbox.
        if (signal.aborted || cycle.signal.aborted) continue;
        if (!snapshotOnly || !updated) {
          const current = this.getState();
          if (refused && refusedWait === undefined) this.#controller = undefined;
          this.#state.setState({
            connected: false,
            failure: {
              disconnectedAt:
                current.failure?.disconnectedAt ?? (current.connected ? Date.now() : null),
            },
            // Until it answers again, a computer that refused is not merely out of reach.
            refused: refused ?? current.refused,
            ...(refused && { inbox: undefined }),
          });
          if (refused) this.#options.onRefused?.();
        }
        if (this.getState().refused) {
          if (refusedWait === undefined) return;
          await pauseWithWake(withJitter(refusedWait), signal, cycle.signal);
          refusedWait = Math.min(refusedWait * 2, Math.max(MAX_REFUSED_WAIT_MS, refusedWait));
          continue;
        }
        await pauseWithWake(
          withJitter(this.#options.retryMs ?? RESUBSCRIBE_MS),
          signal,
          cycle.signal,
        );
      }
    } finally {
      releaseMode?.();
    }
  }
}

export interface AccountComputer {
  readonly id: string;
  readonly name: string;
  readonly online: boolean;
  readonly lastSeenAt?: Date | null;
}

export interface ComputerInbox<T> extends InboxProjection<T> {
  readonly computer: AccountComputer;
}

type FollowInbox<T> = (environmentId: string, signal: AbortSignal) => AsyncIterable<T>;
type RefusalOf = (error: unknown) => string | undefined;

interface ComputerProjection<T> {
  computer: AccountComputer;
  store: InboxProjectionStore<T>;
  release: (() => void) | undefined;
  hydrated: boolean;
}

/** Account-owned projection of all connected computers, retaining offline snapshots until the account drops a computer. */
export class AccountInboxStore<T> {
  readonly #state = createStore((): readonly ComputerInbox<T>[] => []);
  #computers = new Map<string, ComputerProjection<T>>();
  #active = false;
  #liveIds?: ReadonlySet<string> | undefined;
  #syncing = false;
  #disposed = false;
  readonly #follow: FollowInbox<T>;
  readonly #refusalOf: RefusalOf;
  readonly #retryMs: number;
  readonly #cache: InboxSnapshotCache<T> | undefined;
  readonly #refusedRetryMs: number | undefined;

  readonly subscribe: (listener: () => void) => () => void = this.#state.subscribe;
  readonly snapshot: () => readonly ComputerInbox<T>[] = this.#state.getState;
  readonly initialSnapshot: () => readonly ComputerInbox<T>[] = this.#state.getInitialState;

  constructor(
    follow: FollowInbox<T>,
    refusalOf: RefusalOf,
    retryMs: number = RESUBSCRIBE_MS,
    cache?: InboxSnapshotCache<T>,
    refusedRetryMs?: number,
  ) {
    this.#follow = follow;
    this.#refusalOf = refusalOf;
    this.#retryMs = retryMs;
    this.#cache = cache;
    this.#refusedRetryMs = refusedRetryMs;
  }

  sync(
    computers: readonly AccountComputer[],
    liveIds: ReadonlySet<string> | undefined = this.#liveIds,
  ): void {
    if (this.#disposed) return;
    this.#liveIds = liveIds;
    this.#syncing = true;
    const previous = this.#computers;
    const next = new Map<string, ComputerProjection<T>>();
    try {
      for (const computer of computers) {
        const entry = previous.get(computer.id) ?? this.#create(computer);
        entry.computer = computer;
        if (this.#active && computer.online && (!liveIds || liveIds.has(computer.id)))
          entry.release ??= entry.store.retain();
        else {
          entry.release?.();
          entry.release = undefined;
        }
        next.set(computer.id, entry);
        this.#hydrate(entry);
      }
      this.#computers = next;
      for (const [id, entry] of previous) {
        if (!next.has(id)) {
          entry.store.dispose();
          this.#removeCached(id);
        }
      }
    } finally {
      this.#syncing = false;
      this.#publish();
    }
  }

  resume(): void {
    if (this.#active || this.#disposed) return;
    this.#active = true;
    this.#sync();
  }

  suspend(): void {
    if (!this.#active) return;
    this.#active = false;
    this.#sync();
  }

  retry(environmentId: string): void {
    this.#computers.get(environmentId)?.store.retry();
  }

  /** Saves the Inbox of every connected computer again: a quiet one reports nothing for days, and copies expire. */
  renewCache(): void {
    for (const { computer, store } of this.#computers.values()) {
      const { connected, inbox } = store.getState();
      if (connected && inbox !== undefined) this.#saveCached(computer.id, inbox);
    }
  }

  connectionToken(environmentId: string): symbol | undefined {
    return this.#computers.get(environmentId)?.store.connectionToken();
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    const previous = this.#computers;
    this.#computers = new Map();
    for (const entry of previous.values()) {
      entry.release?.();
      entry.store.dispose();
    }
    this.#state.dispose();
  }

  #sync(): void {
    this.sync([...this.#computers.values()].map(({ computer }) => computer));
  }

  #create(computer: AccountComputer): ComputerProjection<T> {
    const store = new InboxProjectionStore({
      follow: (signal) => this.#follow(computer.id, signal),
      refusalOf: this.#refusalOf,
      onSnapshot: (inbox) => this.#saveCached(computer.id, inbox),
      onRefused: () => this.#removeCached(computer.id),
      retryMs: this.#retryMs,
      refusedRetryMs: this.#refusedRetryMs,
      preserveSnapshot: true,
    });
    const entry: ComputerProjection<T> = { computer, store, release: undefined, hydrated: false };
    store.subscribe(() => {
      const state = store.getState();
      if (state.failure && !state.refused && state.inbox === undefined) {
        const before = store.getState();
        this.#hydrate(entry);
        // Synchronous hydration already updated store state and published via its nested notification.
        if (store.getState() !== before) return;
      }
      this.#publish();
    });
    return entry;
  }

  #hydrate(entry: ComputerProjection<T>): void {
    if (!this.#cache || entry.hydrated) return;
    const state = entry.store.getState();
    if (state.inbox !== undefined || state.refused) return;
    entry.hydrated = true;
    try {
      const loaded = this.#cache.load(entry.computer.id);
      if (isPromiseLike(loaded)) {
        void Promise.resolve(loaded).then(
          (cached) => {
            if (
              !this.#disposed &&
              this.#computers.get(entry.computer.id) === entry &&
              cached !== undefined
            ) {
              entry.store.hydrate(cached);
            }
          },
          () => undefined,
        );
      } else if (loaded !== undefined) {
        entry.store.hydrate(loaded);
      }
    } catch {
      // Cache read errors are non-fatal; the offline computer falls back to empty state.
    }
  }

  #saveCached(environmentId: string, inbox: T): void {
    if (!this.#cache) return;
    try {
      const result = this.#cache.save(environmentId, inbox);
      if (isPromiseLike(result)) void Promise.resolve(result).catch(() => undefined);
    } catch {
      // Cache write errors must not interrupt the live Inbox stream.
    }
  }

  #removeCached(environmentId: string): void {
    if (!this.#cache) return;
    try {
      const result = this.#cache.remove(environmentId);
      if (isPromiseLike(result)) void Promise.resolve(result).catch(() => undefined);
    } catch {
      // Cache cleanup errors are non-fatal here; access-scope erasure handles fail-closed wipes.
    }
  }

  #publish(): void {
    if (this.#syncing) return;
    this.#state.setState(
      [...this.#computers.values()].map(({ computer, store }) =>
        Object.assign({ computer }, store.getState()),
      ),
      true,
    );
  }
}
