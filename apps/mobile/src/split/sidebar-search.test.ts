import type { InboxEntry } from "@sigo/terminals/contract";
import { describe, expect, test } from "vitest";

import type { ComputerInbox } from "../inbox/account-inbox-feed.ts";
import { searchSidebar } from "./sidebar-search.ts";

function entry(address: string, title: string, cwd: string | null): InboxEntry {
  return {
    reference: { environmentId: "mac", coreId: "core", address },
    group: "attention",
    state: "blocked",
    title,
    agent: null,
    kind: null,
    message: null,
    progress: null,
    since: null,
    turn: 1,
    parent: null,
    cwd,
    request: null,
    createdAt: 1,
    mark: { read: true, snoozedUntil: null, remindedAt: null, muted: false },
  };
}

const inboxes: ComputerInbox[] = [
  {
    computer: { id: "mac", name: "MacBook Pro", online: true },
    inbox: {
      entries: [
        entry("t1", "SIGO-13 收尾", "/Users/me/sigo"),
        entry("t2", "审查 MR 769", "/w/edgex-web"),
      ],
      fallback: null,
    },
    connected: true,
    refused: undefined,
  },
  {
    computer: { id: "vps", name: "vps-tokyo", online: false },
    inbox: {
      entries: [],
      fallback: [
        { reference: { environmentId: "vps", coreId: "c2", address: "t9" }, title: "metrics" },
      ],
    },
    connected: false,
    refused: undefined,
  },
];

describe("侧栏「跳转到终端或 Space」", () => {
  test("空查询不列结果", () => {
    expect(searchSidebar(inboxes, "  ")).toEqual({ terminals: [], computers: [] });
  });

  test("按标题、目录名不区分大小写命中终端", () => {
    expect(searchSidebar(inboxes, "sigo").terminals.map(({ title }) => title)).toEqual([
      "SIGO-13 收尾",
    ]);
    expect(searchSidebar(inboxes, "sigo").terminals[0]?.folder).toBe("sigo");
    expect(searchSidebar(inboxes, "EDGEX").terminals.map(({ title }) => title)).toEqual([
      "审查 MR 769",
    ]);
  });

  test("按电脑名命中电脑和它的全部终端，离线照实标出", () => {
    expect(searchSidebar(inboxes, "tokyo")).toEqual({
      terminals: [
        {
          reference: { environmentId: "vps", coreId: "c2", address: "t9" },
          title: "metrics",
          folder: undefined,
          computerName: "vps-tokyo",
          offline: true,
        },
      ],
      computers: [{ id: "vps", name: "vps-tokyo", offline: true }],
    });
  });

  test("没有命中时两组都为空", () => {
    expect(searchSidebar(inboxes, "不存在")).toEqual({ terminals: [], computers: [] });
  });
});
