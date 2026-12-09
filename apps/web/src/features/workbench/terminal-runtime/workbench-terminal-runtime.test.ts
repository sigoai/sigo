import type { LayoutNode } from "@sigo/layout/contract";
import type { TerminalGrid } from "@sigo/terminals/contract";
import { describe, expect, test } from "vitest";

import { tabKey, type StagePosition, type TabKey } from "../canvas-stage.ts";
import {
  WorkbenchTerminalRuntime,
  type RuntimeLayout,
  type RuntimeSession,
  type RuntimeTerminalSpec,
} from "./workbench-terminal-runtime.ts";

// ADR-0047 decision 1: the runtime owns terminal mounts from layout topology alone, with no React or DOM.

const terminal = (id: string, address: string): LayoutNode => ({
  type: "block",
  id,
  content: { terminal: address },
});
const split = (id: string, children: LayoutNode[]): LayoutNode => ({ type: "row", id, children });

class FakeSession implements RuntimeSession {
  disposed = false;
  readonly pastes: string[] = [];
  readonly spec: RuntimeTerminalSpec;
  constructor(spec: RuntimeTerminalSpec) {
    this.spec = spec;
  }
  guardedPaste(text: string) {
    this.pastes.push(text);
    return Promise.resolve({ status: "sent" } as const);
  }
  dispose() {
    this.disposed = true;
  }
}

class FakeLayout implements RuntimeLayout {
  background: ReadonlyMap<TabKey, LayoutNode> = new Map();
  setBackgroundTabs(roots: ReadonlyMap<TabKey, LayoutNode>) {
    this.background = roots;
  }
  predictGrid(position: StagePosition): TerminalGrid | undefined {
    // Fixed per-Tab prediction stands in for the layout engine.
    return position.tab.tab.endsWith("wide") ? { cols: 160, rows: 40 } : { cols: 80, rows: 24 };
  }
}

function harness() {
  const sessions: FakeSession[] = [];
  const runtime = new WorkbenchTerminalRuntime((spec) => {
    const session = new FakeSession(spec);
    sessions.push(session);
    return session;
  });
  const live = (session: FakeSession) => !session.disposed;
  return { runtime, sessions, live };
}

/** 10 Projects (Spaces), 4 Tabs each, 2-3 panes per Tab: 94 terminals. */
function workbench() {
  const spaces = Array.from({ length: 10 }, (_, s) => ({
    id: `space-${s}`,
    tabs: Array.from({ length: 4 }, (_, t) => {
      const panes = s * 4 + t < 14 ? 3 : 2;
      return {
        id: t === 0 ? `tab-${s}-${t}-wide` : `tab-${s}-${t}`,
        root: split(
          `split-${s}-${t}`,
          Array.from({ length: panes }, (_, p) =>
            terminal(`pane-${s}-${t}-${p}`, `t-${s}-${t}-${p}`),
          ),
        ),
      };
    }),
  }));
  return spaces;
}

describe("WorkbenchTerminalRuntime", () => {
  test("mounts every live terminal of a 10-Project, 40-Tab, 94-pane layout without React, sized from layout prediction", () => {
    const { runtime, sessions, live } = harness();
    const scope = runtime.scope({ environmentId: "env", coreId: "core", relay: false });
    const layout = new FakeLayout();
    scope.setLayout(layout);
    scope.setTopology(workbench(), () => "live");
    expect(sessions.filter(live)).toHaveLength(94);
    expect(layout.background.size).toBe(40);
    const wide = sessions.find((session) => session.spec.reference.address === "t-0-0-1");
    expect(wide?.spec).toMatchObject({
      position: { tab: tabKey("space-0", "tab-0-0-wide"), pane: "pane-0-0-1" },
      reference: { environmentId: "env", coreId: "core", address: "t-0-0-1" },
      sizeHint: { cols: 160, rows: 40 },
      recovery: false,
      relay: false,
    });
    expect(sessions.find((s) => s.spec.reference.address === "t-9-3-1")?.spec.sizeHint).toEqual({
      cols: 80,
      rows: 24,
    });
  });

  test("waits for the stage before mounting and never opens streams for finished terminals", () => {
    const { runtime, sessions, live } = harness();
    const scope = runtime.scope({ environmentId: "env", coreId: "core", relay: false });
    const spaces = [
      {
        id: "s",
        tabs: [{ id: "t", root: split("r", [terminal("a", "ta"), terminal("b", "tb")]) }],
      },
    ];
    scope.setTopology(spaces, (address) => (address === "tb" ? "finished" : "live"));
    expect(sessions).toHaveLength(0);
    scope.setLayout(new FakeLayout());
    expect(sessions.filter(live).map((session) => session.spec.reference.address)).toEqual(["ta"]);
  });

  test("keeps a session across Tab switches and topology refreshes, and disposes it once the pane leaves the layout", () => {
    const { runtime, sessions, live } = harness();
    const scope = runtime.scope({ environmentId: "env", coreId: "core", relay: false });
    scope.setLayout(new FakeLayout());
    const first = [
      {
        id: "s",
        tabs: [{ id: "t", root: split("r", [terminal("a", "ta"), terminal("b", "tb")]) }],
      },
    ];
    scope.setTopology(first, () => "live");
    const a = scope.slot({ tab: tabKey("s", "t"), pane: "a" });
    // Layout refresh with the same panes (new object identity): nothing remounts.
    scope.setTopology(structuredClone(first), () => "live");
    expect(scope.slot({ tab: tabKey("s", "t"), pane: "a" })).toBe(a);
    expect(sessions).toHaveLength(2);
    // Pane b closed.
    scope.setTopology([{ id: "s", tabs: [{ id: "t", root: terminal("a", "ta") }] }], () => "live");
    expect(sessions.filter(live).map((session) => session.spec.reference.address)).toEqual(["ta"]);
    expect(scope.slot({ tab: tabKey("s", "t"), pane: "b" })).toBeUndefined();
  });

  test("a terminal that finishes while mounted keeps its session so the last frame stays", () => {
    const { runtime, sessions, live } = harness();
    const scope = runtime.scope({ environmentId: "env", coreId: "core", relay: false });
    scope.setLayout(new FakeLayout());
    const spaces = [{ id: "s", tabs: [{ id: "t", root: terminal("a", "ta") }] }];
    scope.setTopology(spaces, () => "live");
    scope.setTopology(spaces, () => "finished");
    expect(sessions.filter(live)).toHaveLength(1);
  });

  test("recovery remounts every session with takeover arbitration", () => {
    const { runtime, sessions, live } = harness();
    const scope = runtime.scope({ environmentId: "env", coreId: "core", relay: false });
    scope.setLayout(new FakeLayout());
    scope.setTopology(workbench().slice(0, 1), () => "live");
    const before = sessions.filter(live);
    scope.recover();
    expect(before.every((session) => session.disposed)).toBe(true);
    const after = sessions.filter(live);
    expect(after).toHaveLength(before.length);
    expect(after.every((session) => session.spec.recovery)).toBe(true);
  });

  test("relayed Environments mount through the same runtime under the remote mount policy", () => {
    const { runtime, sessions } = harness();
    const scope = runtime.scope({ environmentId: "remote", coreId: "core", relay: true });
    scope.setLayout(new FakeLayout());
    scope.setTopology(workbench().slice(0, 2), () => "live");
    expect(sessions).toHaveLength(sessions.filter((session) => session.spec.relay).length);
    expect(sessions.length).toBeGreaterThan(0);
  });

  test("routes guarded paste to a background terminal and refuses unknown terminals", async () => {
    const { runtime, sessions } = harness();
    const scope = runtime.scope({ environmentId: "env", coreId: "core", relay: false });
    scope.setLayout(new FakeLayout());
    scope.setTopology(workbench().slice(0, 1), () => "live");
    await expect(
      runtime.guardedPaste(
        { environmentId: "env", coreId: "core", address: "t-0-3-1" },
        "src/a.ts",
      ),
    ).resolves.toEqual({ status: "sent" });
    expect(sessions.find((s) => s.spec.reference.address === "t-0-3-1")?.pastes).toEqual([
      "src/a.ts",
    ]);
    await expect(
      runtime.guardedPaste({ environmentId: "env", coreId: "core", address: "gone" }, "x"),
    ).resolves.toEqual({ status: "aborted", reason: "unavailable" });
  });

  test("disposing a scope releases its sessions and background Tabs", () => {
    const { runtime, sessions, live } = harness();
    const scope = runtime.scope({ environmentId: "env", coreId: "core", relay: false });
    const layout = new FakeLayout();
    scope.setLayout(layout);
    scope.setTopology(workbench().slice(0, 1), () => "live");
    scope.dispose();
    expect(sessions.filter(live)).toHaveLength(0);
    expect(layout.background.size).toBe(0);
    expect(runtime.scope({ environmentId: "env", coreId: "core", relay: false })).not.toBe(scope);
  });
});
