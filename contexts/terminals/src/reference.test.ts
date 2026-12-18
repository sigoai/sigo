import { expect, test } from "vitest";

import { parseCoreAgentState, projectInbox } from "./infrastructure/core-inbox.ts";
import { formatTerminalId } from "./reference.ts";

test("formats terminal IDs as local herdr-core addresses", () => {
  expect(formatTerminalId("t7")).toBe("t7");
  expect(formatTerminalId("t3", "vps")).toBe("vps/t3");
  expect(formatTerminalId("vps/t3", "vps")).toBe("vps/t3");
});

test("maps herdr-core OSC 7501 words and wire address at the single serialization boundary", () => {
  expect(parseCoreAgentState("blocked")).toBe("needs_you");
  expect(parseCoreAgentState("working")).toBe("in_progress");
  expect(parseCoreAgentState("done")).toBe("done");
  expect(parseCoreAgentState("idle")).toBe("idle");
  expect(parseCoreAgentState("error")).toBe("error");
  expect(parseCoreAgentState("unknown")).toBeNull();

  const projected = projectInbox("env-1", [
    {
      coreId: "core-1",
      terminals: [
        {
          address: "t1",
          name: "claude",
          title: "",
          state: "live",
          reported: true,
          status: { state: "blocked", app: "claude", kind: "question", msg: "Approve?" },
          created_ms: 1_000,
          status_ms: 2_000,
          turn: 1,
          parent: null,
          foreground: { cwd: "/repo" },
        },
        {
          address: "t2",
          name: "codex",
          title: "",
          state: "live",
          reported: true,
          status: { state: "working", app: "codex" },
          created_ms: 1_000,
          status_ms: 2_500,
          turn: 2,
          parent: "t1",
          foreground: { cwd: "/repo" },
        },
      ],
    },
  ]);

  expect(projected.inbox.entries).toMatchObject([
    {
      reference: { environmentId: "env-1", coreId: "core-1", terminalId: "t1" },
      state: "needs_you",
      group: "attention",
      request: {
        reference: { environmentId: "env-1", coreId: "core-1", terminalId: "t1" },
        createdAt: 1_000,
        turn: 1,
        blockedAt: 2_000,
      },
    },
    {
      reference: { environmentId: "env-1", coreId: "core-1", terminalId: "t2" },
      state: "in_progress",
      group: "active",
      parent: { environmentId: "env-1", coreId: "core-1", terminalId: "t1" },
    },
  ]);
});
