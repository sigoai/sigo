import type { InboxEntry, TerminalDirectory } from "@sigo/terminals/contract";
import { describe, expect, test } from "vitest";

import {
  ComputerUnavailable,
  computerStatus,
  mergeInboxes,
  visibleComputers,
  type Computer,
} from "./computers.ts";

// Sidebar aggregation by computer (SIGO-112): group header status, "All computers" filter, multi-computer Inbox merge. Expected values match tickets and roadmap docs.

function directory(environmentId: string): TerminalDirectory {
  return { environmentId, name: environmentId, cores: [] };
}

function computer(environmentId: string, extra: Partial<Computer> = {}): Computer {
  return {
    environmentId,
    name: `电脑 ${environmentId}`,
    local: false,
    current: false,
    status: "online",
    approvalCode: undefined,
    directory: directory(environmentId),
    ...extra,
  };
}

function entry(environmentId: string, terminalId: string): InboxEntry {
  const reference = { environmentId, coreId: `core-${environmentId}`, terminalId };
  return {
    reference,
    group: "attention",
    state: "needs_you",
    title: terminalId,
    agent: null,
    kind: "question",
    message: null,
    progress: null,
    since: 0,
    turn: 1,
    parent: null,
    cwd: null,
    request: null,
    createdAt: 1,
    mark: { read: false, snoozedUntil: null, remindedAt: null, muted: false },
  };
}

describe("computerStatus", () => {
  test("读到目录是在线；中继说离线、读不到或网络错误是离线", () => {
    expect(computerStatus(undefined, true, true)).toBe("online");
    expect(computerStatus(undefined, false, true)).toBe("online");
    expect(computerStatus(undefined, false, false)).toBe("offline");
    expect(computerStatus(new ComputerUnavailable("computer_unreachable"), true, true)).toBe(
      "offline",
    );
    expect(computerStatus(new TypeError("Failed to fetch"), true, true)).toBe("offline");
  });

  test("等那台电脑批准、被拒或不在账号里分开显示", () => {
    expect(
      computerStatus(new ComputerUnavailable("approval_pending", "ABCD-EFGH"), true, false),
    ).toBe("approval");
    for (const reason of ["not_in_account", "grant_rejected", "device_revoked", "approval_denied"])
      expect(computerStatus(new ComputerUnavailable(reason), true, false)).toBe("refused");
  });
});

describe("visibleComputers", () => {
  const computers = [computer("a", { local: true, current: true }), computer("b")];

  test("「全部电脑」列出全部，选一台只剩那台", () => {
    expect(visibleComputers(computers, "all").map(({ environmentId }) => environmentId)).toEqual([
      "a",
      "b",
    ]);
    expect(visibleComputers(computers, "b").map(({ environmentId }) => environmentId)).toEqual([
      "b",
    ]);
  });

  test("筛的那台已不在账号里时回到全部", () => {
    expect(visibleComputers(computers, "gone")).toHaveLength(2);
  });
});

describe("mergeInboxes", () => {
  test("各台电脑的条目合在一起；断开提示只看主区那台", () => {
    const computers = [computer("a", { current: true }), computer("b")];
    const merged = mergeInboxes(computers, [
      { inbox: { entries: [entry("a", "t1")], fallback: null }, disconnected: false },
      { inbox: { entries: [entry("b", "t2")], fallback: null }, disconnected: true },
    ]);
    expect(merged.inbox?.entries.map(({ reference }) => reference.environmentId)).toEqual([
      "a",
      "b",
    ]);
    expect(merged.disconnected).toBe(false);
    const lost = mergeInboxes(computers, [
      { inbox: undefined, disconnected: true },
      { inbox: { entries: [], fallback: null }, disconnected: false },
    ]);
    expect(lost.disconnected).toBe(true);
  });

  test("降级说明只在所有电脑都没有条目时出现；都还没读到时 Inbox 为空", () => {
    const computers = [computer("a", { current: true }), computer("b")];
    const fallback = [
      { reference: { environmentId: "a", coreId: "core-a", terminalId: "t7" }, title: "sh" },
    ];
    expect(
      mergeInboxes(computers, [
        { inbox: { entries: [], fallback }, disconnected: false },
        { inbox: { entries: [entry("b", "t2")], fallback: null }, disconnected: false },
      ]).inbox?.fallback,
    ).toBeNull();
    expect(
      mergeInboxes(computers, [
        { inbox: { entries: [], fallback }, disconnected: false },
        { inbox: undefined, disconnected: false },
      ]).inbox?.fallback,
    ).toEqual(fallback);
    expect(
      mergeInboxes(computers, [
        { inbox: undefined, disconnected: false },
        { inbox: undefined, disconnected: false },
      ]).inbox,
    ).toBeUndefined();
  });
});
