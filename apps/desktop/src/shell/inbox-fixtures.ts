import type { InboxEntrySliceVm, TerminalTargetVm } from "sigo-native";

export function makeFixtureInboxEntry({
  environmentId = "local",
  coreId = "core",
  terminalId = "t1",
  ...over
}: Partial<InboxEntrySliceVm & TerminalTargetVm>): InboxEntrySliceVm {
  return {
    target: { kind: "terminal", environmentId, coreId, terminalId },
    botAvatar: null,
    computerName: "MacBook Pro",
    computerOffline: false,
    spaceName: "sigo",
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
    since: 0,
    turn: 1,
    request: null,
    permission: null,
    ...over,
  };
}

/** An agent that waits for one of `options`, numbered from 1. */
export function makeFixtureQuestion(
  question: string,
  options: readonly string[],
  over: Parameters<typeof makeFixtureInboxEntry>[0],
): InboxEntrySliceVm {
  const { environmentId = "local", coreId = "core", terminalId = "t1" } = over;
  return {
    ...makeFixtureInboxEntry(over),
    request: { environmentId, coreId, terminalId, createdAt: 1, turn: 1, blockedAt: 2 },
    permission: {
      question,
      command: null,
      options: options.map((text, index) => ({ key: String(index + 1), text })),
      escape: null,
    },
  };
}
