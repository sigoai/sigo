import { describe, expect, it, vi } from "vitest";

import { createAccessFenceLifecycle } from "./access-lifecycle.ts";
import {
  createAccessScopeCoordinator,
  type AccessScopeCleanup,
  type RemoteAccessScope,
} from "./access-scope.ts";
import { createAccessLifecycle } from "./query-lifecycle.ts";
import { queryKeys } from "./query-scope.ts";
import { createMemoryAccessFenceStore, createTestQueryClient } from "./testing.ts";

const origin = "https://service.example";
const environment: RemoteAccessScope = { origin, environmentId: "computer-1" };
const service: AccessScopeCleanup = { kind: "service", origin };
const environmentScope: AccessScopeCleanup = { kind: "environment", ...environment };

function setup(
  erase = vi.fn<(scope: AccessScopeCleanup) => Promise<void>>().mockResolvedValue(undefined),
  fences = createMemoryAccessFenceStore(),
) {
  const coordinator = createAccessScopeCoordinator(erase);
  return { erase, fences, coordinator, lifecycle: createAccessFenceLifecycle(coordinator, fences) };
}

function failingOnce() {
  return vi
    .fn<(scope: AccessScopeCleanup) => Promise<void>>()
    .mockRejectedValueOnce(new Error("Storage is locked."))
    .mockResolvedValue(undefined);
}

describe("createAccessFenceLifecycle", () => {
  it("marks the fence before the coordinator runs, even when the coordinator rejects", async () => {
    const { erase, fences, coordinator, lifecycle } = setup(
      vi.fn().mockRejectedValue(new Error("Storage is locked.")),
    );
    const seenByService: unknown[] = [];
    const seenByEnvironment: unknown[] = [];
    const clearService = coordinator.clearService;
    const clearEnvironment = coordinator.clearEnvironment;
    vi.spyOn(coordinator, "clearService").mockImplementation((value) => {
      seenByService.push(...fences.list().map(({ scope }) => scope));
      return clearService(value);
    });
    vi.spyOn(coordinator, "clearEnvironment").mockImplementation((scope, reason) => {
      seenByEnvironment.push(...fences.list().map(({ scope: listed }) => listed));
      return clearEnvironment(scope, reason);
    });
    const lease = coordinator.lease(environment);
    const reason = new Error("Grant rejected.");

    await expect(lifecycle.closeEnvironment(lease, reason)).resolves.toBeUndefined();
    await expect(lifecycle.closeService(origin)).resolves.toBeUndefined();

    expect(seenByEnvironment).toEqual([environmentScope]);
    expect(seenByService).toEqual([environmentScope, service]);
    expect(erase).toHaveBeenCalled();
    expect(fences.list()).toEqual([{ scope: environmentScope, reason }, { scope: service }]);
    expect(lease.signal.aborted).toBe(true);
  });

  it("retries a failed erase on the next authorize and only then clears the marker", async () => {
    const { erase, fences, lifecycle } = setup(failingOnce());

    await lifecycle.closeService(origin);
    expect(erase).toHaveBeenCalledTimes(1);
    expect(fences.list()).toEqual([{ scope: service }]);

    await lifecycle.authorizeService(origin);
    expect(erase).toHaveBeenCalledTimes(2);
    expect(fences.list()).toEqual([]);
  });

  it("keeps the marker when the erase fails again during authorize", async () => {
    const { fences, coordinator, lifecycle } = setup(
      vi.fn().mockRejectedValue(new Error("Storage is locked.")),
    );
    await lifecycle.closeEnvironment(coordinator.lease(environment));

    await expect(lifecycle.authorizeEnvironment(environment)).rejects.toThrow("Storage is locked.");
    expect(fences.list()).toEqual([{ scope: environmentScope }]);
    expect(coordinator.isClosed(environment)).toBe(true);
  });

  it("clears the marker only after the coordinator's authorize succeeds", async () => {
    const pendingErase = Promise.withResolvers<undefined>();
    const erase = vi
      .fn<(scope: AccessScopeCleanup) => Promise<void>>()
      .mockRejectedValueOnce(new Error("Storage is locked."))
      .mockReturnValueOnce(pendingErase.promise);
    const { fences, lifecycle } = setup(erase);
    await lifecycle.closeService(origin);

    const authorized = lifecycle.authorizeService(origin);
    await vi.waitFor(() => expect(erase).toHaveBeenCalledTimes(2));
    expect(fences.list()).toEqual([{ scope: service }]);

    pendingErase.resolve(undefined);
    await authorized;
    expect(fences.list()).toEqual([]);
  });

  it("rejects authorize and keeps the scope closed when the marker cannot be cleared", async () => {
    const { fences, coordinator, lifecycle } = setup();
    await lifecycle.closeService(origin);
    const failure = new Error("SQLite is locked.");
    vi.spyOn(fences, "markOpen").mockImplementationOnce(() => {
      throw failure;
    });

    await expect(lifecycle.authorizeService(origin)).rejects.toBe(failure);
    expect(fences.list()).toEqual([{ scope: service }]);
    expect(coordinator.isClosed(environment)).toBe(true);

    await lifecycle.authorizeService(origin);
    expect(fences.list()).toEqual([]);
    expect(coordinator.isClosed(environment)).toBe(false);
  });

  it("commits a new owner behind the fence and restores the durable marker on failure", async () => {
    const { fences, coordinator, lifecycle } = setup();
    await lifecycle.closeService(origin);
    const failure = new Error("Could not save the new owner.");
    const activate = vi.fn(() => {
      expect(coordinator.isClosed(environment)).toBe(true);
    });
    vi.spyOn(fences, "markOpen").mockImplementationOnce(() => {
      throw failure;
    });

    await expect(lifecycle.authorizeService(origin, activate)).rejects.toBe(failure);
    expect(activate).not.toHaveBeenCalled();
    activate.mockImplementationOnce(() => {
      expect(coordinator.isClosed(environment)).toBe(true);
      throw failure;
    });

    await expect(lifecycle.authorizeService(origin, activate)).rejects.toBe(failure);
    expect(fences.list()).toEqual([{ scope: service }]);
    expect(coordinator.isClosed(environment)).toBe(true);

    await lifecycle.authorizeService(origin, activate);
    expect(activate).toHaveBeenCalledTimes(2);
    expect(fences.list()).toEqual([]);
    expect(coordinator.isClosed(environment)).toBe(false);
  });

  it("replays a close recorded by an earlier process before authorizing", async () => {
    const { erase, fences, lifecycle } = setup(
      undefined,
      createMemoryAccessFenceStore([{ scope: environmentScope }]),
    );

    await lifecycle.authorizeEnvironment(environment);
    expect(erase).toHaveBeenCalledWith(environmentScope, [environmentScope]);
    expect(fences.list()).toEqual([]);
  });

  it("does not clear a marker written by a same-scope close that raced the authorize", async () => {
    const pendingErase = Promise.withResolvers<undefined>();
    const erase = vi
      .fn<(scope: AccessScopeCleanup) => Promise<void>>()
      .mockReturnValueOnce(pendingErase.promise)
      .mockResolvedValue(undefined);
    const { fences, coordinator, lifecycle } = setup(erase);
    const stop = lifecycle.restore();
    void lifecycle.closeEnvironment(coordinator.lease(environment));

    const authorized = lifecycle.authorizeEnvironment(environment);
    // Another tab closes the same Environment while this authorization waits for the erase.
    fences.changeExternally(environmentScope, "closed");
    pendingErase.resolve(undefined);
    await authorized;

    expect(fences.list()).toEqual([{ scope: environmentScope }]);
    expect(coordinator.isClosed(environment)).toBe(true);
    stop();
  });

  it("re-runs the cleanup for every listed scope on restore", async () => {
    const other: RemoteAccessScope = { origin: "https://other.example", environmentId: "c-2" };
    const reason = new Error("Grant rejected.");
    const { erase, coordinator, lifecycle } = setup(
      undefined,
      createMemoryAccessFenceStore([
        { scope: service },
        { scope: { kind: "environment", ...other }, reason },
      ]),
    );

    const stop = lifecycle.restore();
    await vi.waitFor(() => expect(erase).toHaveBeenCalledTimes(2));
    expect(erase).toHaveBeenCalledWith(service, []);
    expect(erase).toHaveBeenCalledWith({ kind: "environment", ...other }, [
      { kind: "environment", ...other },
    ]);
    expect(coordinator.isClosed(environment)).toBe(true);
    expect(coordinator.lease(other).signal.reason).toBe(reason);
    stop();
  });

  it("does nothing when closeEnvironment receives an aborted lease", async () => {
    const { erase, fences, coordinator, lifecycle } = setup();
    const lease = coordinator.lease(environment);
    await lifecycle.closeService(origin);
    await lifecycle.authorizeService(origin);
    erase.mockClear();
    const clearEnvironment = vi.spyOn(coordinator, "clearEnvironment");
    const markClosed = vi.spyOn(fences, "markClosed");

    await lifecycle.closeEnvironment(lease);

    expect(lease.signal.aborted).toBe(true);
    expect(markClosed).not.toHaveBeenCalled();
    expect(clearEnvironment).not.toHaveBeenCalled();
    expect(erase).not.toHaveBeenCalled();
    expect(fences.list()).toEqual([]);
  });

  it("closes the in-memory leases on an external closed change and reopens on open", async () => {
    const { erase, fences, coordinator, lifecycle } = setup();
    const stop = lifecycle.restore();
    const lease = coordinator.lease(environment);

    fences.changeExternally(service, "closed");
    expect(lease.signal.aborted).toBe(true);
    expect(coordinator.isClosed(environment)).toBe(true);
    await vi.waitFor(() => expect(erase).toHaveBeenCalledWith(service, [environment]));

    fences.changeExternally(service, "open");
    await vi.waitFor(() => expect(coordinator.isClosed(environment)).toBe(false));
    expect(coordinator.lease(environment).signal.aborted).toBe(false);

    stop();
    fences.changeExternally(service, "closed");
    expect(coordinator.isClosed(environment)).toBe(false);
  });

  it("removes a closed scope's queries once bound to a query client", async () => {
    const coordinator = createAccessScopeCoordinator(async () => undefined);
    const lifecycle = createAccessLifecycle(coordinator, createMemoryAccessFenceStore());
    const client = createTestQueryClient();
    const keep = vi.fn(() => false);
    const unbind = lifecycle.bindQueries(client, [{ keep }]);
    client.setQueryData(queryKeys.service(origin, "account"), "account");
    client.setQueryData(queryKeys.host("preferences"), "preferences");

    await lifecycle.closeService(origin);

    expect(client.getQueryData(queryKeys.service(origin, "account"))).toBeUndefined();
    expect(client.getQueryData(queryKeys.host("preferences"))).toBe("preferences");
    expect(keep).toHaveBeenCalled();

    unbind();
    client.setQueryData(queryKeys.service(origin, "account"), "account");
    await lifecycle.closeService(origin);
    await lifecycle.authorizeService(origin);
    await lifecycle.closeService(origin);
    expect(client.getQueryData(queryKeys.service(origin, "account"))).toBe("account");
    client.clear();
  });

  it("keeps a scope closed when the same scope closes again during an authorize", async () => {
    const pendingErase = Promise.withResolvers<undefined>();
    const erase = vi
      .fn<(scope: AccessScopeCleanup) => Promise<void>>()
      .mockRejectedValueOnce(new Error("Storage is locked."))
      .mockReturnValueOnce(pendingErase.promise)
      .mockResolvedValue(undefined);
    const { fences, coordinator, lifecycle } = setup(erase);
    await lifecycle.closeService(origin);

    const authorized = lifecycle.authorizeService(origin);
    await vi.waitFor(() => expect(erase).toHaveBeenCalledTimes(2));
    void lifecycle.closeService(origin);
    pendingErase.resolve(undefined);
    await authorized;

    expect(fences.list()).toEqual([{ scope: service }]);
    expect(coordinator.isClosed(environment)).toBe(true);
    expect(coordinator.lease(environment).signal.aborted).toBe(true);
    // The scope never reopened, so the erase that was in flight covers the second close.
    expect(erase).toHaveBeenCalledTimes(2);

    await lifecycle.authorizeService(origin);
    expect(fences.list()).toEqual([]);
    expect(coordinator.isClosed(environment)).toBe(false);
  });

  it("opens a scope when a second authorize follows a close that superseded the first", async () => {
    const pendingErase = Promise.withResolvers<undefined>();
    const erase = vi
      .fn<(scope: AccessScopeCleanup) => Promise<void>>()
      .mockReturnValueOnce(pendingErase.promise)
      .mockResolvedValue(undefined);
    const { fences, coordinator, lifecycle } = setup(erase);
    void lifecycle.closeService(origin);

    const first = lifecycle.authorizeService(origin);
    void lifecycle.closeService(origin);
    const second = lifecycle.authorizeService(origin);
    pendingErase.resolve(undefined);

    await expect(first).resolves.toBeUndefined();
    await expect(second).resolves.toBeUndefined();
    expect(fences.list()).toEqual([]);
    expect(coordinator.isClosed(environment)).toBe(false);
    expect(coordinator.lease(environment).signal.aborted).toBe(false);
  });

  it("never opens a scope whose authorize a close superseded", async () => {
    const pendingErase = Promise.withResolvers<undefined>();
    const erase = vi
      .fn<(scope: AccessScopeCleanup) => Promise<void>>()
      .mockReturnValueOnce(pendingErase.promise)
      .mockResolvedValue(undefined);
    const { fences, coordinator, lifecycle } = setup(erase);
    const seen: boolean[] = [];
    const authorizeService = coordinator.authorizeService;
    vi.spyOn(coordinator, "authorizeService").mockImplementation((value, beforeOpen) => {
      const settled = () => void seen.push(coordinator.isClosed(environment));
      const pending = authorizeService(value, beforeOpen);
      pending.then(settled, settled);
      return pending;
    });
    void lifecycle.closeService(origin);

    const authorized = lifecycle.authorizeService(origin);
    void lifecycle.closeService(origin);
    pendingErase.resolve(undefined);

    await expect(authorized).resolves.toBeUndefined();
    expect(seen).toEqual([true]);
    expect(coordinator.isClosed(environment)).toBe(true);
    expect(fences.list()).toEqual([{ scope: service }]);
  });

  it("ignores an external open for a scope this lifecycle does not know is closed", async () => {
    const { fences, coordinator, lifecycle } = setup();
    const stop = lifecycle.restore();
    const authorizeService = vi.spyOn(coordinator, "authorizeService");
    const markOpen = vi.spyOn(fences, "markOpen");

    fences.changeExternally(service, "open");
    await lifecycle.closeService(origin);
    await lifecycle.authorizeService(origin);
    authorizeService.mockClear();
    markOpen.mockClear();
    fences.changeExternally(service, "open");
    await Promise.resolve();

    expect(authorizeService).not.toHaveBeenCalled();
    expect(markOpen).not.toHaveBeenCalled();
    stop();
  });

  it("subscribes once however often restore is called", () => {
    const { fences, coordinator, lifecycle } = setup();
    const subscribe = vi.spyOn(fences, "subscribe");

    const stop = lifecycle.restore();
    expect(lifecycle.restore()).toBe(stop);
    expect(subscribe).toHaveBeenCalledTimes(1);

    stop();
    fences.changeExternally(service, "closed");
    expect(coordinator.isClosed(environment)).toBe(false);
    const restarted = lifecycle.restore();
    expect(subscribe).toHaveBeenCalledTimes(2);
    restarted();
  });

  it("never throws synchronously from a close when the coordinator throws", async () => {
    const fences = createMemoryAccessFenceStore();
    const fail = () => {
      throw new Error("Coordinator unavailable.");
    };
    const lifecycle = createAccessFenceLifecycle(
      {
        clearService: fail,
        clearEnvironment: fail,
        authorizeService: async () => undefined,
        authorizeEnvironment: async () => undefined,
      },
      fences,
    );
    const lease = { scope: environment, signal: new AbortController().signal };

    await expect(lifecycle.closeService(origin)).resolves.toBeUndefined();
    await expect(lifecycle.closeEnvironment(lease)).resolves.toBeUndefined();
    expect(fences.list()).toEqual([{ scope: service }, { scope: environmentScope }]);
  });
});
