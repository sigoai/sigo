// @vitest-environment node

import type { RepositoryProjection, RepositoryWorktree } from "@sigo/environment/contract";
import { describe, expect, test } from "vitest";

import { cwdInWorktree, worktreeName, worktreeNameAt } from "./worktree-rows.ts";

// Pane subtitle and path matching for which Worktree contains cwd. Expected values are hardcoded in tests rather than recomputed from the implementation.

const main: RepositoryWorktree = { path: "/repo/sigo", branch: "main", head: "1111111" };
const feature: RepositoryWorktree = { path: "/repo/sigo-feat", branch: "feat/x", head: "2222222" };

function projection(worktrees: RepositoryWorktree[]): RepositoryProjection {
  return {
    commonDir: "/repo/sigo/.git",
    branch: "main",
    head: null,
    behind: null,
    worktrees,
    checkout: { path: "/repo/sigo", branch: "main", head: null, behind: null, linked: false },
  };
}

describe("cwdInWorktree", () => {
  test("按路径段判断：目录本身和子目录算，前缀相同的兄弟目录不算", () => {
    expect(cwdInWorktree("/repo/sigo", "/repo/sigo")).toBe(true);
    expect(cwdInWorktree("/repo/sigo/src", "/repo/sigo")).toBe(true);
    expect(cwdInWorktree("/repo/sigo/", "/repo/sigo")).toBe(true);
    expect(cwdInWorktree("/repo/sigo-other", "/repo/sigo")).toBe(false);
    expect(cwdInWorktree("/repo", "/repo/sigo")).toBe(false);
  });

  test("worktreeName 取目录名，忽略末尾斜杠", () => {
    expect(worktreeName("/repo/sigo-feat")).toBe("sigo-feat");
    expect(worktreeName("/repo/sigo-feat/")).toBe("sigo-feat");
  });
});

describe("worktreeNameAt", () => {
  test("终端 cwd 在哪个工作树里就取哪个名字；不在或没有投影时为空", () => {
    const repo = projection([main, feature]);
    expect(worktreeNameAt(repo, "/repo/sigo/src")).toBe("sigo");
    expect(worktreeNameAt(repo, "/repo/sigo-feat/src/app")).toBe("sigo-feat");
    expect(worktreeNameAt(repo, "/elsewhere")).toBeUndefined();
    expect(worktreeNameAt(repo, null)).toBeUndefined();
    expect(worktreeNameAt(undefined, "/repo/sigo")).toBeUndefined();
  });
});
