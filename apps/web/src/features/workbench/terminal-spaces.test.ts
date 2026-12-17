import type { LayoutView } from "@sigo/layout/client";
import type { LayoutNode } from "@sigo/layout/contract";
import { describe, expect, test } from "vitest";

import { terminalSpaceKey, terminalSpaceNames } from "./terminal-spaces.ts";

// F4: terminal -> Space mapping. A terminal address is only unique within a core, so each core resolves against its own layout;
// if the same terminal appears in Panes across multiple Spaces, pick the first one in layout order.

function pane(id: string, terminal: string): LayoutNode {
  return { id, type: "block", content: { terminal } };
}

function split(terminal: string): LayoutNode {
  return {
    id: "g1",
    type: "row",
    children: [pane("p1", terminal), pane("p2", "t-other")],
  };
}

function layout(...spaces: { id: string; name: string | null; terminal: string }[]): LayoutView {
  return {
    version: 1,
    value: {
      spaces: spaces.map(({ id, name, terminal }) => ({
        id,
        name,
        tabs: [{ id: `tb-${id}`, root: split(terminal) }],
      })),
    },
  };
}

const cores = [
  { coreId: "core-a", terminals: [{ terminalId: "t7" }, { terminalId: "t9" }] },
  { coreId: "core-b", terminals: [{ terminalId: "t7" }] },
];

describe("terminalSpaceNames", () => {
  test("终端在窗格里时映射到 Space 名", () => {
    const names = terminalSpaceNames(cores, [layout({ id: "sp1", name: "sigo", terminal: "t7" })]);
    expect(names.get(terminalSpaceKey("core-a", "t7"))).toBe("sigo");
  });

  test("终端不在任何窗格里时不进映射", () => {
    const names = terminalSpaceNames(cores, [layout({ id: "sp1", name: "sigo", terminal: "t7" })]);
    expect(names.has(terminalSpaceKey("core-a", "t9"))).toBe(false);
  });

  test("同一终端出现在多个 Space 里时取布局里的第一个", () => {
    const names = terminalSpaceNames(cores, [
      layout(
        { id: "sp1", name: "sigo", terminal: "t7" },
        { id: "sp2", name: "docs", terminal: "t7" },
      ),
    ]);
    expect(names.get(terminalSpaceKey("core-a", "t7"))).toBe("sigo");
  });

  test("同地址在不同 core 里各映射到自己的 Space，不串 core", () => {
    const names = terminalSpaceNames(cores, [
      layout({ id: "sp1", name: "sigo", terminal: "t7" }),
      layout({ id: "sp2", name: "berth", terminal: "t7" }),
    ]);
    expect(names.get(terminalSpaceKey("core-a", "t7"))).toBe("sigo");
    expect(names.get(terminalSpaceKey("core-b", "t7"))).toBe("berth");
  });

  test("Space 没起名时按布局序号补 Space N", () => {
    const names = terminalSpaceNames(cores, [
      layout(
        { id: "sp1", name: "sigo", terminal: "t9" },
        { id: "sp2", name: null, terminal: "t7" },
      ),
    ]);
    expect(names.get(terminalSpaceKey("core-a", "t7"))).toBe("Space 2");
  });

  test("空名称的终端副标题和侧栏用同一个落点命名", () => {
    const view = layout({ id: "sp1", name: null, terminal: "t7" });
    view.places = { sp1: "/repos/edgeX-core-app" };
    view.home = "/Users/developer";
    const names = terminalSpaceNames(cores, [view]);
    expect(names.get(terminalSpaceKey("core-a", "t7"))).toBe("edgeX-core-app");
  });

  test("布局还没读到时没有映射", () => {
    expect(terminalSpaceNames(cores, [undefined, undefined]).size).toBe(0);
  });
});
