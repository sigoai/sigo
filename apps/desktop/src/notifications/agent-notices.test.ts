import { expect, test } from "nsh/test";
import type { InboxEntrySliceVm } from "sigo-native";

import { collectAgentNotices, noticeTarget } from "./agent-notices.ts";

const NOW = 1_800_000_000_000;
const BOTH = { needsYou: true, done: true };

function entry(over: Partial<InboxEntrySliceVm>): InboxEntrySliceVm {
  return {
    environmentId: "env",
    computerName: "",
    computerOffline: false,
    spaceName: "",
    coreId: "core",
    terminalId: "t1",
    group: "Needs you",
    state: "Needs you",
    title: "Fix the login test",
    agent: "claude",
    kind: "",
    message: null,
    progress: null,
    cwd: "",
    parentCoreId: null,
    parentTerminalId: null,
    depth: 0,
    unread: true,
    muted: false,
    snoozed: false,
    pinned: false,
    since: NOW - 1_000,
    turn: 1,
    request: null,
    permission: null,
    ...over,
  };
}

test("announces a waiting agent once, again on the next turn, and withdraws it when answered", () => {
  const announced = new Map<string, string>();
  const first = collectAgentNotices([entry({})], announced, BOTH, NOW);
  expect(first.show.map((notice) => [notice.title, notice.body])).toEqual([
    ["Fix the login test", "Needs you"],
  ]);
  expect(collectAgentNotices([entry({})], announced, BOTH, NOW).show.length).toBe(0);
  expect(collectAgentNotices([entry({ turn: 2 })], announced, BOTH, NOW).show.length).toBe(1);

  const answered = collectAgentNotices([entry({ state: "In progress" })], announced, BOTH, NOW);
  expect(answered.withdraw).toEqual([first.show[0]?.id]);
});

test("stays quiet for muted, read, snoozed, old, and switched-off entries", () => {
  const quiet = [
    entry({ muted: true }),
    entry({ unread: false }),
    entry({ snoozed: true }),
    entry({ since: NOW - 61_000 }),
  ];
  for (const item of quiet) {
    expect(collectAgentNotices([item], new Map(), BOTH, NOW).show.length).toBe(0);
  }
  const done = entry({ state: "Done" });
  expect(collectAgentNotices([done], new Map(), { ...BOTH, done: false }, NOW).show.length).toBe(0);
  const failed = entry({ state: "Error" });
  expect(collectAgentNotices([failed], new Map(), BOTH, NOW).show[0]?.body).toBe(
    "Stopped on an error",
  );
});

test("a notice id names its terminal, and an unknown id names none", () => {
  const id = collectAgentNotices([entry({})], new Map(), BOTH, NOW).show[0]?.id ?? "";
  expect(noticeTarget(id)).toEqual(["core", "t1"]);
  expect(noticeTarget("chat:42")).toBe(null);
  expect(noticeTarget('["core"]')).toBe(null);
});
