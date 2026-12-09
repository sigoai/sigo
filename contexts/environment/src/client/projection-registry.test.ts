import { describe, expect, test, vi } from "vitest";

import { createProjectionRegistry, type ProjectionRegistryHooks } from "./projection-registry.ts";
import { EnvironmentProjectionStore, type EnvironmentRefusal } from "./projection-store.ts";

interface FakeConnection {
  readonly key: string;
  readonly access?: { readonly signal: AbortSignal };
}

class LeaseEnded extends Error {
  readonly reason: EnvironmentRefusal;
  constructor(reason: EnvironmentRefusal) {
    super(reason);
    this.reason = reason;
  }
}

function setup() {
  const tracked = new Map<AbortSignal, () => void>();
  const untrack = vi.fn<(signal: AbortSignal) => void>();
  const registry = createProjectionRegistry({
    keyOf: (connection: FakeConnection) => connection.key,
    accessOf: (connection) => connection.access,
    track(access, onEnd) {
      tracked.set(access.signal, onEnd);
      access.signal.addEventListener("abort", onEnd, { once: true });
      return () => {
        access.signal.removeEventListener("abort", onEnd);
        untrack(access.signal);
      };
    },
    refusalOf: (reason) => (reason instanceof LeaseEnded ? reason.reason : undefined),
    create: (_connection, hooks: ProjectionRegistryHooks) =>
      new EnvironmentProjectionStore({
        // The stream never yields, so store state only changes through registry calls.
        transport: {
          via: "relay",
          open: () => ({
            [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => undefined) }),
          }),
          classify: () => ({ kind: "transport" }),
        },
        onFirstRetain: hooks.onFirstRetain,
        onDispose: hooks.onDispose,
      }),
  });
  return { registry, tracked, untrack };
}

function leased(key: string): { connection: FakeConnection; lease: AbortController } {
  const lease = new AbortController();
  return { connection: { key, access: { signal: lease.signal } }, lease };
}

describe("createProjectionRegistry", () => {
  test("returns the same candidate per connection and commits it only on first retain", () => {
    const { registry } = setup();
    const connection: FakeConnection = { key: "env-1" };

    const store = registry.get(connection);

    expect(registry.get(connection)).toBe(store);
    expect(registry.peek(connection)).toBe(store);
    expect([...registry.committed()]).toEqual([]);

    const release = store.retain();
    expect([...registry.committed()]).toEqual([store]);
    release();
  });

  test("retires the previous committed store only after the replacement is retained", () => {
    const { registry } = setup();
    const first = registry.get({ key: "env-1" });
    const releaseFirst = first.retain();
    const dispose = vi.spyOn(first, "dispose");
    const retire = vi.spyOn(first, "retire");

    const second = registry.get({ key: "env-1" });
    expect(second).not.toBe(first);
    expect(retire).not.toHaveBeenCalled();
    expect([...registry.committed()]).toEqual([first]);

    const releaseSecond = second.retain();
    expect(retire).toHaveBeenCalledOnce();
    expect(dispose).not.toHaveBeenCalled();
    expect([...registry.committed()]).toEqual([second]);

    releaseFirst();
    expect(dispose).toHaveBeenCalledOnce();
    releaseSecond();
  });

  test("signs a committed store out with the mapped refusal when its lease aborts", () => {
    const { registry, untrack } = setup();
    const { connection, lease } = leased("env-1");
    const store = registry.get(connection);
    const release = store.retain();

    lease.abort(new LeaseEnded("device_revoked"));

    expect(store.getSnapshot()).toMatchObject({ status: "refused", refusal: "device_revoked" });
    release();
    registry.reset();
    expect(untrack).toHaveBeenCalledWith(lease.signal);
  });

  test("signs out without a refusal when the abort reason does not map", () => {
    const { registry } = setup();
    const { connection, lease } = leased("env-1");
    const store = registry.get(connection);
    const release = store.retain();

    lease.abort(new Error("signed out"));

    expect(store.getSnapshot()).toMatchObject({ status: "disconnected", refusal: undefined });
    release();
  });

  test("signs out immediately when the lease aborted before the first retain", () => {
    const { registry, tracked } = setup();
    const previous = registry.get({ key: "env-1" });
    const releasePrevious = previous.retain();
    const { connection, lease } = leased("env-1");
    lease.abort(new LeaseEnded("not_in_account"));

    const store = registry.get(connection);
    expect(store.getSnapshot()).toMatchObject({ status: "refused", refusal: "not_in_account" });

    const release = store.retain();
    expect(store.getSnapshot().status).toBe("refused");
    expect(tracked.has(lease.signal)).toBe(false);
    expect([...registry.committed()]).toEqual([previous]);
    release();
    releasePrevious();
  });

  test("reset disposes every committed store and forgets candidates", () => {
    const { registry } = setup();
    const one = registry.get({ key: "env-1" });
    const two = registry.get({ key: "env-2" });
    const releaseOne = one.retain();
    const releaseTwo = two.retain();
    const disposeOne = vi.spyOn(one, "dispose");
    const disposeTwo = vi.spyOn(two, "dispose");
    const connection: FakeConnection = { key: "env-3" };
    const candidate = registry.get(connection);

    registry.reset();

    expect(disposeOne).toHaveBeenCalledOnce();
    expect(disposeTwo).toHaveBeenCalledOnce();
    expect([...registry.committed()]).toEqual([]);
    expect(registry.peek(connection)).toBeUndefined();
    expect(registry.get(connection)).not.toBe(candidate);
    releaseOne();
    releaseTwo();
  });
});
