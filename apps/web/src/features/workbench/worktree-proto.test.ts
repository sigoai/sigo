import {
  AgentLimitState,
  AgentLimitWindowKind,
  AgentPresetAvailability,
  DaemonRpcError,
  StatusCode,
  WorktreeBranchPlanKind,
  WorktreeCatalogKind,
  WorktreeIntentKind,
  WorktreeService,
  type DaemonRpcClient,
} from "@sigo/daemon-protocol";
import { WORKTREE_CATALOG_PATH, WORKTREE_ENTER_PATH } from "@sigo/environment/contract";
import { AGENT_AVAILABILITY_PATH } from "@sigo/layout/contract";
import { AGENT_LIMITS_PATH } from "@sigo/model-access/contract";
import { SCRATCH_REMOVE_PATH, SCRATCH_SUMMON_PATH } from "@sigo/terminals/contract";
import { describe, expect, it, vi } from "vitest";

import { callProtoWorktreeRoute, isProtoWorktreePath } from "./worktree-proto.ts";

function fakeRpc(unaryImpl: (method: { path: string }, request: unknown) => Promise<unknown>) {
  return {
    unary: vi.fn(unaryImpl),
    serverStream: vi.fn(),
    clientStream: vi.fn(),
    bidiStream: vi.fn(),
    dispose: vi.fn(),
  } as unknown as DaemonRpcClient;
}

describe("worktree-proto adapter (SIGO-843)", () => {
  it("recognizes all six Worktree/Scratch/Agent-Availability/Agent-Limits paths", () => {
    expect(isProtoWorktreePath(WORKTREE_CATALOG_PATH)).toBe(true);
    expect(isProtoWorktreePath(WORKTREE_ENTER_PATH)).toBe(true);
    expect(isProtoWorktreePath(AGENT_AVAILABILITY_PATH)).toBe(true);
    expect(isProtoWorktreePath(AGENT_LIMITS_PATH)).toBe(true);
    expect(isProtoWorktreePath(SCRATCH_SUMMON_PATH)).toBe(true);
    expect(isProtoWorktreePath(SCRATCH_REMOVE_PATH)).toBe(true);
    expect(isProtoWorktreePath("/api/layout")).toBe(false);
  });

  it("maps worktree catalog repository and branch intent replies", async () => {
    const rpc = fakeRpc(async (method) => {
      expect(method.path).toBe(WorktreeService.method.getWorktreeCatalog.path);
      return {
        kind: WorktreeCatalogKind.REPOSITORY,
        source: { commonDir: "/repo/.git", checkout: "/repo" },
        main: "/repo",
        checkouts: [
          {
            path: "/repo",
            branch: "main",
            head: "abcdef1",
            space: { id: "sp-main", name: "repo" },
          },
        ],
        intent: {
          kind: WorktreeIntentKind.NEW_BRANCH,
          path: "/repo.worktrees/feat+demo",
        },
      };
    });

    const reply = await callProtoWorktreeRoute(rpc, WORKTREE_CATALOG_PATH, {
      coreId: "c1",
      spaceId: "sp-main",
      branch: "feat/demo",
    });

    expect(reply).toEqual({
      status: 200,
      body: {
        kind: "repository",
        source: { commonDir: "/repo/.git", checkout: "/repo" },
        main: "/repo",
        checkouts: [
          {
            path: "/repo",
            branch: "main",
            head: "abcdef1",
            space: { id: "sp-main", name: "repo" },
          },
        ],
        intent: {
          kind: "new-branch",
          path: "/repo.worktrees/feat+demo",
        },
      },
    });
  });

  it("maps enter worktree branch request and decodes snapshot receipt", async () => {
    const rpc = fakeRpc(async (method, req) => {
      expect(method.path).toBe(WorktreeService.method.enterWorktree.path);
      expect(req).toMatchObject({
        coreId: "c1",
        spaceId: "sp-main",
        choice: {
          case: "branch",
          value: {
            branch: "feat/demo",
            expected: {
              kind: WorktreeBranchPlanKind.NEW_BRANCH,
              path: "/repo.worktrees/feat+demo",
            },
          },
        },
      });
      return {
        spaceId: "sp-new",
        checkout: "/repo.worktrees/feat+demo",
        snapshotVersion: 4,
        snapshotValueJson: JSON.stringify({ spaces: [] }),
      };
    });

    const reply = await callProtoWorktreeRoute(rpc, WORKTREE_ENTER_PATH, {
      coreId: "c1",
      spaceId: "sp-main",
      source: { commonDir: "/repo/.git", checkout: "/repo" },
      choice: {
        kind: "branch",
        branch: "feat/demo",
        expected: { kind: "new-branch", path: "/repo.worktrees/feat+demo" },
      },
    });

    expect(reply).toEqual({
      status: 200,
      body: {
        spaceId: "sp-new",
        checkout: "/repo.worktrees/feat+demo",
        snapshot: { version: 4, value: { spaces: [] } },
      },
    });
  });

  it("maps agent availability and local agent limits replies", async () => {
    const rpc = fakeRpc(async (method) => {
      if (method.path === WorktreeService.method.getAgentAvailability.path) {
        return {
          claude: AgentPresetAvailability.AVAILABLE,
          codex: AgentPresetAvailability.MISSING,
          opencode: AgentPresetAvailability.AVAILABLE,
          antigravity: AgentPresetAvailability.MISSING,
        };
      }
      return {
        entries: [
          {
            agent: "claude-code",
            state: AgentLimitState.REPORTED,
            hasReportedAt: true,
            reportedAtMs: 1_700_000_000_000,
            windows: [
              {
                kind: AgentLimitWindowKind.SESSION,
                label: undefined,
                usedPercent: 42,
                hasResetsAt: true,
                resetsAtMs: 1_700_003_600_000,
              },
            ],
          },
          {
            agent: "codex",
            state: AgentLimitState.NONE,
            hasReportedAt: false,
            reportedAtMs: 0,
            windows: [],
          },
        ],
      };
    });

    const avail = await callProtoWorktreeRoute(rpc, AGENT_AVAILABILITY_PATH, { coreId: "c1" });
    expect(avail).toEqual({
      status: 200,
      body: {
        claude: "available",
        codex: "missing",
        opencode: "available",
        antigravity: "missing",
      },
    });

    const limits = await callProtoWorktreeRoute(rpc, AGENT_LIMITS_PATH, {
      coreId: "c1",
      agents: ["claude-code", "codex"],
    });
    expect(limits).toEqual({
      status: 200,
      body: {
        "claude-code": {
          state: "reported",
          reportedAt: 1_700_000_000_000,
          windows: [
            {
              kind: "session",
              label: null,
              usedPercent: 42,
              resetsAt: 1_700_003_600_000,
            },
          ],
        },
        codex: { state: "none" },
      },
    });
  });

  it("maps scratch summon, remove, and domain error codes to HTTP statuses", async () => {
    const rpc = fakeRpc(async (method) => {
      if (method.path === WorktreeService.method.summonScratch.path) {
        return {
          reference: { environmentId: "env-1", coreId: "c1", address: "t9" },
          root: "/repo",
          name: "repo",
        };
      }
      throw new DaemonRpcError(
        StatusCode.NOT_FOUND,
        "terminal_unavailable",
        "Terminal unavailable.",
      );
    });

    const summoned = await callProtoWorktreeRoute(rpc, SCRATCH_SUMMON_PATH, {
      target: {
        kind: "terminal",
        reference: { environmentId: "env-1", coreId: "c1", address: "t1" },
      },
    });
    expect(summoned).toEqual({
      status: 200,
      body: {
        reference: { environmentId: "env-1", coreId: "c1", address: "t9" },
        root: "/repo",
        name: "repo",
      },
    });

    const removedErr = await callProtoWorktreeRoute(rpc, SCRATCH_REMOVE_PATH, {
      reference: { environmentId: "env-1", coreId: "c1", address: "t9" },
    });
    expect(removedErr).toEqual({
      status: 404,
      body: { error: "terminal_unavailable" },
    });

    const badReq = await callProtoWorktreeRoute(rpc, WORKTREE_CATALOG_PATH, { coreId: "" });
    expect(badReq).toEqual({ status: 400, body: { error: "invalid_request" } });
  });
});
