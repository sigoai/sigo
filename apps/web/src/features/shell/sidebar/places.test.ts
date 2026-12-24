import type { TerminalDirectory } from "@sigo/terminals/contract";
import { describe, expect, test } from "vitest";

import { computerNote, spaceRowText, spaceTerminals } from "./places.ts";

describe("what a computer row says", () => {
  test("an online computer says nothing", () => {
    expect(computerNote({ online: true, status: "ready" })).toBeUndefined();
    expect(computerNote({ online: true, status: "connecting" })).toBeUndefined();
  });

  test("an offline computer says so, also while its recent places are shown", () => {
    expect(computerNote({ online: false, status: "connecting" })).toBe("Offline");
  });

  test("approval, a refusal and an ended session win over the online state", () => {
    expect(computerNote({ online: true, status: "approval" })).toBe("Waiting for approval");
    expect(computerNote({ online: true, status: "refused" })).toBe("No access");
    expect(computerNote({ online: true, status: "disconnected" })).toBe("Signed out");
  });

  test("a computer that cannot be reached asks for approval only when it is back", () => {
    expect(computerNote({ online: false, status: "approval" })).toBe("Offline");
  });
});

describe("what a Space row says", () => {
  const repository = {
    commonDir: "/r/.git",
    path: "/r",
    behind: undefined,
    linked: false,
    worktrees: [],
  };
  const space = {
    coreId: "c1",
    spaceId: "s1",
    name: "sigo",
    core: undefined,
    nested: false,
  };

  test("the branch, unless it is the default one, and how far it is behind", () => {
    const at = (branch: string, behind?: number) =>
      spaceRowText({ ...space, repository: { ...repository, branch, behind } });
    expect(at("feat/sigo-13").note).toBe("feat/sigo-13");
    expect(at("main").note).toBe("");
    expect(at("main", 4).note).toBe("↓4");
    expect(at("develop", 2).note).toBe("develop ↓2");
  });

  test("a worktree is named by its branch when that ends in the name of its folder", () => {
    const worktree = (name: string, branch: string) =>
      spaceRowText({ ...space, name, nested: true, repository: { ...repository, branch } });
    expect(worktree("safari-pay", "fix/safari-pay")).toMatchObject({
      label: "fix/safari-pay",
      note: "",
    });
    expect(worktree("spike", "fix/safari-pay")).toMatchObject({ label: "spike", note: "" });
  });

  test("a Space on a remote machine names the machine", () => {
    const machine = { name: "vps-tokyo", state: "connected", since: null, why: null };
    expect(spaceRowText({ ...space, machine }).title).toBe("sigo, vps-tokyo");
  });
});

test("a Space lists its running terminals in the order of its tabs and panes", () => {
  const block = (id: string, terminal: string) => ({ id, type: "block", content: { terminal } });
  const core = {
    coreId: "c1",
    terminals: [
      { terminalId: "t1", state: "live", title: "", program: { key: "zsh", name: "zsh" } },
      { terminalId: "t2", state: "exited", title: "" },
      {
        terminalId: "t3",
        state: "live",
        title: "",
        program: { key: "claude", name: "Claude Code", agent: true },
      },
      { terminalId: "t4", state: "live", title: "" },
    ],
  } as unknown as TerminalDirectory["cores"][number];
  const space = {
    id: "s1",
    tabs: [
      { id: "a", root: { id: "r", type: "row", children: [block("p3", "t3"), block("p2", "t2")] } },
      { id: "b", root: block("p1", "t1") },
      { id: "c", root: block("p1b", "t1") },
    ],
  };
  expect(spaceTerminals(space, core)).toEqual([
    { terminalId: "t3", label: "Claude Code", agent: "claude" },
    { terminalId: "t1", label: "zsh", agent: null },
  ]);
});
