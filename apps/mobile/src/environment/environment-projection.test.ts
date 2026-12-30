import type {
  EnvironmentStreamEvent,
  LocalCoreStatus,
  MachineTargetStatus,
} from "@sigo/environment/contract";
import { TopicUnavailable } from "@sigo/relay/channel-client";
import { afterEach, describe, expect, it, vi } from "vitest";

import * as storage from "../security/offline-snapshot.ts";
import { fakeEnvironmentConnection } from "../test/environment-connection.ts";
import { EnvironmentError, type EnvironmentConnection } from "./connection.ts";
import {
  createMobileProjectionStore,
  getEnvironmentProjectionStore,
  toMobileProjection,
  resetEnvironmentProjectionStores,
} from "./environment-projection-store.ts";
import { AccessRefused, ApprovalPending } from "./join.ts";

vi.mock("react-native", () => ({ Platform: { OS: "web" } }));

const LOCAL_CONNECTED: LocalCoreStatus = {
  state: "connected",
  generation: 1,
  freshness: "fresh",
  lastSyncedAt: 1_000,
};

function snapshotEvent(
  overrides: Partial<Extract<EnvironmentStreamEvent, { kind: "snapshot" }>> = {},
): Extract<EnvironmentStreamEvent, { kind: "snapshot" }> {
  return {
    kind: "snapshot",
    revision: 1,
    generation: 1,
    reason: "initial",
    localCore: LOCAL_CONNECTED,
    machines: [],
    directory: {
      environmentId: "env-1",
      name: "MacBook Pro",
      freshness: "fresh",
      coreStatus: LOCAL_CONNECTED,
      cores: [
        {
          coreId: "core-local",
          name: "默认 core",
          freshness: "fresh",
          terminals: [{ terminalId: "t1", name: "shell", title: "zsh", state: "live" }],
        },
      ],
    },
    ...overrides,
  };
}

class ControlledEventStream {
  readonly #queue: EnvironmentStreamEvent[] = [];
  #ended = false;
  #error: unknown;
  #wake: (() => void) | undefined;
  aborted = false;

  push(event: EnvironmentStreamEvent): void {
    this.#queue.push(event);
    this.#wake?.();
  }

  end(): void {
    this.#ended = true;
    this.#wake?.();
  }

  fail(error: unknown): void {
    this.#error = error;
    this.#ended = true;
    this.#wake?.();
  }

  async *events(signal: AbortSignal): AsyncGenerator<EnvironmentStreamEvent> {
    const onAbort = () => {
      this.aborted = true;
      this.#wake?.();
    };
    if (signal.aborted) {
      this.aborted = true;
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      for (;;) {
        const next = this.#queue.shift();
        if (next !== undefined) {
          yield next;
          continue;
        }
        if (signal.aborted) return;
        if (this.#ended) {
          if (this.#error !== undefined) throw this.#error;
          return;
        }
        await new Promise<void>((resolve) => {
          this.#wake = resolve;
        });
        this.#wake = undefined;
      }
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }
}

function fakeConnection(overrides: Partial<EnvironmentConnection> = {}): EnvironmentConnection & {
  joinMock: ReturnType<typeof vi.fn>;
} {
  const joinMock = vi.fn<EnvironmentConnection["join"]>().mockResolvedValue(undefined);
  return {
    ...fakeEnvironmentConnection({
      id: "relay:test|env-1",
      join: (signal) => joinMock(signal),
      ...overrides,
    }),
    joinMock,
  };
}

/**
 * Poll until the condition holds instead of sleeping a fixed duration. The default 1s cap trips early under load (SIGO-307);
 * keep this cap strictly as a hang guard inside the 15s test timeout so it fails first with the latest assertion.
 */
const UNTIL = { timeout: 12_000, interval: 5 } as const;

async function flush(turns = 4): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

describe("MobileEnvironmentProjectionStore", () => {
  afterEach(() => {
    resetEnvironmentProjectionStores();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("keeps the offline snapshot when the first reader is cancelled during storage access", async () => {
    const pending = Promise.withResolvers<{ value: unknown; savedAt: number }>();
    const read = vi.fn(() => pending.promise);
    vi.spyOn(storage, "mobileOfflineSnapshot").mockReturnValue({
      read,
      save: vi.fn(),
      remove: vi.fn(),
    });
    const topic = vi.fn<EnvironmentConnection["topic"]>(async function* () {});
    const store = createMobileProjectionStore(fakeConnection({ topic }));
    const release = store.retain();
    try {
      store.retry();
      expect(read).toHaveBeenCalledTimes(1);
      const savedAt = Date.now();
      pending.resolve({ value: snapshotEvent(), savedAt });
      await vi.waitFor(() => expect(topic).toHaveBeenCalledTimes(1), UNTIL);
      expect(store.getSnapshot().offlineSnapshotAt).toBe(savedAt);
    } finally {
      release();
    }
  });

  it("接收首帧快照与增量 delta/status/heartbeat", async () => {
    const stream = new ControlledEventStream();
    const subscribe = vi.fn((_conn: EnvironmentConnection, signal: AbortSignal) =>
      stream.events(signal),
    );
    const connection = fakeConnection();
    const store = createMobileProjectionStore(connection, {
      subscribe,
      retryMinMs: 20,
      retryMaxMs: 40,
    });

    const release = store.retain();
    await flush();

    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(toMobileProjection(store.getSnapshot()).phase).toBe("loading");

    stream.push(snapshotEvent());
    await flush();

    expect(toMobileProjection(store.getSnapshot()).phase).toBe("ready");
    expect(toMobileProjection(store.getSnapshot()).transport).toBe("connected");
    expect(toMobileProjection(store.getSnapshot()).projection?.revision).toBe(1);
    expect(
      toMobileProjection(store.getSnapshot()).projection?.directory.cores[0]?.terminals,
    ).toHaveLength(1);

    // Incrementally add a new terminal
    stream.push({
      kind: "delta",
      revision: 2,
      generation: 1,
      coreId: "core-local",
      upserts: [{ terminalId: "t2", name: "dev", title: "pnpm dev", state: "live" }],
    });
    await flush();

    expect(toMobileProjection(store.getSnapshot()).projection?.revision).toBe(2);
    expect(
      toMobileProjection(store.getSnapshot()).projection?.directory.cores[0]?.terminals.map(
        (t) => t.terminalId,
      ),
    ).toEqual(["t1", "t2"]);

    // Status-only update for Machine target state and local core freshness
    const machineDown: MachineTargetStatus = {
      id: "machine-a",
      name: "alpha",
      sourceCoreId: "core-local",
      state: "unreachable",
      freshness: "stale",
      since: 2_000,
      why: "ssh closed",
      host: "alpha.internal",
      version: "0.1.22",
    };
    stream.push({
      kind: "status",
      revision: 3,
      generation: 1,
      localCore: { ...LOCAL_CONNECTED, freshness: "stale" },
      freshness: "stale",
      machines: [machineDown],
    });
    await flush();

    expect(toMobileProjection(store.getSnapshot()).projection?.localCore.freshness).toBe("stale");
    expect(toMobileProjection(store.getSnapshot()).projection?.machines[0]?.state).toBe(
      "unreachable",
    );

    // Normal heartbeat does not trigger resync
    stream.push({ kind: "heartbeat", revision: 3, generation: 1, at: 3_000 });
    await flush();
    expect(subscribe).toHaveBeenCalledTimes(1);

    release();
  });

  it("消费落后（跳号增量）立即重连并从新快照恢复", async () => {
    const first = new ControlledEventStream();
    const second = new ControlledEventStream();
    let calls = 0;
    const subscribe = vi.fn((_conn: EnvironmentConnection, signal: AbortSignal) => {
      calls += 1;
      return (calls === 1 ? first : second).events(signal);
    });
    const store = createMobileProjectionStore(fakeConnection(), {
      subscribe,
      retryMinMs: 5_000,
      retryMaxMs: 10_000,
    });

    const release = store.retain();
    await flush();
    first.push(snapshotEvent({ revision: 1, generation: 1 }));
    await flush();

    // Out-of-order delta (revision 5 != 2) triggers resyncRequired
    first.push({
      kind: "delta",
      revision: 5,
      generation: 1,
      coreId: "core-local",
      upserts: [{ terminalId: "t9", name: "late", title: "", state: "live" }],
    });
    await flush();

    expect(subscribe).toHaveBeenCalledTimes(2);
    second.push(
      snapshotEvent({
        revision: 6,
        generation: 1,
        reason: "lagged",
        directory: {
          environmentId: "env-1",
          name: "MacBook Pro",
          freshness: "fresh",
          coreStatus: LOCAL_CONNECTED,
          cores: [
            {
              coreId: "core-local",
              name: "默认 core",
              freshness: "fresh",
              terminals: [
                { terminalId: "t1", name: "shell", title: "zsh", state: "live" },
                { terminalId: "t9", name: "late", title: "", state: "live" },
              ],
            },
          ],
        },
      }),
    );
    await flush();

    expect(toMobileProjection(store.getSnapshot()).projection?.revision).toBe(6);
    expect(
      toMobileProjection(store.getSnapshot()).projection?.directory.cores[0]?.terminals.map(
        (t) => t.terminalId,
      ),
    ).toEqual(["t1", "t9"]);

    release();
  });

  it("前后台切换：进后台安全中止流并保留快照，回前台立即重连收新快照对齐", async () => {
    const first = new ControlledEventStream();
    const second = new ControlledEventStream();
    let calls = 0;
    const subscribe = vi.fn((_conn: EnvironmentConnection, signal: AbortSignal) => {
      calls += 1;
      return (calls === 1 ? first : second).events(signal);
    });
    const store = createMobileProjectionStore(fakeConnection(), {
      subscribe,
      retryMinMs: 5_000,
    });

    const release1 = store.retain();
    await flush();
    first.push(snapshotEvent({ revision: 1, generation: 1 }));
    await flush();
    expect(toMobileProjection(store.getSnapshot()).phase).toBe("ready");
    expect(first.aborted).toBe(false);

    // Backgrounding (all subscribers released)
    release1();
    await flush();
    expect(first.aborted).toBe(true);
    // Retain the latest projection snapshot without entering failed state
    expect(toMobileProjection(store.getSnapshot()).phase).toBe("ready");
    expect(
      toMobileProjection(store.getSnapshot()).projection?.directory.cores[0]?.terminals[0]
        ?.terminalId,
    ).toBe("t1");

    // Foregrounding re-subscribes
    const release2 = store.retain();
    await flush();
    expect(subscribe).toHaveBeenCalledTimes(2);

    second.push(
      snapshotEvent({
        revision: 3,
        generation: 2,
        reason: "reconnect",
        directory: {
          environmentId: "env-1",
          name: "MacBook Pro",
          freshness: "fresh",
          coreStatus: { ...LOCAL_CONNECTED, generation: 2 },
          cores: [
            {
              coreId: "core-local",
              name: "默认 core",
              freshness: "fresh",
              terminals: [{ terminalId: "t2", name: "after-resume", title: "", state: "live" }],
            },
          ],
        },
      }),
    );
    await flush();

    expect(toMobileProjection(store.getSnapshot()).projection?.generation).toBe(2);
    expect(
      toMobileProjection(store.getSnapshot()).projection?.directory.cores[0]?.terminals[0]
        ?.terminalId,
    ).toBe("t2");
    expect(toMobileProjection(store.getSnapshot()).transport).toBe("connected");

    release2();
  });

  it("网络恢复时立即唤醒退避重连，不等退避到期", async () => {
    const first = new ControlledEventStream();
    const second = new ControlledEventStream();
    let calls = 0;
    const subscribe = vi.fn((_conn: EnvironmentConnection, signal: AbortSignal) => {
      calls += 1;
      return (calls === 1 ? first : second).events(signal);
    });
    const store = createMobileProjectionStore(fakeConnection(), {
      subscribe,
      retryMinMs: 30_000,
      retryMaxMs: 30_000,
    });

    const release = store.retain();
    await flush();
    first.push(snapshotEvent());
    await flush();

    // Simulate environment transport drop
    first.fail(new Error("relay socket dropped"));
    await flush();

    expect(toMobileProjection(store.getSnapshot()).phase).toBe("ready");
    expect(toMobileProjection(store.getSnapshot()).transport).toBe("reconnecting");
    expect(toMobileProjection(store.getSnapshot()).projection?.directory.cores).toHaveLength(1);
    expect(subscribe).toHaveBeenCalledTimes(1);

    // Wake up on network recovery
    store.reconnect();
    await flush();
    expect(subscribe).toHaveBeenCalledTimes(2);

    second.push(snapshotEvent({ revision: 2, reason: "reconnect" }));
    await flush();

    expect(toMobileProjection(store.getSnapshot()).transport).toBe("connected");
    expect(toMobileProjection(store.getSnapshot()).recoveries).toBe(1);
    release();
  });

  it.each([
    { termination: "clean EOF", error: undefined },
    { termination: "Relay interruption", error: new Error("Relay disconnected") },
  ])(
    "clears a revoked device's projection after $termination and never reconnects",
    async ({ error }) => {
      const first = new ControlledEventStream();
      const subscribe = vi.fn((_conn: EnvironmentConnection, signal: AbortSignal) =>
        first.events(signal),
      );
      const connection = fakeConnection();
      connection.joinMock.mockRejectedValue(new AccessRefused("device_revoked"));

      const store = createMobileProjectionStore(connection, {
        subscribe,
        retryMinMs: 10,
        retryMaxMs: 20,
      });

      const release = store.retain();
      await flush();
      first.push(snapshotEvent());
      await flush();
      expect(toMobileProjection(store.getSnapshot()).phase).toBe("ready");
      expect(toMobileProjection(store.getSnapshot()).projection).toBeDefined();

      if (error) first.fail(error);
      else first.end();
      await flush(8);

      expect(toMobileProjection(store.getSnapshot()).phase).toBe("refused");
      expect(toMobileProjection(store.getSnapshot()).refusal).toBe("device_revoked");
      expect(toMobileProjection(store.getSnapshot()).transport).toBe("unauthorized");
      expect(toMobileProjection(store.getSnapshot()).projection).toBeUndefined();

      // Wait briefly and toggle foreground/background; must never re-subscribe
      await new Promise((resolve) => setTimeout(resolve, 40));
      release();
      const releaseAgain = store.retain();
      await flush();
      expect(subscribe).toHaveBeenCalledTimes(1);
      releaseAgain();
    },
  );

  it("请求返回 401 或 AccessRefused 时立即停止订阅并清除目录", async () => {
    const subscribe = vi.fn(async function* () {
      yield* [];
      throw new EnvironmentError(401);
    });
    const store = createMobileProjectionStore(fakeConnection(), {
      subscribe,
      retryMinMs: 10,
    });

    const release = store.retain();
    await flush();

    expect(toMobileProjection(store.getSnapshot()).phase).toBe("refused");
    expect(toMobileProjection(store.getSnapshot()).refusal).toBe("grant_rejected");
    expect(toMobileProjection(store.getSnapshot()).transport).toBe("unauthorized");
    expect(toMobileProjection(store.getSnapshot()).projection).toBeUndefined();

    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(subscribe).toHaveBeenCalledTimes(1);
    release();
  });

  it("等待批准流程：ApprovalPending 进入 waiting，按 APPROVAL_POLL_MS 轮询 /api/approval，批准后立即接入流", async () => {
    const stream = new ControlledEventStream();
    let subCalls = 0;
    const subscribe = vi.fn(async function* (_conn: EnvironmentConnection, signal: AbortSignal) {
      subCalls += 1;
      if (subCalls === 1) {
        throw new ApprovalPending({ code: "AB12-CD34", expiresAt: 5_000 });
      }
      yield* stream.events(signal);
    });
    let approvalCalls = 0;
    // Gate the first poll so the initial waiting assertion is not raced by the 10ms poll under machine load
    let openGate = () => {};
    const gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    const readApproval = vi.fn(async () => {
      approvalCalls += 1;
      if (approvalCalls === 1) {
        await gate;
        return { state: "pending" as const, expiresAt: 6_000 };
      }
      return { state: "approved" as const };
    });

    const store = createMobileProjectionStore(fakeConnection(), {
      subscribe,
      readApproval,
      approvalPollMs: 10,
      retryMinMs: 10,
    });

    const release = store.retain();
    await flush();
    expect(toMobileProjection(store.getSnapshot()).phase).toBe("waiting");
    expect(toMobileProjection(store.getSnapshot()).waiting).toEqual({
      code: "AB12-CD34",
      expiresAt: 5_000,
    });

    openGate();
    await vi.waitFor(() => expect(subscribe).toHaveBeenCalledTimes(2), UNTIL);
    await flush();

    expect(readApproval).toHaveBeenCalledTimes(2);
    expect(subscribe).toHaveBeenCalledTimes(2);
    stream.push(snapshotEvent());
    await flush();

    expect(toMobileProjection(store.getSnapshot()).phase).toBe("ready");
    expect(toMobileProjection(store.getSnapshot()).waiting).toBeUndefined();
    release();
  });

  it("等待批准被拒绝时进入 approval_denied 并停止轮询", async () => {
    const subscribe = vi.fn(async function* () {
      yield* [];
      throw new ApprovalPending({ code: "AB12-CD34", expiresAt: 5_000 });
    });
    const readApproval = vi.fn(async () => ({ state: "denied" as const }));

    const store = createMobileProjectionStore(fakeConnection(), {
      subscribe,
      readApproval,
      approvalPollMs: 10,
    });

    const release = store.retain();
    await vi.waitFor(
      () => expect(toMobileProjection(store.getSnapshot()).phase).toBe("refused"),
      UNTIL,
    );
    await flush();

    expect(toMobileProjection(store.getSnapshot()).phase).toBe("refused");
    expect(toMobileProjection(store.getSnapshot()).refusal).toBe("approval_denied");
    expect(readApproval).toHaveBeenCalledTimes(1);
    expect(subscribe).toHaveBeenCalledTimes(1);
    release();
  });

  it("多消费者（如 Spaces 与终端页）共享同一条投影流，全部释放后才中止流", async () => {
    const stream = new ControlledEventStream();
    const subscribe = vi.fn((_conn: EnvironmentConnection, signal: AbortSignal) =>
      stream.events(signal),
    );
    const store = createMobileProjectionStore(fakeConnection(), { subscribe });

    const releaseSpaces = store.retain();
    const releaseTerminal = store.retain();
    await flush();
    stream.push(snapshotEvent());
    await flush();

    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(stream.aborted).toBe(false);

    // Switch to full-screen terminal, Spaces releases retention: terminal is still active so stream must stay open
    releaseSpaces();
    await flush();
    expect(stream.aborted).toBe(false);

    // Backgrounded, terminal also releases retention: immediately abort stream to save battery
    releaseTerminal();
    await flush();
    expect(stream.aborted).toBe(true);
  });

  it("首连遇到 core_unavailable 时归因为 local_core 失联而非中继断链，并按退避持续重连直到恢复（Spec A3）", async () => {
    const stream = new ControlledEventStream();
    let attempts = 0;
    const subscribe = vi.fn(async function* (_conn: EnvironmentConnection, signal: AbortSignal) {
      attempts += 1;
      if (attempts <= 2) {
        throw new TopicUnavailable();
      }
      yield* stream.events(signal);
    });
    const store = createMobileProjectionStore(fakeConnection(), {
      subscribe,
      retryMinMs: 15,
      retryMaxMs: 30,
    });

    const release = store.retain();
    await flush();

    // First core_unavailable: do not enter failed or attribute to relay_disconnected; mark coreUnavailable and keep retrying with backoff
    expect(toMobileProjection(store.getSnapshot()).phase).toBe("loading");
    expect(toMobileProjection(store.getSnapshot()).transport).toBe("connected");
    expect(toMobileProjection(store.getSnapshot()).coreUnavailable).toBe(true);

    // Wait for automatic backoff retry to reach the 3rd attempt and receive the initial snapshot
    await vi.waitFor(() => expect(subscribe).toHaveBeenCalledTimes(3), UNTIL);

    stream.push(snapshotEvent());
    await flush();

    expect(toMobileProjection(store.getSnapshot()).phase).toBe("ready");
    expect(toMobileProjection(store.getSnapshot()).transport).toBe("connected");
    expect(toMobileProjection(store.getSnapshot()).coreUnavailable).toBe(false);
    expect(
      toMobileProjection(store.getSnapshot()).projection?.directory.cores[0]?.terminals[0]
        ?.terminalId,
    ).toBe("t1");
    release();
  });
});

it("keeps the committed projection while a prospective connection is never retained", async () => {
  const topic = vi.fn<EnvironmentConnection["topic"]>(async function* () {});
  const first = fakeConnection({ topic });
  const current = getEnvironmentProjectionStore(first);
  const stop = current.retain();
  try {
    await expect.poll(() => topic).toHaveBeenCalled();
    const next = getEnvironmentProjectionStore(fakeConnection());
    expect(next).not.toBe(current);
    await flush();
    const received = vi.fn();
    const stopWatching = current.view.subscribe(received);
    try {
      current.signOut("device_revoked");
      expect(received).toHaveBeenCalledOnce();
      expect(current.getSnapshot().refusal).toBe("device_revoked");
    } finally {
      stopWatching();
    }
  } finally {
    stop();
  }
  resetEnvironmentProjectionStores();
});
