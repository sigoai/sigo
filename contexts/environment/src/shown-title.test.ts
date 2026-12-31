import { describe, expect, it } from "vitest";

import { isUnnamedSession, shownTitle, tabLabel } from "./contract.ts";

describe("shownTitle", () => {
  it("strips leading, prefixed, and trailing agent spinner frames while preserving bare spinners", () => {
    expect(shownTitle("✳ Fix the tests")).toBe("Fix the tests");
    expect(shownTitle("⠋ working")).toBe("working");
    expect(shownTitle("◐ ✳  two of them")).toBe("two of them");
    expect(shownTitle("OC ⠋ Cleanup task")).toBe("OC Cleanup task");
    expect(shownTitle("OC ✳ Cleanup task")).toBe("OC Cleanup task");
    expect(shownTitle("Working on task ⠋")).toBe("Working on task");
    expect(shownTitle("Working on task ◐ ✳")).toBe("Working on task");
    expect(shownTitle("✳ Working on task ⠋")).toBe("Working on task");
    expect(shownTitle("~/Projects/herdr")).toBe("~/Projects/herdr");
    expect(shownTitle("π - pi")).toBe("π - pi");
    expect(shownTitle("✳")).toBe("✳");
    expect(shownTitle("⠋")).toBe("⠋");
  });

  it("strips Antigravity attention and brand prefixes without corrupting normal titles", () => {
    expect(shownTitle("Antigravity CLI · Test question tool multiple choice")).toBe(
      "Test question tool multiple choice",
    );
    expect(shownTitle("⚑ 1 needs you · Antigravity CLI · Test question tool multiple choice")).toBe(
      "Test question tool multiple choice",
    );
    expect(shownTitle("⚑ 2 need you · Antigravity CLI · Fix tests")).toBe("Fix tests");
    expect(shownTitle("⚑ 1 needs you · Antigravity CLI")).toBe("Antigravity CLI");
    expect(shownTitle("Antigravity · Fix tests")).toBe("Fix tests");
    expect(shownTitle("Antigravity - Fix tests")).toBe("Fix tests");
    expect(shownTitle("Antigravity | Fix tests")).toBe("Fix tests");
    expect(shownTitle("Antigravity CLI - Fix tests")).toBe("Fix tests");
    expect(shownTitle("Antigravity CLI: Fix tests")).toBe("Fix tests");
    expect(shownTitle("AGY · Fix tests")).toBe("Fix tests");
    expect(shownTitle("agy | Fix tests")).toBe("Fix tests");
    expect(shownTitle("⠋ Antigravity CLI · Fix tests ◐")).toBe("Fix tests");
    expect(shownTitle("Antigravity CLI · ⠋ Fix tests")).toBe("Fix tests");
    expect(shownTitle("Antigravity CLI · ⠋")).toBe("Antigravity CLI");
    expect(shownTitle("Antigravity CLI · ")).toBe("Antigravity CLI");
    expect(shownTitle("Antigravity CLI · 去掉手机版标题前缀")).toBe("去掉手机版标题前缀");

    expect(shownTitle("Antigravity")).toBe("Antigravity");
    expect(shownTitle("Antigravity CLI")).toBe("Antigravity CLI");
    expect(shownTitle("Antigravity tab title fix")).toBe("Antigravity tab title fix");
    expect(shownTitle("Antigravity-ACP fix")).toBe("Antigravity-ACP fix");
    expect(shownTitle("Antigravity: fix tab title")).toBe("Antigravity: fix tab title");
  });
});

describe("tabLabel and isUnnamedSession", () => {
  const antigravity = { key: "antigravity", name: "Antigravity", agent: true };

  it("uses stripped Antigravity summaries and falls back to program name for unnamed titles", () => {
    expect(
      tabLabel({ panes: ["t1"] }, [
        {
          terminalId: "t1",
          title: "⚑ 1 needs you · Antigravity CLI · Fix mobile header",
          program: antigravity,
        },
      ]),
    ).toBe("Fix mobile header");

    for (const unnamed of [
      "",
      "Antigravity",
      "Antigravity CLI",
      "⚑ 1 needs you · Antigravity CLI",
      "Antigravity CLI · New Conversation",
      "agy",
      "jojo@macbook: ~/repos/sigo",
    ]) {
      expect(isUnnamedSession(shownTitle(unnamed))).toBe(true);
      expect(
        tabLabel({ panes: ["t1"] }, [{ terminalId: "t1", title: unnamed, program: antigravity }]),
      ).toBe("Antigravity");
    }

    expect(
      tabLabel({ panes: ["t1"] }, [
        { terminalId: "t1", title: "Fix @sigo/layout build", program: antigravity },
      ]),
    ).toBe("Fix @sigo/layout build");
  });
});
