import { AgentLimitState, AgentLimitWindowKind } from "@sigo/daemon-protocol";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { expect, test } from "vitest";

import { getAgentLimits } from "../client.ts";

test("agent limits decode reported windows and skip agents this client does not know", async () => {
  const rpc = createFakeRpcClient(({ method, input }) => {
    expect(method).toBe("GetAgentLimits");
    expect(input).toEqual({ coreId: "core-1", agents: ["claude-code", "codex"] });
    return {
      entries: [
        {
          agent: "claude-code",
          state: AgentLimitState.REPORTED,
          hasReportedAt: true,
          reportedAtMs: 100,
          windows: [
            {
              kind: AgentLimitWindowKind.SESSION,
              usedPercent: 40,
              hasResetsAt: true,
              resetsAtMs: 500,
            },
            { kind: AgentLimitWindowKind.OTHER, label: "Pool", usedPercent: 5 },
          ],
        },
        { agent: "codex", state: AgentLimitState.UNREPORTED, reportedAtMs: 90 },
        { agent: "future-agent", state: AgentLimitState.NONE },
      ],
    };
  });
  await expect(
    getAgentLimits(rpc, { coreId: "core-1", agents: ["claude-code", "codex"] }),
  ).resolves.toEqual({
    "claude-code": {
      state: "reported",
      reportedAt: 100,
      windows: [
        { kind: "session", label: null, usedPercent: 40, resetsAt: 500 },
        { kind: "other", label: "Pool", usedPercent: 5, resetsAt: null },
      ],
    },
    codex: { state: "unreported", reportedAt: 90 },
  });
});
