import { NO_INBOX_MARK, type InboxEntry, type OperationApproval } from "@sigo/terminals/contract";
import { expect, test } from "vitest";

import { accountInboxView, inboxEntryOf, type AccountComputerInbox } from "./inbox-view.ts";
import { followedComputers } from "./inbox-view.ts";

const NOW = Date.parse("2026-12-24T12:00:00Z");

function entry(environmentId: string, terminalId: string, over: Partial<InboxEntry> = {}) {
  return {
    reference: { environmentId, coreId: "core", terminalId },
    createdAt: 1,
    group: "attention",
    state: "needs_you",
    title: terminalId,
    agent: "claude",
    kind: "permission",
    message: "Run it?",
    progress: null,
    since: 10,
    turn: 1,
    parent: null,
    cwd: "/code/app",
    request: null,
    mark: NO_INBOX_MARK,
    ...over,
  } satisfies InboxEntry;
}

function computer(
  id: string,
  entries: InboxEntry[],
  over: Partial<AccountComputerInbox> & { online?: boolean; approvals?: OperationApproval[] } = {},
): AccountComputerInbox {
  const { online = true, approvals, ...rest } = over;
  return {
    computer: { id, name: id.toUpperCase(), online, lastSeenAt: new Date(NOW - 5 * 60_000) },
    inbox: { entries, fallback: null, ...(approvals && { approvals }) },
    connected: online,
    refused: undefined,
    ...rest,
  };
}

const titles = (view: ReturnType<typeof accountInboxView>) =>
  Object.fromEntries(
    view.groups
      .filter(({ rows }) => rows.length > 0)
      .map(({ group, rows }) => [group, rows.map((row) => row.entry.title)]),
  );

test("agents of every connected computer share the groups, pinned ones first", () => {
  const view = accountInboxView(
    [
      computer("mac", [
        entry("mac", "asks"),
        entry("mac", "kept", {
          group: "active",
          state: "in_progress",
          mark: { ...NO_INBOX_MARK, pinned: true },
        }),
        entry("mac", "later", { mark: { ...NO_INBOX_MARK, snoozedUntil: NOW + 1 } }),
      ]),
      computer("vps", [
        entry("vps", "works", { group: "active", state: "in_progress" }),
        entry("vps", "ready", { group: "done", state: "done" }),
        entry("vps", "rests", { group: "idle", state: "idle" }),
      ]),
    ],
    new Set(["mac", "vps"]),
    NOW,
  );
  expect(view.groups.map(({ group }) => group)).toEqual([
    "pinned",
    "attention",
    "done",
    "active",
    "snoozed",
    "idle",
  ]);
  expect(titles(view)).toEqual({
    pinned: ["kept"],
    attention: ["asks"],
    done: ["ready"],
    active: ["works"],
    snoozed: ["later"],
    idle: ["rests"],
  });
  expect(view.waiting.map(({ title }) => title)).toEqual(["asks"]);
  expect(view.away).toEqual([]);
});

test("a helper that asks brings its agent up and is what waits", () => {
  const parent = entry("mac", "lead", { group: "active", state: "in_progress" });
  const view = accountInboxView(
    [computer("mac", [parent, entry("mac", "helper", { parent: parent.reference })])],
    new Set(["mac"]),
    NOW,
  );
  expect(titles(view)).toEqual({ attention: ["lead"] });
  expect(view.waiting.map(({ title }) => title)).toEqual(["helper"]);
});

test("muted agents stay listed but do not count; pending operations count", () => {
  const approval = { id: "op", state: "pending" } as OperationApproval;
  const view = accountInboxView(
    [
      computer(
        "mac",
        [entry("mac", "loud"), entry("mac", "quiet", { mark: { ...NO_INBOX_MARK, muted: true } })],
        {
          approvals: [approval, { ...approval, id: "old", state: "declined" }],
        },
      ),
    ],
    new Set(["mac"]),
    NOW,
  );
  expect(view.waiting).toHaveLength(2);
  expect(view.needsYou).toBe(2);
});

test("a computer that is away keeps its last agents and says why nothing can be done", () => {
  const view = accountInboxView(
    [
      computer("mac", [entry("mac", "asks")], { online: false }),
      computer("vps", [entry("vps", "waits")], { connected: false }),
      computer("cloud", [entry("cloud", "sleeps")], { connected: false }),
      computer("old", [], { connected: false, inbox: undefined, refused: "revoked" }),
      computer("never", [], { online: false, inbox: undefined }),
    ],
    new Set(["mac", "vps", "old", "never"]),
    NOW,
  );
  expect(view.waiting).toEqual([]);
  expect(view.needsYou).toBe(0);
  expect(view.away.map(({ name, note, rows }) => [name, note, rows.length])).toEqual([
    ["MAC", "Offline 5 min", 1],
    ["VPS", "Connecting", 1],
    ["CLOUD", "Not connected", 1],
    ["OLD", "No access", 0],
  ]);
  expect(view.away[0]?.reason).toBe("You can open and answer these when it is online again.");
});

test("one terminal's entry is found on its own computer only", () => {
  const inboxes = [computer("mac", [entry("mac", "t1")]), computer("vps", [entry("vps", "t1")])];
  const reference = { environmentId: "vps", coreId: "core", terminalId: "t1" };
  expect(inboxEntryOf(inboxes, reference)?.reference).toEqual(reference);
  expect(inboxEntryOf(inboxes, { ...reference, terminalId: "t2" })).toBeUndefined();
});

test("a cloud computer, and one that may be one, is followed only while it is in front", () => {
  const trusted = ["mac", "cloud"];
  expect([...followedComputers(trusted, ["cloud"], undefined)]).toEqual(["mac"]);
  expect([...followedComputers(trusted, ["cloud"], "cloud")]).toEqual(["mac", "cloud"]);
  expect([...followedComputers(trusted, undefined, undefined)]).toEqual([]);
  expect([...followedComputers(trusted, undefined, "mac")]).toEqual(["mac"]);
});
