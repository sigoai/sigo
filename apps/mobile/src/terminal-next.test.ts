import type { InboxEntry } from "@sigo/terminals/contract";
import { expect, test, vi } from "vitest";

import type { ComputerInbox } from "./inbox/account-inbox-feed.ts";
import { waitingBesides } from "./terminal-next.tsx";

vi.mock("./ui/index.ts", () => ({ AgentMark: "AgentMark" }));

function entry(id: string, part: Partial<InboxEntry> = {}): InboxEntry {
  const reference = { environmentId: "env", coreId: "core", terminalId: id };
  return {
    reference,
    createdAt: 1,
    group: "attention",
    state: "needs_you",
    title: id,
    agent: "claude-code",
    kind: "question",
    message: "",
    progress: null,
    since: Number(id.slice(1)),
    turn: 1,
    parent: null,
    cwd: null,
    request: { reference, createdAt: 1, turn: 1, blockedAt: 1 },
    mark: { read: false, snoozedUntil: null, remindedAt: null, muted: false },
    ...part,
  };
}

const computer = (id: string, entries: readonly InboxEntry[], online = true) =>
  ({
    computer: { id, name: id, online },
    connected: online,
    inbox: { entries, fallback: null },
  }) as unknown as ComputerInbox;

test("leads to who else waits, and not to the answered, the muted, the put off or the unreachable", () => {
  const mark = entry("t1").mark;
  const elsewhere = { environmentId: "away", coreId: "core", terminalId: "t7" };
  const inboxes = [
    computer("env", [
      entry("t1"),
      entry("t2"),
      entry("t3", { mark: { ...mark, muted: true } }),
      entry("t4", { mark: { ...mark, snoozedUntil: Number.MAX_SAFE_INTEGER } }),
      entry("t5", { group: "active", state: "in_progress", request: null }),
      entry("t6"),
    ]),
    computer("away", [entry("t7", { reference: elsewhere })], false),
  ];
  const ids = (current?: string) =>
    waitingBesides(
      inboxes,
      current ? { environmentId: "env", coreId: "core", terminalId: current } : undefined,
    )
      .map(({ title }) => title)
      .sort();
  expect(ids("t1")).toEqual(["t2", "t6"]);
  expect(ids()).toEqual(["t1", "t2", "t6"]);
});
