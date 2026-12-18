import type { InboxEntry, TerminalInbox } from "@sigo/terminals/contract";
import { describe, expect, it, vi } from "vitest";

vi.mock("expo-sqlite/kv-store", () => ({
  default: {
    getAllKeysSync: () => [],
    getItemSync: () => null,
    setItemSync: () => undefined,
    removeItemSync: () => undefined,
  },
}));

import {
  eraseInboxSnapshots,
  INBOX_SNAPSHOT_PREFIX,
  INBOX_SNAPSHOT_TTL_MS,
  inboxSnapshotStorageKey,
  loadInboxSnapshot,
  MAX_INBOX_SNAPSHOT_BYTES,
  MAX_INBOX_SNAPSHOT_ENTRIES,
  MAX_INBOX_SNAPSHOT_TITLE_LENGTH,
  removeInboxSnapshot,
  saveInboxSnapshot,
  type InboxSnapshotKvStorage,
} from "./inbox-snapshot-cache.ts";

const NOW = Date.parse("2026-12-10T12:00:00Z");
const ORIGIN = "https://api.sigo.sh";
const SCOPE = { origin: ORIGIN, environmentId: "vps-tokyo" };

function createMemoryStorage(): {
  map: Map<string, string>;
  storage: InboxSnapshotKvStorage;
} {
  const map = new Map<string, string>();
  return {
    map,
    storage: {
      getAllKeys: () => [...map.keys()],
      getItem: (key) => map.get(key) ?? null,
      setItem: (key, value) => {
        map.set(key, value);
      },
      removeItem: (key) => {
        map.delete(key);
      },
    },
  };
}

function makeEntry(address: string, over: Partial<InboxEntry> = {}): InboxEntry {
  return {
    reference: { environmentId: "vps-tokyo", coreId: "core-1", terminalId: address },
    createdAt: NOW - 10_000,
    group: "attention",
    state: "needs_you",
    title: `Agent ${address}`,
    agent: "claude",
    kind: "permission",
    message: "SECRET_PROMPT_BODY: run rm -rf /tmp/secret",
    progress: 42,
    since: NOW - 5_000,
    turn: 3,
    parent: { environmentId: "vps-tokyo", coreId: "core-1", terminalId: "parent-0" },
    cwd: "/Users/alice/private/repos/service-api",
    request: {
      reference: { environmentId: "vps-tokyo", coreId: "core-1", terminalId: address },
      createdAt: NOW - 10_000,
      turn: 3,
      blockedAt: NOW - 5_000,
    },
    mark: { read: false, snoozedUntil: null, remindedAt: null, muted: false },
    ...over,
  };
}

describe("mobile offline Inbox metadata snapshot cache", () => {
  it("persists only the allowlisted display fields and strips prompts, requests, full paths, handoff, and fallback", () => {
    const { map, storage } = createMemoryStorage();
    const longTitle = "A".repeat(200);
    const liveInbox: TerminalInbox = {
      entries: [
        makeEntry("t1", {
          title: longTitle,
          cwd: "/Users/alice/secret/client/metrics-api/",
          detached: true,
        }),
      ],
      fallback: [
        {
          reference: { environmentId: "vps-tokyo", coreId: "core-1", terminalId: "shell-1" },
          title: "SECRET_FALLBACK_TERMINAL",
        },
      ],
      handoff: {
        reference: { environmentId: "vps-tokyo", coreId: "core-1", terminalId: "t1" },
        title: "SECRET_HANDOFF",
        leftAt: NOW - 1_000,
        expiresAt: NOW + 60_000,
      },
    };

    saveInboxSnapshot(SCOPE, liveInbox, { storage, now: () => NOW });

    const key = inboxSnapshotStorageKey(SCOPE);
    expect(key.startsWith(INBOX_SNAPSHOT_PREFIX)).toBe(true);
    const raw = map.get(key);
    expect(raw).toBeDefined();
    expect(raw).not.toContain("SECRET_PROMPT_BODY");
    expect(raw).not.toContain("SECRET_FALLBACK_TERMINAL");
    expect(raw).not.toContain("SECRET_HANDOFF");
    expect(raw).not.toContain("/Users/alice/secret/client");
    expect(raw).not.toContain('"message"');
    expect(raw).not.toContain('"request"');
    expect(raw).not.toContain('"handoff"');
    expect(raw).not.toContain('"fallback"');

    const hydrated = loadInboxSnapshot(SCOPE, { storage, now: () => NOW + 1_000 });
    expect(hydrated).toEqual({
      entries: [
        {
          reference: { environmentId: "vps-tokyo", coreId: "core-1", terminalId: "t1" },
          createdAt: NOW - 10_000,
          group: "attention",
          state: "needs_you",
          title: "A".repeat(MAX_INBOX_SNAPSHOT_TITLE_LENGTH),
          agent: "claude",
          kind: "permission",
          message: null,
          progress: 42,
          since: NOW - 5_000,
          turn: 3,
          parent: { environmentId: "vps-tokyo", coreId: "core-1", terminalId: "parent-0" },
          detached: true,
          cwd: "metrics-api",
          request: null,
          mark: { read: false, snoozedUntil: null, remindedAt: null, muted: false },
        },
      ],
      fallback: null,
    });
  });

  it("evicts oldest idle entries first when exceeding 50 entries, then oldest remaining", () => {
    const { storage } = createMemoryStorage();
    const idleOldest = makeEntry("idle-oldest", {
      group: "idle",
      state: "idle",
      since: NOW - 100_000,
    });
    const idleNewer = makeEntry("idle-newer", {
      group: "idle",
      state: "idle",
      since: NOW - 20_000,
    });
    const activeOld = makeEntry("active-old", {
      group: "active",
      state: "in_progress",
      since: NOW - 200_000,
    });
    const others = Array.from({ length: 50 }, (_, index) =>
      makeEntry(`active-${index}`, {
        group: "active",
        state: "in_progress",
        since: NOW - 50_000 + index * 100,
      }),
    );

    saveInboxSnapshot(
      SCOPE,
      { entries: [idleNewer, activeOld, idleOldest, ...others], fallback: null },
      { storage, now: () => NOW },
    );

    const hydrated = loadInboxSnapshot(SCOPE, { storage, now: () => NOW });
    expect(hydrated?.entries).toHaveLength(MAX_INBOX_SNAPSHOT_ENTRIES);
    const addresses = new Set(hydrated?.entries.map((item) => item.reference.terminalId));
    expect(addresses.has("idle-oldest")).toBe(false);
    expect(addresses.has("idle-newer")).toBe(false);
    expect(addresses.has("active-old")).toBe(false);
    expect(addresses.has("active-49")).toBe(true);
  });

  it("evicts oldest idle entries first to stay within the 32 KiB UTF-8 byte ceiling", () => {
    const { map, storage } = createMemoryStorage();
    // Multibyte CJK titles ensure UTF-8 byte length (not JS string length) is enforced.
    const wideTitle = "测".repeat(120);
    const entries = [
      ...Array.from({ length: 20 }, (_, index) =>
        makeEntry(`idle-${index}`, {
          group: "idle",
          state: "idle",
          title: wideTitle,
          agent: "claude",
          kind: "permission",
          cwd: "/repo/" + "目".repeat(40),
          since: NOW - 100_000 + index * 100,
          reference: {
            environmentId: "vps-tokyo",
            coreId: "c".repeat(64),
            terminalId: `idle-${index}-${"x".repeat(40)}`,
          },
          parent: {
            environmentId: "vps-tokyo",
            coreId: "c".repeat(64),
            terminalId: `parent-${index}-${"y".repeat(40)}`,
          },
        }),
      ),
      ...Array.from({ length: 30 }, (_, index) =>
        makeEntry(`attention-${index}`, {
          group: "attention",
          state: "needs_you",
          title: wideTitle,
          agent: "codex",
          kind: "question",
          cwd: "/repo/" + "项".repeat(40),
          since: NOW - 90_000 + index * 100,
          reference: {
            environmentId: "vps-tokyo",
            coreId: "c".repeat(64),
            terminalId: `attention-${index}-${"z".repeat(40)}`,
          },
          parent: {
            environmentId: "vps-tokyo",
            coreId: "c".repeat(64),
            terminalId: `parent-a-${index}-${"w".repeat(40)}`,
          },
        }),
      ),
    ];

    saveInboxSnapshot(SCOPE, { entries, fallback: null }, { storage, now: () => NOW });

    const key = inboxSnapshotStorageKey(SCOPE);
    const raw = map.get(key) ?? "";
    expect(new TextEncoder().encode(raw).byteLength).toBeLessThanOrEqual(MAX_INBOX_SNAPSHOT_BYTES);

    const hydrated = loadInboxSnapshot(SCOPE, { storage, now: () => NOW });
    expect(hydrated?.entries.length).toBeGreaterThan(0);
    expect(hydrated?.entries.length).toBeLessThan(entries.length);
    const addresses = new Set(hydrated?.entries.map((item) => item.reference.terminalId));
    expect(addresses.has(`idle-0-${"x".repeat(40)}`)).toBe(false);
    expect(addresses.has(`attention-29-${"z".repeat(40)}`)).toBe(true);
  });

  it("discards and deletes records older than 7 days", () => {
    const { map, storage } = createMemoryStorage();
    saveInboxSnapshot(
      SCOPE,
      { entries: [makeEntry("t1")], fallback: null },
      { storage, now: () => NOW },
    );
    const key = inboxSnapshotStorageKey(SCOPE);
    expect(map.has(key)).toBe(true);

    expect(
      loadInboxSnapshot(SCOPE, { storage, now: () => NOW + INBOX_SNAPSHOT_TTL_MS }),
    ).toBeDefined();

    expect(
      loadInboxSnapshot(SCOPE, { storage, now: () => NOW + INBOX_SNAPSHOT_TTL_MS + 1 }),
    ).toBeUndefined();
    expect(map.has(key)).toBe(false);
  });

  it("discards and deletes corrupted JSON, disallowed fields, and full path entries on read", () => {
    const { map, storage } = createMemoryStorage();
    const key = inboxSnapshotStorageKey(SCOPE);

    map.set(key, "{not valid json");
    expect(loadInboxSnapshot(SCOPE, { storage, now: () => NOW })).toBeUndefined();
    expect(map.has(key)).toBe(false);

    // Unexpected sensitive field (message) must fail strict schema validation and be deleted.
    saveInboxSnapshot(
      SCOPE,
      { entries: [makeEntry("t1")], fallback: null },
      { storage, now: () => NOW },
    );
    const withSecret = JSON.parse(map.get(key) ?? "{}") as { entries: Record<string, unknown>[] };
    withSecret.entries[0]!.message = "leaked prompt";
    map.set(key, JSON.stringify(withSecret));
    expect(loadInboxSnapshot(SCOPE, { storage, now: () => NOW })).toBeUndefined();
    expect(map.has(key)).toBe(false);

    // Full path in cwd must fail schema validation and be deleted.
    saveInboxSnapshot(
      SCOPE,
      { entries: [makeEntry("t1")], fallback: null },
      { storage, now: () => NOW },
    );
    const withFullPath = JSON.parse(map.get(key) ?? "{}") as { entries: Record<string, unknown>[] };
    withFullPath.entries[0]!.cwd = "/Users/alice/secret";
    map.set(key, JSON.stringify(withFullPath));
    expect(loadInboxSnapshot(SCOPE, { storage, now: () => NOW })).toBeUndefined();
    expect(map.has(key)).toBe(false);
  });

  it("isolates keys by normalized service origin and environmentId and supports scoped erasure", () => {
    const { map, storage } = createMemoryStorage();
    const scopeA1 = { origin: "https://a.test/", environmentId: "env-1" };
    const scopeA2 = { origin: "https://a.test", environmentId: "env-2" };
    const scopeB1 = { origin: "https://b.test", environmentId: "env-1" };
    map.set("sigo.service", "https://a.test");

    saveInboxSnapshot(
      scopeA1,
      { entries: [makeEntry("t1")], fallback: null },
      { storage, now: () => NOW },
    );
    saveInboxSnapshot(
      scopeA2,
      { entries: [makeEntry("t2")], fallback: null },
      { storage, now: () => NOW },
    );
    saveInboxSnapshot(
      scopeB1,
      { entries: [makeEntry("t3")], fallback: null },
      { storage, now: () => NOW },
    );

    expect(inboxSnapshotStorageKey(scopeA1)).toBe(
      inboxSnapshotStorageKey({ origin: "https://a.test", environmentId: "env-1" }),
    );

    // Single-environment removal leaves sibling and other service intact.
    removeInboxSnapshot(scopeA1, storage);
    expect(loadInboxSnapshot(scopeA1, { storage, now: () => NOW })).toBeUndefined();
    expect(loadInboxSnapshot(scopeA2, { storage, now: () => NOW })).toBeDefined();
    expect(loadInboxSnapshot(scopeB1, { storage, now: () => NOW })).toBeDefined();

    // Service erasure wipes all remaining keys for https://a.test but keeps https://b.test and unrelated keys.
    eraseInboxSnapshots({ kind: "service", origin: "https://a.test" }, storage);
    expect(loadInboxSnapshot(scopeA2, { storage, now: () => NOW })).toBeUndefined();
    expect(loadInboxSnapshot(scopeB1, { storage, now: () => NOW })).toBeDefined();
    expect(map.get("sigo.service")).toBe("https://a.test");
  });
});
