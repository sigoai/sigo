// @vitest-environment node

import {
  arrangeInbox,
  attentionOrder,
  nextAttention,
  type InboxEntry,
  type InboxGroup,
} from "@sigo/terminals/contract";
import { describe, expect, test } from "vitest";

// Sidebar arrangement: section order, helpers nested under parent entries, and Cmd+J order. Expected values follow Herdr priority rules.

const GROUP_OF: Record<string, InboxGroup> = {
  needs_you: "attention",
  error: "attention",
  in_progress: "active",
  done: "done",
  idle: "idle",
};

function entry(
  terminalId: string,
  state: "needs_you" | "error" | "in_progress" | "done" | "idle",
  since: number,
  parent?: string,
): InboxEntry {
  const reference = { environmentId: "env", coreId: "core", terminalId };
  return {
    reference,
    group: GROUP_OF[state]!,
    state,
    title: terminalId,
    agent: null,
    kind: null,
    message: null,
    progress: null,
    since,
    turn: 1,
    parent: parent ? { ...reference, terminalId: parent } : null,
    cwd: null,
    request: null,
    createdAt: 1,
    mark: { read: false, snoozedUntil: null, remindedAt: null, muted: false },
  };
}

const addresses = (entries: InboxEntry[]) => entries.map(({ reference }) => reference.terminalId);

describe("arrangeInbox", () => {
  const entries = [
    entry("t1", "in_progress", 100),
    entry("t2", "needs_you", 200),
    entry("t3", "in_progress", 300, "t1"),
    entry("t4", "done", 400, "t1"),
    entry("t5", "done", 50),
    entry("t6", "idle", 60),
    entry("t7", "error", 500),
    entry("t8", "needs_you", 600, "t1"),
    entry("t9", "in_progress", 700, "t3"),
    entry("t10", "in_progress", 800, "gone"),
    entry("t11", "in_progress", 900, "t1"),
    { ...entry("orphan", "in_progress", 900, "gone"), detached: true as const },
  ];
  const sections = arrangeInbox(entries);

  test("四组按等你处理、已完成、进行中、空闲排列，组内新的在前", () => {
    expect(sections.map(({ group }) => group)).toEqual(["attention", "done", "active", "idle"]);
    expect(sections.map(({ rows }) => addresses(rows.map((row) => row.entry)))).toEqual([
      ["t7", "t2", "t1"],
      ["t5"],
      ["t10"],
      ["t6"],
    ]);
  });

  test("places a grandchild directly after its parent and keeps sibling priority", () => {
    const parent = sections[0]!.rows.find((row) => row.entry.reference.terminalId === "t1")!;
    expect(parent.helpers).toMatchObject([
      { reference: { terminalId: "t8" }, depth: 1 },
      { reference: { terminalId: "t4" }, depth: 1 },
      { reference: { terminalId: "t11" }, depth: 1 },
      { reference: { terminalId: "t3" }, depth: 1 },
      { reference: { terminalId: "t9" }, depth: 2 },
    ]);
  });

  test("only agents with panes can lead a row when their ancestor is missing", () => {
    expect(addresses(sections[2]!.rows.map(({ entry }) => entry))).toEqual(["t10"]);
  });

  test("⌘J 依次走过等你处理（含 helper），到末尾回到开头", () => {
    expect(addresses(attentionOrder(sections))).toEqual(["t7", "t2", "t8"]);
    const next = (address?: string) =>
      nextAttention(
        sections,
        address ? { environmentId: "env", coreId: "core", terminalId: address } : undefined,
      )?.reference.terminalId;
    expect(next()).toBe("t7");
    expect(next("t7")).toBe("t2");
    expect(next("t2")).toBe("t8");
    expect(next("t8")).toBe("t7");
    expect(next("t1")).toBe("t7");
  });

  test("没有等你处理时 ⌘J 不跳", () => {
    expect(nextAttention(arrangeInbox([entry("t1", "in_progress", 1)]), undefined)).toBeUndefined();
  });

  test("当前终端是唯一待处理项时 ⌘J 放行", () => {
    const only = entry("t1", "needs_you", 1);
    const inbox = arrangeInbox([only, entry("t2", "in_progress", 2)]);
    expect(nextAttention(inbox, only.reference)).toBeUndefined();
    expect(nextAttention(inbox, undefined)).toEqual(only);
  });

  test("父子成环时不死循环", () => {
    const cycle = arrangeInbox([
      entry("a", "in_progress", 1, "b"),
      entry("b", "in_progress", 2, "a"),
    ]);
    const rows = cycle.find(({ group }) => group === "active")!.rows;
    expect(rows.length + rows.reduce((sum, row) => sum + row.helpers.length, 0)).toBe(2);
  });
});
