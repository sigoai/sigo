import { describe, expect, test, vi } from "vitest";

import { AccountInboxStore, type InboxSnapshotCache } from "./inbox-projection.ts";

interface FakeInbox {
  readonly items: readonly string[];
}

class FakeStreams {
  readonly #queues = new Map<string, { push: (item: FakeInbox | Error) => void }>();

  follow = (environmentId: string, signal: AbortSignal): AsyncIterable<FakeInbox> => {
    const pending: (FakeInbox | Error)[] = [];
    let wake: (() => void) | undefined;
    this.#queues.set(environmentId, {
      push(item) {
        pending.push(item);
        wake?.();
      },
    });
    return {
      async *[Symbol.asyncIterator]() {
        while (!signal.aborted) {
          const item = pending.shift();
          if (item instanceof Error) throw item;
          if (item) {
            yield item;
            continue;
          }
          await new Promise<void>((resolve) => {
            wake = resolve;
            signal.addEventListener("abort", () => resolve(), { once: true });
          });
        }
      },
    };
  };

  push(environmentId: string, item: FakeInbox | Error): void {
    this.#queues.get(environmentId)?.push(item);
  }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function createDeferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("AccountInboxStore cache port", () => {
  test("hydrates cold-start offline computers from a synchronous cache without marking connected", () => {
    const stored = new Map<string, FakeInbox>([["vps", { items: ["Metrics API"] }]]);
    const cache: InboxSnapshotCache<FakeInbox> = {
      load: vi.fn((id: string) => stored.get(id)),
      save: vi.fn((id: string, inbox: FakeInbox) => {
        stored.set(id, inbox);
      }),
      remove: vi.fn((id: string) => {
        stored.delete(id);
      }),
    };
    const streams = new FakeStreams();
    const store = new AccountInboxStore<FakeInbox>(streams.follow, () => undefined, 10, cache);

    store.sync([{ id: "vps", name: "vps-tokyo", online: false }]);

    expect(cache.load).toHaveBeenCalledWith("vps");
    expect(store.snapshot()).toEqual([
      {
        computer: { id: "vps", name: "vps-tokyo", online: false },
        inbox: { items: ["Metrics API"] },
        connected: false,
        refused: undefined,
      },
    ]);
    store.dispose();
  });

  test("writes live snapshots to cache and overwrites cached state after reconnecting", async () => {
    const stored = new Map<string, FakeInbox>([["vps", { items: ["Stale task"] }]]);
    const cache: InboxSnapshotCache<FakeInbox> = {
      load: vi.fn((id: string) => stored.get(id)),
      save: vi.fn((id: string, inbox: FakeInbox) => {
        stored.set(id, inbox);
      }),
      remove: vi.fn((id: string) => {
        stored.delete(id);
      }),
    };
    const streams = new FakeStreams();
    const store = new AccountInboxStore<FakeInbox>(streams.follow, () => undefined, 10, cache);
    store.resume();
    store.sync([{ id: "vps", name: "vps-tokyo", online: false }]);
    expect(store.snapshot()[0]?.inbox).toEqual({ items: ["Stale task"] });

    store.sync([{ id: "vps", name: "vps-tokyo", online: true }]);
    streams.push("vps", { items: ["Live task"] });
    await tick();

    expect(store.snapshot()[0]?.connected).toBe(true);
    expect(store.snapshot()[0]?.inbox).toEqual({ items: ["Live task"] });
    expect(cache.save).toHaveBeenCalledWith("vps", { items: ["Live task"] });
    expect(stored.get("vps")).toEqual({ items: ["Live task"] });
    store.dispose();
  });

  test("does not let a late async cache load overwrite a live snapshot", async () => {
    const deferred = createDeferred<FakeInbox | undefined>();
    const cache: InboxSnapshotCache<FakeInbox> = {
      load: vi.fn(() => deferred.promise),
      save: vi.fn(),
      remove: vi.fn(),
    };
    const streams = new FakeStreams();
    const store = new AccountInboxStore<FakeInbox>(streams.follow, () => undefined, 10, cache);
    store.resume();
    store.sync([{ id: "vps", name: "vps-tokyo", online: false }]);

    store.sync([{ id: "vps", name: "vps-tokyo", online: true }]);
    streams.push("vps", { items: ["Fresh live"] });
    await tick();

    deferred.resolve({ items: ["Old cached"] });
    await tick();

    expect(store.snapshot()[0]?.inbox).toEqual({ items: ["Fresh live"] });
    store.dispose();
  });

  test("hydrates cold-start offline computers when an async cache load resolves", async () => {
    const deferred = createDeferred<FakeInbox | undefined>();
    const cache: InboxSnapshotCache<FakeInbox> = {
      load: vi.fn(() => deferred.promise),
      save: vi.fn(),
      remove: vi.fn(),
    };
    const streams = new FakeStreams();
    const store = new AccountInboxStore<FakeInbox>(streams.follow, () => undefined, 10, cache);
    store.sync([{ id: "vps", name: "vps-tokyo", online: false }]);
    expect(store.snapshot()[0]?.inbox).toBeUndefined();

    deferred.resolve({ items: ["Async cached"] });
    await tick();

    expect(store.snapshot()[0]?.inbox).toEqual({ items: ["Async cached"] });
    expect(store.snapshot()[0]?.connected).toBe(false);
    store.dispose();
  });

  test("removes cached snapshot when a computer disappears from sync, but preserves cache on dispose", async () => {
    const stored = new Map<string, FakeInbox>([
      ["mac", { items: ["Local work"] }],
      ["vps", { items: ["Remote work"] }],
    ]);
    const cache: InboxSnapshotCache<FakeInbox> = {
      load: vi.fn((id: string) => stored.get(id)),
      save: vi.fn((id: string, inbox: FakeInbox) => {
        stored.set(id, inbox);
      }),
      remove: vi.fn((id: string) => {
        stored.delete(id);
      }),
    };
    const streams = new FakeStreams();
    const store = new AccountInboxStore<FakeInbox>(streams.follow, () => undefined, 10, cache);
    store.sync([
      { id: "mac", name: "MacBook Pro", online: false },
      { id: "vps", name: "vps-tokyo", online: false },
    ]);

    store.sync([{ id: "mac", name: "MacBook Pro", online: false }]);
    expect(cache.remove).toHaveBeenCalledTimes(1);
    expect(cache.remove).toHaveBeenCalledWith("vps");
    expect(stored.has("vps")).toBe(false);
    expect(stored.has("mac")).toBe(true);

    store.dispose();
    expect(cache.remove).toHaveBeenCalledTimes(1);
    expect(stored.get("mac")).toEqual({ items: ["Local work"] });
  });

  test("removes cached snapshot when the computer refuses access", async () => {
    const stored = new Map<string, FakeInbox>([["vps", { items: ["Cached"] }]]);
    const cache: InboxSnapshotCache<FakeInbox> = {
      load: vi.fn((id: string) => stored.get(id)),
      save: vi.fn((id: string, inbox: FakeInbox) => {
        stored.set(id, inbox);
      }),
      remove: vi.fn((id: string) => {
        stored.delete(id);
      }),
    };
    const streams = new FakeStreams();
    const refusal = new Error("revoked");
    const store = new AccountInboxStore<FakeInbox>(
      streams.follow,
      (error) => (error === refusal ? "Access revoked" : undefined),
      10,
      cache,
    );
    store.resume();
    store.sync([{ id: "vps", name: "vps-tokyo", online: true }]);
    streams.push("vps", refusal);
    await tick();

    expect(store.snapshot()[0]?.refused).toBe("Access revoked");
    expect(store.snapshot()[0]?.inbox).toBeUndefined();
    expect(cache.remove).toHaveBeenCalledWith("vps");
    expect(stored.has("vps")).toBe(false);
    store.dispose();
  });
});
