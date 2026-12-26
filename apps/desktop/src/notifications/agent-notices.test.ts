import { expect, open, test } from "nsh/test";
import type { InboxEntrySliceVm, InboxTargetVm } from "sigo-native";

import { collectAgentNotices, noticeTarget } from "./agent-notices.ts";

const NOW = 1_800_000_000_000;
const BOTH = { needsYou: true, done: true };

const terminal: InboxTargetVm = {
  kind: "terminal",
  environmentId: "env",
  coreId: "core",
  terminalId: "t1",
};
const botTask: InboxTargetVm = {
  kind: "botTask",
  environmentId: "env",
  botId: "iris",
  taskId: "task",
};
const localTask: InboxTargetVm = {
  kind: "localTask",
  environmentId: "env",
  botId: "iris",
  taskId: "local",
};

function entry(over: Partial<InboxEntrySliceVm>): InboxEntrySliceVm {
  return {
    target: terminal,
    botAvatar: null,
    computerName: "",
    computerOffline: false,
    spaceName: "",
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
    loan: null,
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
  expect(noticeTarget(id)).toEqual(terminal);
  expect(noticeTarget("chat:42")).toBe(null);
  // Shape of an earlier version.
  expect(noticeTarget('["core","t1"]')).toBe(null);
});

test("tells of a Local Task that waits, and withdraws it once it is answered anywhere", () => {
  const announced = new Map<string, string>();
  const waits = entry({ target: localTask, agent: "", message: "Review" });
  const shown = collectAgentNotices([waits], announced, BOTH, NOW).show;
  expect(shown.map((notice) => noticeTarget(notice.id))).toEqual([localTask]);
  expect(collectAgentNotices([], announced, BOTH, NOW).withdraw).toEqual([shown[0]?.id]);
});

test("withdraws a finished Bot task once reading it removes its row", () => {
  const announced = new Map<string, string>();
  const done = entry({ target: botTask, state: "Done", agent: "" });
  const shown = collectAgentNotices([done], announced, BOTH, NOW).show;
  expect(shown.map((notice) => noticeTarget(notice.id))).toEqual([botTask]);
  expect(collectAgentNotices([], announced, BOTH, NOW).withdraw).toEqual([shown[0]?.id]);
  expect(collectAgentNotices([], announced, BOTH, NOW).withdraw).toEqual([]);
});

test("pressing a Bot task notification opens the window and that Bot", async () => {
  const opened: unknown[] = [];
  const app = await open("./AgentNotifications.fixture.tsx", {
    platform: "macos",
    modules: {
      "sigo-native": {
        "SigoInbox.openEntry": (target: unknown) => {
          opened.push(target);
        },
      },
    },
  });
  await app.press("id:press-notice");
  await app.waitFor("Window requests: 1");
  await app.waitUntil(() => opened.length === 1);
  expect(opened).toEqual([botTask]);
});
