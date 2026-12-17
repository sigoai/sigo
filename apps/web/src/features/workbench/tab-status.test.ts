import type { LayoutNode } from "@sigo/layout/contract";
import type { InboxEntry, InboxGroup } from "@sigo/terminals/contract";
import { NO_INBOX_MARK } from "@sigo/terminals/contract";
import { expect, test } from "vitest";

import { tabAgent, tabStatus } from "./tab-status.ts";

// G2 Tab status dot: takes the highest-priority Inbox group across all Pane terminals in the Tab, matching only the same Environment and core.

const core = { environmentId: "env", coreId: "core-a" };

const root: LayoutNode = {
  id: "tb",
  type: "row",
  children: [
    { id: "p1", type: "block", content: { terminal: "t1" } },
    {
      id: "g",
      type: "column",
      children: [
        { id: "p2", type: "block", content: { terminal: "t2" } },
        { id: "p3", type: "block", content: { terminal: "t3" } },
      ],
    },
  ],
};

function entry(address: string, group: InboxGroup, coreId = "core-a"): InboxEntry {
  return {
    reference: { environmentId: "env", coreId, terminalId: address },
    createdAt: null,
    group,
    state: null,
    title: address,
    agent: null,
    kind: null,
    message: null,
    progress: null,
    since: null,
    turn: 0,
    parent: null,
    cwd: null,
    request: null,
    mark: NO_INBOX_MARK,
  };
}

test("没有已上报终端时为空闲", () => {
  expect(tabStatus(root, core, [])).toBe("idle");
});

test("取最严重的分组：等你处理 > 已完成 > 进行中 > 空闲", () => {
  expect(tabStatus(root, core, [entry("t1", "done"), entry("t3", "idle")])).toBe("done");
  expect(tabStatus(root, core, [entry("t1", "done"), entry("t2", "active")])).toBe("done");
  expect(
    tabStatus(root, core, [entry("t1", "done"), entry("t3", "attention"), entry("t2", "active")]),
  ).toBe("attention");
});

test("不在标签窗格里、或在别的 core 上的同名地址不算", () => {
  expect(
    tabStatus(root, core, [entry("t9", "attention"), entry("t1", "attention", "core-b")]),
  ).toBe("idle");
});

test("tab agent comes from the first pane, in layout order, that reported an agent", () => {
  const agent = (address: string, app: string | null, coreId = "core-a") => ({
    ...entry(address, "active", coreId),
    agent: app,
  });
  expect(tabAgent(root, core, [])).toBeNull();
  expect(
    tabAgent(root, core, [agent("t1", null), agent("t3", "codex"), agent("t2", "claude")]),
  ).toBe(tabAgent(root, core, [agent("t2", "claude")]));
  expect(tabAgent(root, core, [agent("t2", "claude")])).not.toBeNull();
  expect(tabAgent(root, core, [agent("t1", "claude", "core-b")])).toBeNull();
});
