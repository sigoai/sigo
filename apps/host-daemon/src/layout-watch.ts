import { setTimeout as delay } from "node:timers/promises";

import {
  CoreIdentityChangedError,
  type CoreSession,
  type DocInvalidatedEvent,
} from "@sigo/environment/server";
import { paneTerminals, type VersionedLayout } from "@sigo/layout/contract";
import { readLayout } from "@sigo/layout/server";

// One layout push stream per core (SIGO-196 / SIGO-261 / SIGO-264):
// - All windows/tabs and Inbox attach to the shared `EnvironmentProjection.onDocInvalidated`,
//   with zero standalone document subscription connections.
// - On reconnect and `missed`, the shared event source triggers reconciliation so both local and Machine target layouts converge immediately.
// - Aborts upstream and deletes the feed when the last consumer leaves.

const LAYOUT_DOCUMENT = "herdr-app";
const RETRY_MIN_MS = 250;
const RETRY_MAX_MS = 5_000;
const MACHINE_POLL_MS = 5_000;

export interface SharedDocInvalidationSource {
  onDocInvalidated(listener: (event: DocInvalidatedEvent) => void): () => void;
}

export interface CoreSessionLookup {
  find(coreId: string, signal: AbortSignal): Promise<CoreSession | undefined>;
}

interface Feed {
  coreId: string;
  controller: AbortController;
  latest: VersionedLayout;
  waiters: Set<() => void>;
  done: boolean;
  subscribers: number;
}

export interface LayoutSubscription {
  snapshots: AsyncGenerator<VersionedLayout>;
  /** Release this consumer; idempotent, and closes the upstream listener when the last consumer leaves. */
  close(): void;
}

function wake(feed: Feed) {
  for (const waiter of feed.waiters) waiter();
}

function waitFor(feed: Feed, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      feed.waiters.delete(done);
      signal.removeEventListener("abort", done);
      resolve();
    };
    feed.waiters.add(done);
    signal.addEventListener("abort", done, { once: true });
  });
}

function placed({ value }: VersionedLayout): ReadonlySet<string> {
  return new Set(value?.spaces.flatMap(paneTerminals));
}

/**
 * Shared hub for layout push streams: coalesces subscriptions by coreId, driven solely by `SharedDocInvalidationSource`.
 * `subscribe` reads the current document first (throwing if core is absent so the endpoint returns 404/503), then attaches to the shared feed;
 * each subscription starts from the latest snapshot and receives only the newest one when lagging.
 */
export class LayoutWatchHub {
  readonly #feeds = new Map<string, Feed>();
  readonly #sharedEvents: SharedDocInvalidationSource;
  readonly #coreSessions: CoreSessionLookup | undefined;

  constructor(sharedEvents: SharedDocInvalidationSource, coreSessions?: CoreSessionLookup) {
    this.#sharedEvents = sharedEvents;
    this.#coreSessions = coreSessions;
  }

  /** Whether HTTP layout push is supported for this core (local core uses shared event source; Machine targets return 501 to avoid exhausting the browser HTTP/1.1 connection pool). */
  canWatch(core: CoreSession, _signal?: AbortSignal): boolean {
    return !core.machine;
  }

  /** Sync the latest snapshot to existing subscribers after an in-process layout write, avoiding redundant re-reads and keeping Machine target clients updated in real time. */
  notify(coreId: string, snapshot: VersionedLayout): void {
    const feed = this.#feeds.get(coreId);
    if (!feed || feed.done) return;
    if (snapshot.version > feed.latest.version) {
      feed.latest = snapshot;
      wake(feed);
    }
  }

  async subscribe(core: CoreSession, signal: AbortSignal): Promise<LayoutSubscription> {
    let feed = this.#feeds.get(core.coreId);
    if (!feed || feed.done) {
      // Do not leave a feed behind if the initial document read fails: the endpoint replies with layout_unavailable and the next request retries.
      const latest = await readLayout(core.documents(signal));
      // Keep only the first feed created when two requests arrive concurrently.
      const shared = this.#feeds.get(core.coreId);
      feed = shared && !shared.done ? shared : this.#create(core, latest);
    }
    const shared = feed;
    shared.subscribers += 1;
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      shared.subscribers -= 1;
      if (shared.subscribers > 0) return;
      if (this.#feeds.get(shared.coreId) === shared) this.#feeds.delete(shared.coreId);
      shared.done = true;
      shared.controller.abort();
      wake(shared);
    };
    async function* snapshots(this: void): AsyncGenerator<VersionedLayout> {
      let seen = -1;
      try {
        while (!signal.aborted) {
          if (shared.latest.version !== seen) {
            seen = shared.latest.version;
            yield shared.latest;
            continue;
          }
          if (shared.done) return;
          await waitFor(shared, signal);
        }
      } finally {
        close();
      }
    }
    return { snapshots: snapshots(), close };
  }

  /** Inbox and layout streams share document invalidation events; remote machines keep a low-frequency fallback poll alongside shared invalidation to catch external writes. */
  async *placements(core: CoreSession, signal: AbortSignal): AsyncGenerator<ReadonlySet<string>> {
    while (!signal.aborted) {
      const pollStop = new AbortController();
      try {
        const subscription = await this.subscribe(core, signal);
        const poller = core.machine
          ? this.#pollMachineLayout(core, AbortSignal.any([signal, pollStop.signal]))
          : undefined;
        try {
          for await (const snapshot of subscription.snapshots) yield placed(snapshot);
        } finally {
          pollStop.abort();
          subscription.close();
          await poller;
        }
      } catch {
        pollStop.abort();
        // Terminal facts can still be projected while layout is temporarily unreadable; pane ownership updates once it becomes readable again.
      }
      await delay(1_000, undefined, { signal });
    }
  }

  async #pollMachineLayout(core: CoreSession, signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try {
        await delay(MACHINE_POLL_MS, undefined, { signal });
      } catch {
        return;
      }
      if (signal.aborted) return;
      try {
        const latestCore = (await this.#coreSessions?.find(core.coreId, signal)) ?? core;
        const snapshot = await readLayout(latestCore.documents(signal));
        this.notify(core.coreId, snapshot);
      } catch {
        // Skip this round when the Machine target is temporarily unreachable; wait for recovery signal or next poll.
      }
    }
  }

  #create(core: CoreSession, latest: VersionedLayout): Feed {
    const controller = new AbortController();
    const feed: Feed = {
      coreId: core.coreId,
      controller,
      latest,
      waiters: new Set(),
      done: false,
      subscribers: 0,
    };
    this.#feeds.set(core.coreId, feed);
    this.#attachSharedInvalidation(core, feed, this.#sharedEvents);
    return feed;
  }

  #attachSharedInvalidation(
    initialCore: CoreSession,
    feed: Feed,
    sharedEvents: SharedDocInvalidationSource,
  ): void {
    const { signal } = feed.controller;
    let reading = false;
    let pending = false;
    let retryDelay = RETRY_MIN_MS;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    const clearRetry = () => {
      if (retryTimer !== undefined) {
        clearTimeout(retryTimer);
        retryTimer = undefined;
      }
    };

    const scheduleRead = () => {
      if (signal.aborted || feed.done) return;
      clearRetry();
      if (reading) {
        pending = true;
        return;
      }
      void runRead();
    };

    const runRead = async () => {
      if (reading || signal.aborted || feed.done) return;
      reading = true;
      try {
        while (!signal.aborted && !feed.done) {
          pending = false;
          try {
            // Prefer the latest generation session from CoreSessions on each re-read (reuses the new CoreRpcSession directly after reconnect with zero short-lived connection fallback).
            const activeCore = (await this.#coreSessions?.find(feed.coreId, signal)) ?? initialCore;
            const snapshot = await readLayout(activeCore.documents(signal));
            retryDelay = RETRY_MIN_MS;
            if (signal.aborted || feed.done) return;
            if (snapshot.version !== feed.latest.version) {
              feed.latest = snapshot;
              wake(feed);
            }
          } catch (error) {
            if (signal.aborted || feed.done) return;
            if (error instanceof CoreIdentityChangedError) {
              feed.done = true;
              if (this.#feeds.get(feed.coreId) === feed) this.#feeds.delete(feed.coreId);
              wake(feed);
              return;
            }
            const waitMs = retryDelay;
            retryDelay = Math.min(retryDelay * 2, RETRY_MAX_MS);
            clearRetry();
            retryTimer = setTimeout(() => {
              retryTimer = undefined;
              scheduleRead();
            }, waitMs);
            return;
          }
          if (!pending) return;
        }
      } finally {
        reading = false;
      }
    };

    const unsubscribe = sharedEvents.onDocInvalidated((event) => {
      if (signal.aborted || feed.done) return;
      if (event.coreId !== feed.coreId || event.docName !== LAYOUT_DOCUMENT) return;
      if (
        event.reason === "event" &&
        event.version !== undefined &&
        event.version <= feed.latest.version &&
        retryTimer === undefined
      ) {
        return;
      }
      scheduleRead();
    });

    signal.addEventListener(
      "abort",
      () => {
        clearRetry();
        unsubscribe();
        feed.done = true;
        wake(feed);
      },
      { once: true },
    );
  }
}
