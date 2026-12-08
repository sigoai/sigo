import type { TerminalInbox } from "@sigo/terminals/contract";

// Subscribe to one Inbox stream per computer under the account and merge them on mobile (SIGO-75). This file manages only subscription lifecycle and per-computer state,
// with no React: UI subscribes via `subscribe` / `snapshot` (useSyncExternalStore).

/** A computer listed under "My computers" in the account service. */
export interface AccountComputer {
  id: string;
  name: string;
  online: boolean;
  lastSeenAt?: Date | null;
}

/**
 * State of a computer in the mobile Inbox. `inbox` is the last received Inbox; preserved when the computer goes offline or the stream drops
 * while `connected` becomes false so the UI marks its entries offline until a new snapshot replaces it on recovery.
 */
export interface ComputerInbox {
  computer: AccountComputer;
  inbox: TerminalInbox | undefined;
  connected: boolean;
  /** Subscription failure. `disconnectedAt` is set only if this device was connected to this stream and observed the disconnect. */
  failure?: { disconnectedAt: number | null } | undefined;
  /** The computer refused this phone (not in account, revoked, or approval denied): stop auto-reconnecting and display the reason in the UI. */
  refused: string | undefined;
}

/** Subscribe to one computer's Inbox stream; either a clean stream end or a thrown error counts as a disconnect. */
export type FollowInbox = (
  environmentId: string,
  signal: AbortSignal,
) => AsyncIterable<TerminalInbox>;

/** Map an error to a "stop reconnecting" reason; return undefined if reconnecting later is allowed. */
export type RefusalOf = (error: unknown) => string | undefined;

/** Delay before re-subscribing after a stream disconnect. */
export const RESUBSCRIBE_MS = 3000;

interface Subscription {
  state: ComputerInbox;
  /** Active subscription; undefined when the computer is offline, refused, or removed from the account. */
  controller: AbortController | undefined;
  token: symbol | undefined;
}

export class AccountInboxFeed {
  readonly #follow: FollowInbox;
  readonly #refusalOf: RefusalOf;
  readonly #retryMs: number;
  readonly #subscriptions = new Map<string, Subscription>();
  readonly #listeners = new Set<() => void>();
  #snapshot: readonly ComputerInbox[] = [];
  /** While suspended (app backgrounded or home unmounted), keep no streams open; retain entries marked as disconnected. */
  #suspended = true;

  constructor(follow: FollowInbox, refusalOf: RefusalOf, retryMs = RESUBSCRIBE_MS) {
    this.#follow = follow;
    this.#refusalOf = refusalOf;
    this.#retryMs = retryMs;
  }

  /**
   * Align subscriptions with the account's computer list: subscribe to online computers (leave existing subscriptions untouched),
   * stop offline ones while preserving their last Inbox, and delete removed computers along with their entries. List order matches the UI computer order.
   */
  sync(computers: readonly AccountComputer[]): void {
    const ids = new Set(computers.map(({ id }) => id));
    for (const [id, subscription] of this.#subscriptions) {
      if (ids.has(id)) continue;
      subscription.controller?.abort();
      this.#subscriptions.delete(id);
    }
    const order = new Map<string, Subscription>();
    for (const computer of computers) {
      const subscription = this.#subscriptions.get(computer.id) ?? {
        state: { computer, inbox: undefined, connected: false, refused: undefined },
        controller: undefined,
        token: undefined,
      };
      subscription.state = { ...subscription.state, computer };
      if (!computer.online) {
        subscription.controller?.abort();
        subscription.controller = undefined;
        subscription.state = { ...subscription.state, connected: false };
      } else if (!this.#suspended && !subscription.controller && !subscription.state.refused) {
        this.#start(computer.id, subscription);
      }
      order.set(computer.id, subscription);
    }
    this.#subscriptions.clear();
    for (const [id, subscription] of order) this.#subscriptions.set(id, subscription);
    this.#publish();
  }

  /** Retry a refused computer (e.g., after the user re-authorizes this phone on the computer). */
  retry(environmentId: string): void {
    const subscription = this.#subscriptions.get(environmentId);
    if (
      this.#suspended ||
      !subscription ||
      subscription.state.connected ||
      !subscription.state.computer.online
    )
      return;
    subscription.controller?.abort();
    subscription.state = { ...subscription.state, refused: undefined };
    this.#start(environmentId, subscription);
    this.#publish();
  }

  /** Resume keeping streams open for online computers (app returned to foreground). */
  resume(): void {
    if (!this.#suspended) return;
    this.#suspended = false;
    this.sync([...this.#subscriptions.values()].map(({ state }) => state.computer));
  }

  /** Stop all streams (app backgrounded); retain last entries marked disconnected until replaced by a new snapshot on resume. */
  suspend(): void {
    this.#suspended = true;
    for (const subscription of this.#subscriptions.values()) {
      subscription.controller?.abort();
      subscription.controller = undefined;
      subscription.state = { ...subscription.state, connected: false };
    }
    this.#publish();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  snapshot = (): readonly ComputerInbox[] => this.#snapshot;

  /** Identity of a connected Inbox stream. Actions triggered after reconnecting must be initiated anew by the user. */
  connectionToken(environmentId: string): symbol | undefined {
    const subscription = this.#subscriptions.get(environmentId);
    return subscription?.state.connected ? subscription.token : undefined;
  }

  #start(environmentId: string, subscription: Subscription) {
    const controller = new AbortController();
    subscription.controller = controller;
    void this.#run(environmentId, subscription, controller.signal);
  }

  async #run(environmentId: string, subscription: Subscription, signal: AbortSignal) {
    while (!signal.aborted) {
      let refused: string | undefined;
      try {
        for await (const inbox of this.#follow(environmentId, signal)) {
          if (signal.aborted) return;
          this.#update(subscription, {
            inbox,
            connected: true,
            failure: undefined,
            refused: undefined,
          });
        }
      } catch (error) {
        if (signal.aborted) return;
        refused = this.#refusalOf(error);
      }
      if (signal.aborted) return;
      if (refused) subscription.controller = undefined;
      this.#update(subscription, {
        connected: false,
        failure: {
          disconnectedAt:
            subscription.state.failure?.disconnectedAt ??
            (subscription.state.connected ? Date.now() : null),
        },
        refused,
        ...(refused && { inbox: undefined }),
      });
      if (refused || signal.aborted) return;
      await pause(this.#retryMs, signal);
    }
  }

  #update(subscription: Subscription, change: Partial<ComputerInbox>) {
    if (change.connected && !subscription.state.connected) subscription.token = Symbol();
    subscription.state = { ...subscription.state, ...change };
    this.#publish();
  }

  #publish() {
    this.#snapshot = [...this.#subscriptions.values()].map(({ state }) => state);
    for (const listener of this.#listeners) listener();
  }
}

function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}
