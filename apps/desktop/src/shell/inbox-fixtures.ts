import type { InboxEntrySliceVm, TerminalTargetVm, OperationApprovalSliceVm } from "sigo-native";

export function makeFixtureInboxEntry({
  environmentId = "local",
  coreId = "core",
  terminalId = "t1",
  muted = false,
  snoozed = false,
  pinned = false,
  ...over
}: Partial<
  InboxEntrySliceVm & TerminalTargetVm & InboxEntrySliceVm["attention"]
>): InboxEntrySliceVm {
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
    attention: { muted, snoozed, pinned },
    since: 0,
    turn: 1,
    request: null,
    permission: null,
    loan: null,
    ...over,
  };
}

/** An agent that works while a Bot looks after its terminal. */
export function makeFixtureLentEntry({
  environmentId,
  coreId,
  terminalId,
}: TerminalTargetVm): InboxEntrySliceVm {
  const loan = {
    botId: "pr",
    botName: "PR acceptance",
    avatar: { seed: 4111, tone: 1 },
    answering: false,
  };
  return makeFixtureInboxEntry({ environmentId, coreId, terminalId, state: "In progress", loan });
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

/** An operation that the coding agent of a terminal asks approval for. */
export function makeFixtureApproval(
  over: Partial<OperationApprovalSliceVm> = {},
): OperationApprovalSliceVm {
  const now = Date.now();
  return {
    id: "operation-1",
    origin: "local",
    agent: "codex",
    environmentId: "local",
    computerName: "This computer",
    computerOffline: false,
    coreId: "core",
    terminalId: "asks-approval",
    action: "Restart Computer service",
    target: "This computer",
    createdAt: now,
    expiresAt: now + 60_000,
    state: "pending",
    decidedBy: null,
    explainer: null,
    ...over,
  };
}
