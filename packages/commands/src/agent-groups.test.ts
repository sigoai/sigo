import { expect, test } from "vitest";

import {
  agentSection,
  agentState,
  type AgentMember,
  buildAgentGroups,
  groupRows,
  isGroupOpen,
  setAgentFold,
} from "./agent-groups.ts";

interface Agent extends AgentMember<Agent> {}

function agent(key: string, values: Partial<Agent> = {}): Agent {
  return {
    key,
    state: "working",
    place: { key: "space:one", name: "One" },
    since: 1_700_000_000_000,
    pinned: false,
    withoutTab: false,
    helpers: [],
    ...values,
  };
}

test("state groups omit empty states and keep place order for equal timestamps", () => {
  const groups = buildAgentGroups(
    [
      agent("first"),
      agent("done", { state: "done" }),
      agent("second"),
      agent("latest", { since: 1_700_000_001_000 }),
      agent("waiting", { state: "needs" }),
    ],
    { sort: "need", nowMs: 1_700_000_002_000 },
  );
  expect(groups.map(({ label, members }) => [label, members.map(({ key }) => key)])).toEqual([
    ["Needs you", ["waiting"]],
    ["Done", ["done"]],
    ["Working", ["latest", "first", "second"]],
  ]);
});

test("only the chosen group or helper list changes its fold", () => {
  const [group] = buildAgentGroups(
    [agent("parent", { state: "idle", helpers: [agent("helper")] })],
    { sort: "need", nowMs: 1_700_000_002_000 },
  );
  if (!group) throw new Error("Expected Idle");
  const initial = { folded: new Set<string>(), unfolded: new Set<string>() };
  expect(isGroupOpen(group, initial)).toBe(false);
  const opened = setAgentFold(initial, group.key, true);
  expect(isGroupOpen(group, opened)).toBe(true);
  expect(groupRows(group, opened).map(({ key, expanded }) => [key, expanded])).toEqual([
    ["parent", true],
    ["helper", null],
  ]);
  const folded = setAgentFold(opened, "parent", false);
  expect(groupRows(group, folded).map(({ key, expanded }) => [key, expanded])).toEqual([
    ["parent", false],
  ]);
  expect(isGroupOpen(group, folded)).toBe(true);
  expect(groupRows(group, setAgentFold(folded, "parent", true))).toHaveLength(2);
});

test("helpers can ask for their agent, and working helpers only wake Idle", () => {
  const withHelper = (state: Agent["state"], helper: Agent["state"], off = false) =>
    agentState({ state, helpers: [agent("helper", { state: helper })], off, waits: false });
  expect(withHelper("idle", "working")).toBe("working");
  expect(withHelper("done", "working")).toBe("done");
  expect(withHelper("snoozed", "needs")).toBe("needs");
  expect(withHelper("idle", "working", true)).toBe("idle");
  expect(agentState({ state: "idle", helpers: [], off: true, waits: true })).toBe("needs");
});

test("the section counts pinned agents once, skips old tabs and names who waits by Space", () => {
  const groups = buildAgentGroups(
    [
      agent("waiting", { state: "needs", pinned: true }),
      agent("other", { state: "needs", helpers: [agent("helper", { state: "needs" })] }),
      agent("idle", { state: "idle", withoutTab: true }),
      agent("old", { state: "done", withoutTab: true }),
      agent("recent", { state: "done", withoutTab: true, since: 1_700_086_400_000 }),
    ],
    { sort: "space", nowMs: 1_700_086_400_001 },
  );
  expect(groups.map(({ label, count }) => [label, count])).toEqual([
    ["Pinned", 1],
    ["One", 2],
    ["Without a tab", 2],
  ]);
  expect(agentSection(groups, "space")).toEqual({
    count: 3,
    note: "2 need you",
    groupByLabel: "Group by: Space",
  });
});
