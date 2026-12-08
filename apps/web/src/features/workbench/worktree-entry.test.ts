import { describe, expect, test } from "vitest";

import type { ComputerSpace } from "./computer-spaces.ts";
import {
  gestureCreation,
  spaceAtCheckout,
  worktreeBase,
  worktreeChoices,
  type WorktreeChoice,
} from "./worktree-entry.ts";

// Worktree entry (SIGO-199): list checkouts from repository projection and recognize the Space on a checkout.

const repository = {
  commonDir: "/r/sigo/.git",
  path: "/r/sigo-feat",
  branch: "feat/x",
  behind: undefined,
  linked: true,
  worktrees: [
    { path: "/r/sigo", branch: "main", head: "1111111" },
    { path: "/r/sigo-feat", branch: "feat/x", head: "2222222" },
    { path: "/r/sigo.worktrees/sigo-3", branch: null, head: "abcdef0" },
  ],
};

function space(spaceId: string, path: string, coreId = "core-a", name = spaceId): ComputerSpace {
  return {
    coreId,
    spaceId,
    name,
    core: undefined,
    nested: false,
    repository: { ...repository, path },
  };
}

describe("spaceAtCheckout", () => {
  const spaces = [
    space("sp-main", "/r/sigo/", "core-a", "sigo"),
    space("sp-feat", "/r/sigo-feat", "core-a", "工作树"),
    space("sp-other-core", "/r/sigo", "core-b"),
  ];

  test("按目标 core 和检出路径认 Space，忽略结尾斜杠", () => {
    expect(spaceAtCheckout(spaces, "core-a", "/r/sigo")?.spaceId).toBe("sp-main");
    expect(spaceAtCheckout(spaces, "core-a", "/r/sigo-feat")?.spaceId).toBe("sp-feat");
    expect(spaceAtCheckout(spaces, "core-a", "/r/missing")).toBeUndefined();
  });

  test("另一台 core 上的同一路径不算同一个检出", () => {
    expect(spaceAtCheckout(spaces, "core-a", "/r/sigo")?.spaceId).not.toBe("sp-other-core");
  });

  test("投影这一轮算不出时按 Space 的 folder 认出检出，避免重复建 Space（review K4）", () => {
    const pending: ComputerSpace = {
      coreId: "core-a",
      spaceId: "sp-pending",
      name: "暂时读不到",
      core: undefined,
      folder: "/r/sigo.worktrees/sigo-3/src",
      nested: false,
    };
    expect(spaceAtCheckout([pending], "core-a", "/r/sigo.worktrees/sigo-3")?.spaceId).toBe(
      "sp-pending",
    );
    expect(spaceAtCheckout([pending], "core-a", "/r/sigo")).toBeUndefined();
    // Segment comparison: another directory sharing a string prefix does not match this checkout.
    expect(spaceAtCheckout([pending], "core-a", "/r/sigo.worktrees/sigo-30")).toBeUndefined();
  });
});

describe("worktreeChoices", () => {
  test("主检出在前，标出分支和已有 Space；没有 Space 的检出也列出", () => {
    const choices = worktreeChoices(
      repository,
      [space("sp-main", "/r/sigo"), space("sp-feat", "/r/sigo-feat")],
      "core-a",
    );
    expect(
      choices.map(({ path, name, branch, main, space: space_ }) => [
        path,
        name,
        branch,
        main,
        space_?.spaceId,
      ]),
    ).toEqual([
      ["/r/sigo", "sigo", "main", true, "sp-main"],
      ["/r/sigo-feat", "sigo-feat", "feat/x", false, "sp-feat"],
      ["/r/sigo.worktrees/sigo-3", "sigo-3", "abcdef0", false, undefined],
    ]);
    expect(worktreeChoices(undefined, [], "core-a")).toEqual([]);
  });
});

describe("worktreeBase", () => {
  const choices: WorktreeChoice[] = [
    {
      path: "/r/sigo",
      name: "sigo",
      branch: "main",
      main: true,
      space: undefined,
    },
    {
      path: "/r/sigo-feat",
      name: "sigo-feat",
      branch: "feat/x",
      main: false,
      space: undefined,
    },
  ];

  test("从当前 Space 实际所在的检出建新工作树；不在列表里时退回主检出", () => {
    expect(worktreeBase(repository, choices)?.path).toBe("/r/sigo-feat");
    expect(worktreeBase({ ...repository, path: "/r/sigo.worktrees/gone" }, choices)?.path).toBe(
      "/r/sigo",
    );
    expect(worktreeBase(undefined, choices)).toBeUndefined();
  });
});

describe("gestureCreation", () => {
  const existing = { path: "/r/sigo", name: "", branch: "" };
  const worktree = { path: "/r/sigo", name: "sigo-3", branch: "feat/sigo-3" };

  test("同一个请求内容重试复用 id，换了检出或名字/分支就换新 id（review K5）", () => {
    let next = 0;
    const newId = () => `id-${++next}`;
    const first = gestureCreation(undefined, existing, newId);
    expect(gestureCreation(first, existing, newId)).toBe(first);
    const moved = gestureCreation(first, { path: "/r/sigo-feat", name: "", branch: "" }, newId);
    expect(moved.id).not.toBe(first.id);
    const renamed = gestureCreation(first, { ...worktree, name: "other" }, newId);
    expect(renamed.id).not.toBe(first.id);
    // The same request for a same-named Worktree is still reused.
    expect(gestureCreation(first, worktree, newId)).not.toBe(first);
  });
});
