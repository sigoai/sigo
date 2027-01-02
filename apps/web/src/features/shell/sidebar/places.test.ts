import type { TerminalDirectory } from "@sigo/terminals/contract";
import { describe, expect, test } from "vitest";

import { computerNote, machineNote, spaceRowText, spaceTerminals } from "./places.ts";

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

  test("a computer still to be approved is distinct from one with a request in progress", () => {
    expect(computerNote({ online: true, status: "connecting", notApproved: true })).toBe(
      "Not approved",
    );
    expect(computerNote({ online: true, status: "approval", notApproved: true })).toBe(
      "Waiting for approval",
    );
    expect(computerNote({ online: false, status: "connecting", notApproved: true })).toBe(
      "Offline",
    );
  });
});

describe("what a Space row says", () => {
  const space = {
    coreId: "c1",
    spaceId: "s1",
    name: "sigo",
    core: undefined,
    machine: undefined,
    branch: "",
    nested: false,
  };

  test("the branch, unless it is the default one, and how far it is behind", () => {
    const at = (branch: string, behind?: number) =>
      spaceRowText({ ...space, branch, ...(behind && { behind }) });
    expect(at("feat/sigo-13").note).toBe("feat/sigo-13");
    expect(at("main").note).toBe("");
    expect(at("main", 4).note).toBe("↓4");
    expect(at("develop", 2).note).toBe("develop ↓2");
  });

  test("a worktree is named by its branch when that ends in the name of its folder", () => {
    const worktree = (name: string, branch: string) =>
      spaceRowText({ ...space, name, nested: true, branch });
    expect(worktree("safari-pay", "fix/safari-pay")).toMatchObject({
      label: "fix/safari-pay",
      note: "",
    });
    expect(worktree("spike", "fix/safari-pay")).toMatchObject({ label: "spike", note: "" });
  });

  test("a Space on a remote machine names the machine", () => {
    const machine = {
      id: "m1",
      name: "vps-tokyo",
      state: "connected",
      since: null,
      why: null,
      host: null,
      version: null,
    };
    expect(spaceRowText({ ...space, machine }).title).toBe("sigo, vps-tokyo");
    expect(machineNote(machine)).toBeUndefined();
    expect(machineNote({ ...machine, state: "needs_login" })).toBe("Sign in again");
  });
});

test("a Space lists its running terminals in its own order", () => {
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
  expect(spaceTerminals({ terminals: ["t3", "t2", "t1"] }, core)).toEqual([
    { terminalId: "t3", label: "Claude Code", agent: "claude" },
    { terminalId: "t1", label: "zsh", agent: null },
  ]);
});

test("a Scratch terminal is not listed with the terminals of its computer", () => {
  const core = {
    coreId: "c1",
    terminals: [
      { terminalId: "t1", state: "live", title: "zsh" },
      { terminalId: "t2", state: "live", title: "zsh", scratch: { root: "/code/sigo" } },
    ],
  } as unknown as TerminalDirectory["cores"][number];
  expect(spaceTerminals(undefined, core).map(({ terminalId }) => terminalId)).toEqual(["t1"]);
});
