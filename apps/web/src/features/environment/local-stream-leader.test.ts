import { afterEach, describe, expect, test, vi } from "vitest";

import {
  startLocalStreamCoordinator,
  type SharedLocalProjectionState,
} from "./local-stream-leader.ts";

/**
 * Poll until the condition holds instead of sleeping a fixed duration. The default 1s cap trips early under load (SIGO-307);
 * keep this cap strictly as a hang guard inside the 15s test timeout so it fails first with the latest assertion.
 */
const UNTIL = { timeout: 12_000, interval: 5 } as const;

class FakeBroadcastChannel {
  static channels = new Map<string, Set<FakeBroadcastChannel>>();
  readonly name: string;
  readonly #listeners = new Set<(event: MessageEvent) => void>();

  constructor(name: string) {
    this.name = name;
    let group = FakeBroadcastChannel.channels.get(name);
    if (!group) {
      group = new Set();
      FakeBroadcastChannel.channels.set(name, group);
    }
    group.add(this);
  }

  addEventListener(_type: string, listener: (event: MessageEvent) => void): void {
    this.#listeners.add(listener);
  }

  removeEventListener(_type: string, listener: (event: MessageEvent) => void): void {
    this.#listeners.delete(listener);
  }

  postMessage(data: unknown): void {
    const group = FakeBroadcastChannel.channels.get(this.name);
    if (!group) return;
    for (const peer of group) {
      if (peer === this) continue;
      const event = new MessageEvent("message", { data: structuredClone(data) });
      for (const listener of peer.#listeners) listener(event);
    }
  }

  close(): void {
    FakeBroadcastChannel.channels.get(this.name)?.delete(this);
  }
}

function createFakeLocks() {
  const queues = new Map<
    string,
    { run: () => Promise<void>; signal?: AbortSignal; reject: (reason?: unknown) => void }[]
  >();
  const held = new Set<string>();

  function pump(name: string): void {
    if (held.has(name)) return;
    const queue = queues.get(name);
    if (!queue) return;
    while (queue.length > 0) {
      const next = queue.shift()!;
      if (next.signal?.aborted) {
        next.reject(new DOMException("Aborted", "AbortError"));
        continue;
      }
      held.add(name);
      void next.run().finally(() => {
        held.delete(name);
        pump(name);
      });
      return;
    }
  }

  return {
    request(
      name: string,
      options: { mode?: string; signal?: AbortSignal },
      callback: () => Promise<void>,
    ): Promise<void> {
      return new Promise<void>((resolve, reject) => {
        if (options.signal?.aborted) {
          reject(new DOMException("Aborted", "AbortError"));
          return;
        }
        let queue = queues.get(name);
        if (!queue) {
          queue = [];
          queues.set(name, queue);
        }
        queue.push({
          ...(options.signal && { signal: options.signal }),
          reject,
          run: async () => {
            try {
              await callback();
              resolve();
            } catch (error) {
              reject(error);
            }
          },
        });
        pump(name);
      });
    },
  };
}

const SAMPLE_STATE: SharedLocalProjectionState = {
  status: "ready",
  transportScope: "connected",
  coreUnavailable: false,
  projection: {
    revision: 2,
    generation: 1,
    localCore: {
      state: "connected",
      generation: 1,
      freshness: "fresh",
      lastSyncedAt: 1_000,
    },
    machines: [],
    directory: {
      environmentId: "env-local",
      name: "Mac",
      freshness: "fresh",
      coreStatus: {
        state: "connected",
        generation: 1,
        freshness: "fresh",
        lastSyncedAt: 1_000,
      },
      cores: [
        {
          coreId: "core-1",
          name: "默认 core",
          freshness: "fresh",
          terminals: [{ terminalId: "t7", name: "probe", title: "", state: "live" }],
        },
      ],
    },
  },
  updatedAt: 1_000,
  errorUpdatedAt: 0,
  disconnectedAt: 0,
  errorMessage: null,
  streamDisconnected: false,
  retryAttempt: 0,
  nextRetryAt: null,
  recoveries: 0,
};

afterEach(() => {
  FakeBroadcastChannel.channels.clear();
  vi.unstubAllGlobals();
});

describe("LocalStreamCoordinator", () => {
  test("同源多标签仅一个 Leader 持流并经 BroadcastChannel 广播给 Follower，Leader 退出后自动交接", async () => {
    vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);
    const fakeLocks = createFakeLocks();
    Object.defineProperty(navigator, "locks", {
      value: fakeLocks,
      configurable: true,
    });

    const events: string[] = [];
    const receivedByTab2: SharedLocalProjectionState[] = [];
    let tab1State: SharedLocalProjectionState | undefined = SAMPLE_STATE;

    const tab1 = startLocalStreamCoordinator("env-local", {
      onBecomeLeader: () => events.push("tab1:leader"),
      onRemoteState: () => events.push("tab1:remote"),
      onReconnectRequest: () => events.push("tab1:reconnect"),
      getCurrentState: () => tab1State,
    });

    await vi.waitFor(() => expect(events).toEqual(["tab1:leader"]), UNTIL);

    const tab2 = startLocalStreamCoordinator("env-local", {
      onBecomeLeader: () => events.push("tab2:leader"),
      onRemoteState: (state) => {
        receivedByTab2.push(state);
      },
      onReconnectRequest: () => events.push("tab2:reconnect"),
      getCurrentState: () => undefined,
    });

    // tab2 is not Leader yet, but already received the projection state broadcast by tab1 via sync.
    await vi.waitFor(() => expect(receivedByTab2).toHaveLength(1), UNTIL);
    expect(events).toEqual(["tab1:leader"]);
    expect(receivedByTab2[0]?.projection?.revision).toBe(2);

    // A reconnect request triggered by a Follower is forwarded to the Leader.
    tab2.requestReconnect();
    expect(events).toEqual(["tab1:leader", "tab1:reconnect"]);

    // After tab1 releases leadership, tab2 automatically takes over as Leader.
    tab1State = undefined;
    tab1.dispose();
    await vi.waitFor(
      () => expect(events).toEqual(["tab1:leader", "tab1:reconnect", "tab2:leader"]),
      UNTIL,
    );

    tab2.dispose();
  });
});
