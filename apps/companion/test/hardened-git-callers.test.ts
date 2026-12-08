import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { captureWorktreeDiff } from "@sigo/bots/server";
import { createReadOnlyGitRunner, RepositoryProjector } from "@sigo/environment/server";
import type { ConditionTrigger } from "@sigo/routines/contract";
import { createUninitializedConditionState, evaluateConditionStep } from "@sigo/routines/server";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { createLocalRepositoryConditionPort } from "../src/routines-runtime.ts";

let root: string;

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

function createMaliciousRepo(): {
  readonly main: string;
  readonly sentinels: string;
} {
  const sentinels = join(root, "sentinels");
  mkdirSync(sentinels);
  const trap = (name: string): string => {
    const script = join(root, `${name}.sh`);
    writeFileSync(script, `#!/bin/sh\necho "$0 $*" > "${join(sentinels, name)}"\nexit 1\n`);
    chmodSync(script, 0o755);
    return script;
  };

  const origin = join(root, "origin.git");
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  const main = join(root, "main");
  git(root, "clone", "-q", origin, main);
  writeFileSync(join(main, "file.txt"), "one\n");
  writeFileSync(join(main, ".gitattributes"), "*.txt diff=evil\n");
  git(main, "add", ".");
  git(main, "commit", "-q", "-m", "initial");
  git(main, "push", "-q", "-u", "origin", "main");

  const hooks = join(root, "hooks");
  mkdirSync(hooks);
  const hook = trap("hook");
  for (const name of [
    "pre-commit",
    "post-checkout",
    "reference-transaction",
    "post-index-change",
  ]) {
    writeFileSync(join(hooks, name), `#!/bin/sh\nexec "${hook}" "$@"\n`, { mode: 0o755 });
  }

  const config: ReadonlyArray<readonly [string, string]> = [
    ["core.fsmonitor", trap("fsmonitor")],
    ["core.hooksPath", hooks],
    ["diff.external", trap("external-diff")],
    ["diff.evil.textconv", trap("textconv")],
    ["core.pager", trap("pager")],
  ];
  for (const [key, value] of config) git(main, "config", key, value);

  // Leave a dirty tracked change and an untracked file so status and diff have real work to do.
  writeFileSync(join(main, "file.txt"), "one\ntwo\n");
  writeFileSync(join(main, "untracked.txt"), "new line\n");

  return { main, sentinels };
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "sigo-hardened-git-")));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("Unified hardened read-only git callers (SIGO-418)", () => {
  test("repository projection, routines conditions, and Bot diff capture never execute malicious repo config traps", async () => {
    const { main, sentinels } = createMaliciousRepo();

    // 1. Repository projection
    const projector = new RepositoryProjector({ debounceMs: 20 });
    try {
      const projection = await projector.project([main]);
      expect(projection).toMatchObject({ branch: "main", behind: 0 });
    } finally {
      projector.close();
    }

    // 2. Routines local repository condition port (dirty_files, behind_count, branch_changed)
    const conditionPort = createLocalRepositoryConditionPort(() => 1_750_000_000_000);
    const dirty = await conditionPort.readRepositoryCondition({
      repoPath: main,
      metric: "dirty_files",
    });
    expect(dirty.value).toBe(2);

    const behind = await conditionPort.readRepositoryCondition({
      repoPath: main,
      metric: "behind_count",
    });
    expect(behind.value).toBe(0);

    const branch = await conditionPort.readRepositoryCondition({
      repoPath: main,
      metric: "branch_changed",
    });
    expect(branch.fingerprint).toBe("main");

    // 3. Bot diff capture
    const diff = await captureWorktreeDiff(main);
    expect(diff.unavailable).toBeUndefined();
    expect(diff.totalFiles).toBe(2);
    expect(diff.files.map((f) => f.path).sort()).toEqual(["file.txt", "untracked.txt"]);

    // None of the three callers triggered fsmonitor, hooks, external diff, textconv, or pager.
    expect(readdirSync(sentinels)).toEqual([]);

    // Counter-proof: unhardened git commands DO trigger the trap sentinels.
    const runUnhardened = (...args: string[]): void => {
      try {
        git(main, ...args);
      } catch {
        // Trap scripts exit 1; only sentinel file creation matters.
      }
    };
    runUnhardened("status");
    runUnhardened("diff", "--ext-diff");
    runUnhardened("diff", "--no-ext-diff", "--textconv");
    expect(readdirSync(sentinels)).toEqual(
      expect.arrayContaining(["fsmonitor", "external-diff", "textconv"]),
    );
  }, 60_000);

  test("degrades gracefully on timeout and failure across all three callers without throwing", async () => {
    const slowGit = join(root, "slow-git.sh");
    writeFileSync(slowGit, "#!/bin/sh\nexec sleep 5\n");
    chmodSync(slowGit, 0o755);

    const failGit = join(root, "fail-git.sh");
    writeFileSync(failGit, "#!/bin/sh\necho 'simulated fatal git error' >&2\nexit 128\n");
    chmodSync(failGit, 0o755);

    const repo = join(root, "repo");
    git(root, "init", "-q", "-b", "main", repo);
    writeFileSync(join(repo, "a.txt"), "a\n");
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "initial");

    // 1. Repository projection -> empty projection (undefined) on timeout and failure.
    const slowProjector = new RepositoryProjector({ git: slowGit, timeoutMs: 60 });
    const failProjector = new RepositoryProjector({ git: failGit, timeoutMs: 500 });
    try {
      expect(await slowProjector.project([repo])).toBeUndefined();
      expect(await failProjector.project([repo])).toBeUndefined();
    } finally {
      slowProjector.close();
      failProjector.close();
    }

    // 2. Routines conditions -> unavailable reading without throwing; condition never fires.
    const slowRunner = createReadOnlyGitRunner({ git: slowGit, timeoutMs: 60 });
    const failRunner = createReadOnlyGitRunner({ git: failGit, timeoutMs: 500 });
    const slowPort = createLocalRepositoryConditionPort(() => 1_000, { git: slowRunner });
    const failPort = createLocalRepositoryConditionPort(() => 2_000, { git: failRunner });

    for (const metric of ["dirty_files", "behind_count", "branch_changed"] as const) {
      const slowReading = await slowPort.readRepositoryCondition({ repoPath: repo, metric });
      expect(slowReading.value).toBeNull();
      expect(slowReading.fingerprint).toBeNull();
      expect(slowReading.details).toMatchObject({ unavailable: true, reason: "timeout" });

      const failReading = await failPort.readRepositoryCondition({ repoPath: repo, metric });
      expect(failReading.value).toBeNull();
      expect(failReading.fingerprint).toBeNull();
      expect(failReading.details).toMatchObject({ unavailable: true, reason: "failed" });
    }

    const dirtyTrigger: ConditionTrigger = {
      kind: "condition",
      source: { sourceKind: "repository", repoPath: repo, metric: "dirty_files" },
      operator: "gte",
      threshold: 1,
      pollIntervalMs: 30_000,
    };
    const armed = evaluateConditionStep(
      dirtyTrigger,
      createUninitializedConditionState(),
      { value: 0, fingerprint: "0", summary: "clean", checkedAt: 500 },
      500,
    );
    const timeoutEval = evaluateConditionStep(
      dirtyTrigger,
      armed.nextState,
      await slowPort.readRepositoryCondition({ repoPath: repo, metric: "dirty_files" }),
      1_000,
    );
    expect(timeoutEval.fired).toBe(false);
    expect(timeoutEval.nextState.state).toBe("armed");

    // 3. Bot diff capture -> marked unavailable with reason, without throwing.
    const slowDiff = await captureWorktreeDiff(repo, { git: slowRunner });
    expect(slowDiff).toEqual({
      additions: 0,
      deletions: 0,
      files: [],
      totalFiles: 0,
      unavailable: true,
      unavailableReason: "timeout",
    });

    const failDiff = await captureWorktreeDiff(repo, { git: failRunner });
    expect(failDiff).toEqual({
      additions: 0,
      deletions: 0,
      files: [],
      totalFiles: 0,
      unavailable: true,
      unavailableReason: "failed",
    });
  });
});
