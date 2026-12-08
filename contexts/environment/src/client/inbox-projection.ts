import { createStore } from "@sigo/state";

import { pauseWithWake } from "./stream-recovery.ts";

const RESUBSCRIBE_MS = 3_000;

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
  retryMs?: number;
  graceMs?: number;
  preserveSnapshot?: boolean;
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
    if (this.#controller || this.#blocked || this.getState().refused) return;
    const controller = new AbortController();
    this.#controller = controller;
    void this.#run(controller.signal).finally(() => {
      if (this.#controller === controller) this.#controller = undefined;
    });
  }

  async #run(signal: AbortSignal): Promise<void> {
    const releaseMode = this.#options.subscribeMode?.(() => this.#cycle?.abort());
    try {
      while (!signal.aborted) {
        const cycle = new AbortController();
        this.#cycle = cycle;
        const reading = AbortSignal.any([signal, cycle.signal]);
        const snapshotOnly = this.#options.snapshotOnly?.() ?? false;
        let updated = false;
        let refused: string | undefined;
        try {
          for await (const inbox of this.#options.follow(reading)) {
            if (reading.aborted) break;
            if (!this.getState().connected) this.#token = Symbol();
            this.#state.setState({
              inbox,
              connected: true,
              refused: undefined,
              failure: undefined,
            });
            updated = true;
          }
        } catch (error) {
          if (reading.aborted) continue;
          refused = this.#options.refusalOf?.(error);
        }
        if (reading.aborted) continue;
        if (!snapshotOnly || !updated) {
          const current = this.getState();
          if (refused) this.#controller = undefined;
          this.#state.setState({
            connected: false,
            failure: {
              disconnectedAt:
                current.failure?.disconnectedAt ?? (current.connected ? Date.now() : null),
            },
            refused,
            ...(refused && { inbox: undefined }),
          });
        }
        if (refused) return;
        await pauseWithWake(this.#options.retryMs ?? RESUBSCRIBE_MS, signal, cycle.signal);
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
}

/** Account-owned projection of all connected computers, retaining offline snapshots until the account drops a computer. */
export class AccountInboxStore<T> {
  readonly #state = createStore((): readonly ComputerInbox<T>[] => []);
  #computers = new Map<string, ComputerProjection<T>>();
  #active = false;
  #syncing = false;
  #disposed = false;
  readonly #follow: FollowInbox<T>;
  readonly #refusalOf: RefusalOf;
  readonly #retryMs: number;

  readonly subscribe: (listener: () => void) => () => void = this.#state.subscribe;
  readonly snapshot: () => readonly ComputerInbox<T>[] = this.#state.getState;
  readonly initialSnapshot: () => readonly ComputerInbox<T>[] = this.#state.getInitialState;

  constructor(follow: FollowInbox<T>, refusalOf: RefusalOf, retryMs: number = RESUBSCRIBE_MS) {
    this.#follow = follow;
    this.#refusalOf = refusalOf;
    this.#retryMs = retryMs;
  }

  sync(computers: readonly AccountComputer[]): void {
    if (this.#disposed) return;
    this.#syncing = true;
    const previous = this.#computers;
    const next = new Map<string, ComputerProjection<T>>();
    try {
      for (const computer of computers) {
        const entry = previous.get(computer.id) ?? this.#create(computer);
        entry.computer = computer;
        if (this.#active && computer.online) entry.release ??= entry.store.retain();
        else {
          entry.release?.();
          entry.release = undefined;
        }
        next.set(computer.id, entry);
      }
      this.#computers = next;
      for (const [id, entry] of previous) {
        if (!next.has(id)) entry.store.dispose();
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

  connectionToken(environmentId: string): symbol | undefined {
    return this.#computers.get(environmentId)?.store.connectionToken();
  }

  dispose(): void {
    this.sync([]);
    this.#disposed = true;
    this.#state.dispose();
  }

  #sync(): void {
    this.sync([...this.#computers.values()].map(({ computer }) => computer));
  }

  #create(computer: AccountComputer): ComputerProjection<T> {
    const store = new InboxProjectionStore({
      follow: (signal) => this.#follow(computer.id, signal),
      refusalOf: this.#refusalOf,
      retryMs: this.#retryMs,
      preserveSnapshot: true,
    });
    store.subscribe(() => this.#publish());
    return { computer, store, release: undefined };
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
