import type { InboxEntry } from "@sigo/terminals/contract";
import { describe, expect, test } from "vitest";

import type { ComputerInbox } from "../inbox/account-inbox-feed.ts";
import { searchSidebar } from "./sidebar-search.ts";

function entry(address: string, title: string, cwd: string | null): InboxEntry {
  return {
    reference: { environmentId: "mac", coreId: "core", terminalId: address },
    group: "attention",
    state: "needs_you",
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
        { reference: { environmentId: "vps", coreId: "c2", terminalId: "t9" }, title: "metrics" },
      ],
    },
    connected: false,
    refused: undefined,
  },
];

describe("侧栏「跳转到终端或 Space」", () => {
  test("空查询不列结果", () => {
    expect(searchSidebar(inboxes, "  ")).toEqual({ spaces: [], terminals: [], computers: [] });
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

  test("按 Space 名称、分支名或电脑名命中 Space", () => {
    const indexedSpaces = [
      {
        environmentId: "mac",
        computerName: "MacBook Pro",
        coreId: "core",
        spaceId: "sp-13",
        name: "sigo-13",
        branch: "feat/sigo-13-component-library",
        offline: false,
      },
    ];
    expect(searchSidebar(inboxes, "component-library", indexedSpaces).spaces).toEqual([
      {
        target: {
          environmentId: "mac",
          computerName: "MacBook Pro",
          coreId: "core",
          spaceId: "sp-13",
          spaceName: "sigo-13",
          branch: "feat/sigo-13-component-library",
        },
        offline: false,
      },
    ]);
  });

  test("按电脑名命中电脑和它的全部终端，离线照实标出", () => {
    expect(searchSidebar(inboxes, "tokyo")).toEqual({
      spaces: [],
      terminals: [
        {
          reference: { environmentId: "vps", coreId: "c2", terminalId: "t9" },
          title: "metrics",
          folder: undefined,
          computerName: "vps-tokyo",
          offline: true,
        },
      ],
      computers: [{ id: "vps", name: "vps-tokyo", offline: true }],
    });
  });

  test("没有命中时三组都为空", () => {
    expect(searchSidebar(inboxes, "不存在")).toEqual({ spaces: [], terminals: [], computers: [] });
  });
});
