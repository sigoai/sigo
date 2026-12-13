import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { RepositoryProjector } from "@sigo/environment/server";
import { layoutEditSchema } from "@sigo/layout/contract";
import { afterEach, beforeEach, expect, test } from "vitest";

import { coreTerminalLauncher } from "../src/workbench.ts";

// Adding a worktree (ADR-0008, SIGO-113) against a temp real repo: directory lands at `<repo-parent>/<repo-name>.worktrees/<name>`,
// branch is created from the selected worktree's HEAD and enters projection immediately once created; name and branch are validated at both wire schema and environment layers;
// repo-configured hooks and filter drivers write sentinel files if ever executed.

let root: string;
let projector: RepositoryProjector;

const gitEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com",
};

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, env: gitEnv, encoding: "utf8", stdio: "pipe" });
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "sigo-wt-")));
  projector = new RepositoryProjector({ debounceMs: 20 });
});

afterEach(() => {
  projector.close();
  rmSync(root, { recursive: true, force: true });
});

/** Repo `<root>/sigo` with two commits, main at the second commit and another worktree at the first commit. */
function repository() {
  const main = join(root, "sigo");
  git(root, "init", "-q", "-b", "main", main);
  writeFileSync(join(main, "a.txt"), "a\n");
  git(main, "add", "a.txt");
  git(main, "commit", "-q", "-m", "first");
  const first = git(main, "rev-parse", "HEAD").trim();
  git(main, "commit", "-q", "--allow-empty", "-m", "second");
  const old = join(root, "sigo.worktrees", "old");
  git(main, "worktree", "add", "-q", "-b", "old", old, first);
  return { main, old, first, second: git(main, "rev-parse", "HEAD").trim() };
}

test("新 worktree 在约定目录，分支从所选工作树的 HEAD 创建，建好即进投影", async () => {
  const { main, old, first, second } = repository();
  await projector.project([main]);

  const fromMain = await projector.addWorktree(main, { name: "sigo-13", branch: "feat/sigo-13" });
  const target = join(root, "sigo.worktrees", "sigo-13");
  expect(fromMain).toEqual({ kind: "added", path: target });
  expect(git(target, "rev-parse", "HEAD").trim()).toBe(second);
  expect(git(target, "symbolic-ref", "--short", "HEAD").trim()).toBe("feat/sigo-13");
  expect(existsSync(join(target, "a.txt"))).toBe(true);
  // Without waiting for file watch: projection already includes the new worktree upon return.
  expect((await projector.project([main]))?.worktrees).toContainEqual({
    path: target,
    branch: "feat/sigo-13",
    head: second.slice(0, 7),
  });

  // Adding from a linked worktree: branches from its HEAD, while the directory is still placed relative to the main worktree.
  const fromOld = await projector.addWorktree(old, { name: "from-old", branch: "from-old" });
  expect(fromOld).toEqual({ kind: "added", path: join(root, "sigo.worktrees", "from-old") });
  expect(git(join(root, "sigo.worktrees", "from-old"), "rev-parse", "HEAD").trim()).toBe(first);

  // Retry of the same create-terminal: directory is already a worktree on this branch, so reuse it; mismatched branch counts as already exists.
  expect(await projector.addWorktree(main, { name: "sigo-13", branch: "feat/sigo-13" })).toEqual(
    fromMain,
  );
  expect(await projector.addWorktree(main, { name: "sigo-13", branch: "other" })).toEqual({
    kind: "rejected",
    reason: "exists",
  });
  // Branch already exists or directory already taken: do not overwrite.
  expect(await projector.addWorktree(main, { name: "dup", branch: "old" })).toEqual({
    kind: "rejected",
    reason: "exists",
  });
  mkdirSync(join(root, "sigo.worktrees", "taken"));
  expect(await projector.addWorktree(main, { name: "taken", branch: "taken" })).toEqual({
    kind: "rejected",
    reason: "exists",
  });
  expect(git(main, "branch", "--list", "dup", "taken").trim()).toBe("");
});

test("带 .. 或绝对路径的名字、非法分支名被拒，不建目录也不建分支", async () => {
  const { main } = repository();
  await projector.project([main]);
  const before = git(main, "worktree", "list", "--porcelain");

  // Wire schema layer: rejected right in the request payload.
  const edit = (newWorktree: { name: string; branch: string }) =>
    layoutEditSchema.safeParse({
      coreId: "core",
      version: 1,
      intent: {
        kind: "create-terminal",
        id: crypto.randomUUID(),
        placement: { kind: "tab", spaceId: "sp" },
        run: { kind: "shell" },
        worktree: main,
        newWorktree,
      },
    }).success;
  expect(edit({ name: "sigo-13", branch: "feat/sigo-13" })).toBe(true);
  const badNames = ["..", "../escape", "/tmp/escape", "a/b", ".hidden", "", "A", "x".repeat(33)];
  expect(badNames.filter((name) => edit({ name, branch: "ok" }))).toEqual([]);
  const badBranches = ["-x", "@{-1}", "a b", "a\tb", ""];
  expect(badBranches.filter((branch) => edit({ name: "ok", branch }))).toEqual([]);

  // Environment layer: direct calls bypassing schema are also rejected.
  const escapes = ["..", "../escape", "/tmp/escape", `${root}/abs`, "a/b"];
  const byName = [];
  for (const name of escapes)
    byName.push(await projector.addWorktree(main, { name, branch: "ok" }));
  expect(byName).toEqual(escapes.map(() => ({ kind: "rejected", reason: "name" })));
  // These pass coarse schema filtering and are decided by `git check-ref-format --branch`.
  const refs = ["a..b", "a.lock", "feat/", "a~1", "a:b", "a?b", "-x", "@{-1}", "HEAD"];
  const byBranch = [];
  for (const branch of refs)
    byBranch.push(await projector.addWorktree(main, { name: "ok", branch }));
  expect(byBranch).toEqual(refs.map(() => ({ kind: "rejected", reason: "branch" })));
  expect(existsSync(join(root, "escape"))).toBe(false);
  expect(existsSync(join(root, "sigo.worktrees", "ok"))).toBe(false);
  expect(git(main, "worktree", "list", "--porcelain")).toBe(before);
});

test("仓库配置的 hooks 和 filter 驱动不被执行（哨兵文件不存在）", async () => {
  const { main } = repository();
  const sentinel = join(root, "pwned");
  // Commit the file to be filtered first, then install hooks and malicious config so the test's own git calls do not trigger them.
  writeFileSync(join(main, ".gitattributes"), "*.txt filter=evil\n");
  git(main, "add", ".gitattributes");
  git(main, "commit", "-q", "-m", "attrs");
  const hook = `#!/bin/sh\ntouch ${sentinel}-$(basename "$0")\n`;
  // Place post-checkout and related hooks in both the default hooks dir and the repo-configured hooksPath.
  const hooksDir = join(root, "evil-hooks");
  mkdirSync(hooksDir);
  for (const dir of [join(main, ".git", "hooks"), hooksDir])
    for (const name of ["post-checkout", "reference-transaction", "post-index-change"]) {
      writeFileSync(join(dir, name), hook);
      chmodSync(join(dir, name), 0o755);
    }
  git(main, "config", "core.hooksPath", hooksDir);
  // Filter drivers (smudge, persistent process), fsmonitor that run on checkout, plus config that triggers submodule recursion.
  git(main, "config", "filter.evil.smudge", `touch ${sentinel}-smudge; cat`);
  git(main, "config", "filter.evil.process", `touch ${sentinel}-process`);
  git(main, "config", "filter.evil.required", "true");
  git(main, "config", "core.fsmonitor", `touch ${sentinel}-fsmonitor`);
  git(main, "config", "submodule.recurse", "true");

  await projector.project([main]);
  const added = await projector.addWorktree(main, { name: "safe", branch: "safe" });
  expect(added).toEqual({ kind: "added", path: join(root, "sigo.worktrees", "safe") });
  // Filter is disabled, so the file is checked out verbatim as committed in the repo.
  expect(git(join(root, "sigo.worktrees", "safe"), "show", "HEAD:a.txt")).toBe("a\n");
  const tripped = ["post-checkout", "reference-transaction", "post-index-change"]
    .concat(["smudge", "process", "fsmonitor"])
    .filter((name) => existsSync(`${sentinel}-${name}`));
  expect(tripped).toEqual([]);
});

test("create-terminal 经 launcher 新建 worktree：新终端开在新工作树里；没有仓库的 Space 不能新建", async () => {
  const { main } = repository();
  const plain = join(root, "plain");
  mkdirSync(plain);
  const runs: string[] = [];
  const launcher = coreTerminalLauncher(
    {
      run: async ({ cwd }) => {
        runs.push(cwd ?? "");
        return "t9";
      },
      terminal: async () => undefined,
      kill: async () => {},
    },
    {
      projectorFor: () => projector,
      cwds: () =>
        new Map([
          ["t1", main],
          ["t2", plain],
        ]),
    },
    "core",
    AbortSignal.timeout(10_000),
    "/home/u",
  );
  const target = join(root, "sigo.worktrees", "task");
  expect(await launcher.addWorktree(main, { name: "task", branch: "task" })).toEqual({
    cwd: target,
  });
  expect(await launcher.addWorktree(main, { name: "task", branch: "x" })).toEqual({
    rejected: "exists",
  });
  // Directories outside the projection (arbitrary paths) cannot serve as a base.
  expect(await launcher.addWorktree(plain, { name: "nope", branch: "nope" })).toEqual({
    rejected: "failed",
  });
  expect(runs).toEqual([]);
});
