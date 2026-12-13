import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { RepositoryProjection } from "@sigo/environment/contract";
import type { LayoutSnapshot } from "@sigo/layout/contract";
import { expect, test } from "vitest";

import { coreTerminalLauncher, projectSpaceRepositories } from "../src/workbench.ts";

// SIGO-198 review J4: Spaces whose place is unavailable are recorded in pending so clients hold off writing back order;
// Spaces whose place is known but outside a Git repository are not pending and still group at the top level.

const projection = (path: string): RepositoryProjection => ({
  commonDir: "/repo/.git",
  branch: "main",
  head: null,
  behind: 0,
  worktrees: [{ path, branch: "main", head: "1111111" }],
  checkout: { path, branch: "main", head: null, behind: 0, linked: false },
});

function document(terminals: (string | undefined)[]): LayoutSnapshot {
  return {
    spaces: terminals.map((terminal, index) => ({
      id: `sp-${index}`,
      name: `space-${index}`,
      folder: "",
      tabs: [
        {
          id: `tb-${index}`,
          root: {
            id: `tb-${index}`,
            type: "row",
            children: [
              { id: `p-${index}`, type: "block", content: { terminal: terminal ?? "gone" } },
            ],
          },
        },
      ],
    })),
  };
}

test("落点未知记 pending；已知不在 Git 的 Space 不算 pending", async () => {
  const repo = projection("/repo/main");
  const repositories = {
    projectorFor: () => ({
      project: async (places: readonly string[]) => {
        if (places[0] === "/repo/main") return repo;
        if (places[0] === "/repo/feature") return projection("/repo/feature");
        return undefined;
      },
      addWorktree: async (): Promise<{ kind: "rejected"; reason: "failed" }> => ({
        kind: "rejected",
        reason: "failed",
      }),
    }),
    cwds: () =>
      new Map([
        ["t-main", "/repo/main"],
        ["t-plain", "/plain"],
      ]),
  };
  // sp-0: terminal has cwd in repo; sp-1: terminal exited with empty folder -> pending;
  // sp-2: terminal in non-Git dir -> known not in repo; sp-3: terminal has no cwd dir but folder is a worktree -> use folder.
  const layout = document(["t-main", "t-gone", "t-plain", "t-gone"]);
  layout.spaces[3]!.folder = "/repo/feature";
  const result = await projectSpaceRepositories(repositories, { coreId: "core-1" }, layout);
  expect(Object.keys(result.repositories).sort()).toEqual(["sp-0", "sp-3"]);
  // Places and repository projections share the same source: non-Git dirs still have a place; only Spaces whose place cannot be resolved go to pending.
  expect(result.places).toEqual({
    "sp-0": "/repo/main",
    "sp-2": "/plain",
    "sp-3": "/repo/feature",
  });
  expect(result.pending).toEqual(["sp-1"]);
});

test("同一轮里落在同一目录的 Space 只投影一次（SIGO-195 review C7）", async () => {
  let calls = 0;
  const repositories = {
    projectorFor: () => ({
      project: async () => {
        calls += 1;
        return projection("/repo/main");
      },
      addWorktree: async (): Promise<{ kind: "rejected"; reason: "failed" }> => ({
        kind: "rejected",
        reason: "failed",
      }),
    }),
    cwds: () =>
      new Map([
        ["t-a", "/repo/main"],
        ["t-b", "/repo/main"],
      ]),
  };
  const result = await projectSpaceRepositories(
    repositories,
    { coreId: "core-1" },
    document(["t-a", "t-b"]),
  );
  expect(Object.keys(result.repositories)).toEqual(["sp-0", "sp-1"]);
  expect(result.places).toEqual({ "sp-0": "/repo/main", "sp-1": "/repo/main" });
  expect(calls).toBe(1);
});

test("新 Space 的 worktree 是明确检出：目录还在才接受，已删目录不退回主目录（SIGO-199 review K2）", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sigo-worktree-cwd-")));
  const home = join(root, "home");
  const checkout = join(root, "checkout");
  mkdirSync(home);
  mkdirSync(checkout);
  try {
    const launcher = coreTerminalLauncher(
      {} as Parameters<typeof coreTerminalLauncher>[0],
      undefined,
      "core-1",
      new AbortController().signal,
      home,
    );
    expect(await launcher.cwd(undefined, checkout)).toBe(checkout);
    expect(await launcher.cwd(undefined, join(root, "gone"))).toBeUndefined();
    // Without a worktree identifier, fall back to the home directory: group header "+" fallback when focused dir is unavailable follows parent ticket semantics (SIGO-197).
    expect(await launcher.cwd(undefined, null)).toBe(home);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
