import { AccountInboxStore } from "@sigo/environment/client";
import type { InboxEntry, TerminalInbox } from "@sigo/terminals/contract";
import { describe, expect, test, vi } from "vitest";

vi.mock("expo-sqlite/kv-store", () => ({
  default: {
    getAllKeysSync: () => [],
    getItemSync: () => null,
    setItemSync: () => undefined,
    removeItemSync: () => undefined,
  },
}));

import {
  loadInboxSnapshot,
  removeInboxSnapshot,
  saveInboxSnapshot,
  type InboxSnapshotKvStorage,
} from "../storage/inbox-snapshot-cache.ts";
import type { ComputerInbox } from "./account-inbox-feed.ts";
import { accountInboxView, connectionMessage } from "./inbox-view.ts";

function entry(environmentId: string, address: string, over: Partial<InboxEntry> = {}): InboxEntry {
  return {
    reference: { environmentId, coreId: "core", terminalId: address },
    group: "attention",
    state: "needs_you",
    title: `${environmentId}/${address}`,
    agent: null,
    kind: "question",
    message: "继续吗？",
    progress: null,
    since: 1_000,
    turn: 1,
    parent: null,
    cwd: "/repo/sigo",
    request: null,
    createdAt: 1,
    mark: { read: false, snoozedUntil: null, remindedAt: null, muted: false },
    ...over,
  };
}

/** Manually pushed Inbox streams: one per computer, supporting snapshot pushes and disconnects. */
class FakeStreams {
  readonly #queues = new Map<string, { push: (inbox: TerminalInbox | Error) => void }>();
  readonly opened: string[] = [];

  follow = (environmentId: string, signal: AbortSignal): AsyncIterable<TerminalInbox> => {
    this.opened.push(environmentId);
    const pending: (TerminalInbox | Error)[] = [];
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

  push(environmentId: string, item: TerminalInbox | Error) {
    this.#queues.get(environmentId)?.push(item);
  }
}

/**
 * Poll until the condition holds instead of sleeping a fixed duration. The default 1s cap trips early under load (SIGO-307);
 * keep this cap strictly as a hang guard inside the 15s test timeout so it fails first with the latest assertion.
 */
const UNTIL = { timeout: 12_000, interval: 5 } as const;

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function names(inboxes: readonly ComputerInbox[]) {
  return inboxes.map(({ computer, connected }) => `${computer.name}:${connected ? "on" : "off"}`);
}

describe("账号下多台电脑的 Inbox 订阅（SIGO-75）", () => {
  test("follows every online computer, joins their entries, and filters to one", async () => {
    const streams = new FakeStreams();
    const feed = new AccountInboxStore<TerminalInbox>(streams.follow, () => undefined, 10);
    feed.resume();
    feed.sync([
      { id: "mac", name: "MacBook", online: true },
      { id: "vps", name: "vps-tokyo", online: true },
    ]);
    expect(streams.opened).toEqual(["mac", "vps"]);
    streams.push("mac", { entries: [entry("mac", "t1")], fallback: null });
    streams.push("vps", { entries: [entry("vps", "t2", { since: 2_000 })], fallback: null });
    await tick();

    const all = accountInboxView(feed.snapshot(), { kind: "all" });
    expect(all.sections[0]?.rows.map(({ entry }) => entry.title)).toEqual(["vps/t2", "mac/t1"]);
    expect(all.attention).toBe(2);

    const vps = accountInboxView(feed.snapshot(), { kind: "computer", id: "vps" });
    expect(vps.sections[0]?.rows.map(({ entry }) => entry.title)).toEqual(["vps/t2"]);
    expect(vps.attention).toBe(2);
    feed.suspend();
  });

  test("流断开后条目保留并标为离线，重连拿到新快照后恢复", async () => {
    const streams = new FakeStreams();
    const feed = new AccountInboxStore<TerminalInbox>(streams.follow, () => undefined, 10);
    feed.resume();
    feed.sync([
      { id: "mac", name: "MacBook", online: true },
      { id: "vps", name: "vps-tokyo", online: true },
    ]);
    const snoozed = entry("mac", "later", {
      mark: { read: true, snoozedUntil: 2_000, remindedAt: null, muted: true },
    });
    streams.push("mac", { entries: [entry("mac", "t1"), snoozed], fallback: null });
    streams.push("vps", { entries: [entry("vps", "t2")], fallback: null });
    await tick();
    expect(names(feed.snapshot())).toEqual(["MacBook:on", "vps-tokyo:on"]);
    const originalConnection = feed.connectionToken("mac");
    expect(originalConnection).toEqual(expect.any(Symbol));

    streams.push("mac", new Error("tunnel closed"));
    await tick();
    expect(names(feed.snapshot())).toEqual(["MacBook:off", "vps-tokyo:on"]);
    const offline = accountInboxView(feed.snapshot(), { kind: "all" });
    expect(offline.sections[0]?.rows.map(({ entry }) => entry.title)).toEqual(["vps/t2"]);
    expect(offline.offline.map(({ computer }) => computer.id)).toEqual(["mac"]);
    expect(offline.offline[0]?.rows.map(({ entry }) => entry.title)).toEqual(["mac/t1"]);
    expect(offline.offline[0]?.snoozed[0]?.entry.mark).toEqual(snoozed.mark);
    expect(offline.snoozed).toEqual([]);
    expect(offline.attention).toBe(1);
    expect(accountInboxView(feed.snapshot(), { kind: "computer", id: "vps" }).unreachable).toEqual(
      [],
    );
    expect(feed.snapshot()[0]?.failure?.disconnectedAt).toEqual(expect.any(Number));
    expect(feed.connectionToken("mac")).toBeUndefined();
    expect(offline.computers.get("mac")).toEqual({ name: "MacBook", offline: true });

    await vi.waitFor(() => expect(streams.opened).toEqual(["mac", "vps", "mac"]), UNTIL);
    streams.push("mac", {
      entries: [entry("mac", "t1", { state: "in_progress", group: "active" })],
      fallback: null,
    });
    await tick();
    const back = accountInboxView(feed.snapshot(), { kind: "all" });
    expect(back.computers.get("mac")).toEqual({ name: "MacBook", offline: false });
    expect(back.sections.find(({ group }) => group === "active")?.rows).toHaveLength(1);
    expect(back.offline).toHaveLength(0);
    expect(feed.connectionToken("mac")).toEqual(expect.any(Symbol));
    expect(feed.connectionToken("mac")).not.toBe(originalConnection);
    feed.suspend();
  });

  test("exits loading after initial subscription failure with no snapshot or disconnect duration", async () => {
    const streams = new FakeStreams();
    const feed = new AccountInboxStore<TerminalInbox>(streams.follow, () => undefined);
    feed.resume();
    feed.sync([{ id: "mac", name: "MacBook", online: true }]);
    streams.push("mac", new Error("connection failed"));
    await tick();

    try {
      const view = accountInboxView(feed.snapshot(), { kind: "all" });
      expect(view.loading).toBe(0);
      expect(view.offline).toEqual([]);
      const [failed] = view.unreachable;
      expect(failed && connectionMessage(failed, Date.now())).toBe(
        "No previous Inbox state available. Inbox updates automatically once reconnected.",
      );
    } finally {
      feed.suspend();
    }
  });

  test("账号把电脑标为离线时停掉它的流但保留条目；移出账号连同条目删掉", async () => {
    const streams = new FakeStreams();
    const feed = new AccountInboxStore<TerminalInbox>(streams.follow, () => undefined, 10);
    feed.resume();
    feed.sync([
      { id: "mac", name: "MacBook", online: true },
      { id: "vps", name: "vps-tokyo", online: true },
    ]);
    streams.push("vps", { entries: [entry("vps", "t2")], fallback: null });
    await tick();
    feed.sync([
      { id: "mac", name: "MacBook", online: true },
      { id: "vps", name: "vps-tokyo", online: false },
    ]);
    expect(names(feed.snapshot())).toEqual(["MacBook:off", "vps-tokyo:off"]);
    expect(feed.snapshot()[1]?.inbox?.entries).toHaveLength(1);

    feed.sync([{ id: "mac", name: "MacBook", online: true }]);
    expect(feed.snapshot().map(({ computer }) => computer.id)).toEqual(["mac"]);
    feed.suspend();
  });

  test("被电脑拒绝时不自动重连，显示原因；暂停后不保持任何流", async () => {
    const streams = new FakeStreams();
    const refusal = new Error("refused");
    const feed = new AccountInboxStore<TerminalInbox>(
      streams.follow,
      (error) => (error === refusal ? "已撤销" : undefined),
      10,
    );
    feed.sync([{ id: "mac", name: "MacBook", online: true }]);
    expect(streams.opened).toEqual([]);
    feed.resume();
    expect(streams.opened).toEqual(["mac"]);
    streams.push("mac", { entries: [entry("mac", "t1")], fallback: null });
    await tick();
    streams.push("mac", refusal);
    await vi.waitFor(() => expect(feed.snapshot()[0]?.refused).toBe("已撤销"), UNTIL);
    // Negative check: no reconnect occurs after a short pause (under load this only weakens the check rather than flaking).
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(streams.opened).toEqual(["mac"]);
    const view = accountInboxView(feed.snapshot(), { kind: "all" });
    expect(view.refused).toHaveLength(1);
    expect(view.unreachable).toEqual([]);
    expect(view.offline).toEqual([]);
    expect(feed.snapshot()[0]?.inbox).toBeUndefined();
    feed.suspend();
    feed.retry("mac");
    expect(streams.opened).toEqual(["mac"]);
  });

  test("cold-start offline computer hydrates sanitized metadata cache and reconnect overwrites it", async () => {
    const kv = new Map<string, string>();
    const storage: InboxSnapshotKvStorage = {
      getAllKeys: () => [...kv.keys()],
      getItem: (key) => kv.get(key) ?? null,
      setItem: (key, value) => {
        kv.set(key, value);
      },
      removeItem: (key) => {
        kv.delete(key);
      },
    };
    const origin = "https://api.sigo.sh";
    const now = Date.parse("2026-12-10T12:00:00Z");
    const cache = {
      load: (environmentId: string) =>
        loadInboxSnapshot({ origin, environmentId }, { storage, now: () => now }),
      save: (environmentId: string, inbox: TerminalInbox) =>
        saveInboxSnapshot({ origin, environmentId }, inbox, { storage, now: () => now }),
      remove: (environmentId: string) => removeInboxSnapshot({ origin, environmentId }, storage),
    };

    const firstStreams = new FakeStreams();
    const firstFeed = new AccountInboxStore<TerminalInbox>(
      firstStreams.follow,
      () => undefined,
      10,
      cache,
    );
    firstFeed.resume();
    firstFeed.sync([{ id: "vps", name: "vps-tokyo", online: true }]);
    firstStreams.push("vps", {
      entries: [
        entry("vps", "t1", {
          title: "Metrics API",
          message: "SECRET_PROMPT_NEVER_PERSISTED",
          cwd: "/Users/alice/private/service-api",
        }),
      ],
      fallback: null,
    });
    await tick();

    // Unmounting / terminating the first app session must keep the offline cache intact.
    firstFeed.dispose();
    expect(kv.size).toBe(1);
    expect([...kv.values()][0]).not.toContain("SECRET_PROMPT_NEVER_PERSISTED");
    expect([...kv.values()][0]).not.toContain("/Users/alice/private");

    // Cold start against the now-offline computer hydrates sanitized last known state.
    const coldStreams = new FakeStreams();
    const coldFeed = new AccountInboxStore<TerminalInbox>(
      coldStreams.follow,
      () => undefined,
      10,
      cache,
    );
    coldFeed.resume();
    coldFeed.sync([
      {
        id: "vps",
        name: "vps-tokyo",
        online: false,
        lastSeenAt: new Date(now - 3 * 60_000),
      },
    ]);

    const offlineView = accountInboxView(coldFeed.snapshot(), { kind: "all" });
    expect(offlineView.unreachable).toHaveLength(1);
    expect(offlineView.offline).toHaveLength(1);
    expect(offlineView.offline[0]?.rows[0]?.entry.title).toBe("Metrics API");
    expect(offlineView.offline[0]?.rows[0]?.entry.cwd).toBe("service-api");
    expect(offlineView.offline[0]?.rows[0]?.entry.message).toBeNull();
    expect(offlineView.offline[0]?.rows[0]?.entry.request).toBeNull();

    // Reconnecting and receiving a live snapshot overwrites the cache.
    coldFeed.sync([{ id: "vps", name: "vps-tokyo", online: true }]);
    coldStreams.push("vps", {
      entries: [
        entry("vps", "t2", {
          group: "active",
          state: "in_progress",
          title: "Fresh live task",
          cwd: "/srv/live-repo",
        }),
      ],
      fallback: null,
    });
    await tick();

    const liveView = accountInboxView(coldFeed.snapshot(), { kind: "all" });
    expect(liveView.offline).toEqual([]);
    expect(liveView.sections.find(({ group }) => group === "active")?.rows[0]?.entry.title).toBe(
      "Fresh live task",
    );
    expect(cache.load("vps")?.entries.map((item) => item.title)).toEqual(["Fresh live task"]);

    // Removing the computer from the account clears its cached snapshot.
    coldFeed.sync([]);
    expect(kv.size).toBe(0);
    coldFeed.dispose();
  });
});
