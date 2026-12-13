import { execFileSync } from "node:child_process";
import {
  chmodSync,
  readdirSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { RepositoryProjection } from "@sigo/environment/contract";
import { parseWorktreeList, RepositoryProjector } from "@sigo/environment/server";
import { afterEach, beforeEach, expect, test } from "vitest";

// Repository projector against temporary real git repos (ADR-0009): branch, worktrees, behind count, and updates on branch switch, upstream commits, and cwd changes;
// malicious repo config (fsmonitor, hooks, external diff, textconv, ext transport, credential helper) writes a sentinel file if ever executed.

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

/** 7-char short commit hash of the worktree HEAD, queried directly from git independently of the projector. */
function headOf(cwd: string): string {
  return git(cwd, "rev-parse", "--short=7", "HEAD").trim();
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "sigo-repo-")));
  projector = new RepositoryProjector({ debounceMs: 20 });
});

afterEach(() => {
  projector.close();
  rmSync(root, { recursive: true, force: true });
});

/** Bare origin repo -> clone main with one commit tracking origin/main. */
function cloneWithUpstream(): { origin: string; main: string } {
  const origin = join(root, "origin.git");
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  const main = join(root, "main");
  git(root, "clone", "-q", origin, main);
  git(main, "commit", "-q", "--allow-empty", "-m", "first");
  git(main, "push", "-q", "-u", "origin", "main");
  return { origin, main };
}

/** Wait until projection satisfies the predicate: after watcher triggers recomputation, the next project call reads the updated result. */
async function until(
  cwds: string[],
  check: (projection: RepositoryProjection | undefined) => boolean,
): Promise<RepositoryProjection | undefined> {
  const deadline = Date.now() + 5000;
  for (;;) {
    const projection = await projector.project(cwds);
    if (check(projection)) return projection;
    if (Date.now() > deadline) return projection;
    await new Promise((done) => setTimeout(done, 50));
  }
}

test("主检出的分支、工作树、落后数正确，切分支、上游新提交、新工作树后更新", async () => {
  const { origin, main } = cloneWithUpstream();
  const feature = join(root, "feature");
  git(main, "worktree", "add", "-q", "-b", "feat/x", feature);
  mkdirSync(join(feature, "src"));

  // Single landing target: cwd of the first terminal (or Space folder if cwd is unavailable).
  expect(await projector.project([main])).toEqual({
    commonDir: join(main, ".git"),
    branch: "main",
    head: null,
    behind: 0,
    worktrees: [
      { path: main, branch: "main", head: headOf(main) },
      { path: feature, branch: "feat/x", head: headOf(feature) },
    ],
    checkout: { path: main, branch: "main", head: null, behind: 0, linked: false },
  });
  // Landing target inside a linked worktree: main worktree info stays unchanged, checkout switches to that worktree (SIGO-198).
  expect(await projector.project([join(feature, "src")])).toMatchObject({
    branch: "main",
    behind: 0,
    checkout: { path: feature, branch: "feat/x", head: null, behind: null, linked: true },
  });

  // Wait on the watch notification itself: project() reads on demand, so seeing the behind count change does not prove the file-watcher notification has fired yet.
  let notify!: () => void;
  const notified = new Promise<void>((resolve) => (notify = resolve));
  projector.subscribe(() => notify());

  // Another clone pushes two commits to origin; after main fetches, behind becomes 2 (computed from local tracking refs only; projector never fetches).
  const other = join(root, "other");
  git(root, "clone", "-q", origin, other);
  git(other, "commit", "-q", "--allow-empty", "-m", "second");
  git(other, "commit", "-q", "--allow-empty", "-m", "third");
  git(other, "push", "-q", "origin", "main");
  git(main, "fetch", "-q", "origin");
  expect((await until([main], (p) => p?.checkout.behind === 2))?.checkout.behind).toBe(2);
  await notified;

  // Main worktree switches to a new branch without upstream: branch updates and behind becomes null.
  git(main, "switch", "-q", "-c", "topic");
  const switched = await until([main], (p) => p?.checkout.branch === "topic");
  expect(switched).toMatchObject({ branch: "topic", checkout: { branch: "topic", behind: null } });

  // Commit on main worktree, switch back to main, and fast-forward: behind resets to zero.
  git(main, "commit", "-q", "--allow-empty", "-m", "topic work");
  git(main, "switch", "-q", "main");
  git(main, "merge", "-q", "--ff-only", "origin/main");
  expect(
    await until([main], (p) => p?.checkout.branch === "main" && p.checkout.behind === 0),
  ).toMatchObject({ branch: "main", behind: 0 });

  // Add another worktree: worktrees list updates.
  const third = join(root, "third");
  git(main, "worktree", "add", "-q", "--detach", third);
  const added = await until([main], (p) => p?.worktrees.length === 3);
  expect(added?.worktrees.at(-1)).toEqual({ path: third, branch: null, head: headOf(third) });

  // Switch branch inside linked worktree: both its worktree entry branch and checkout update.
  git(feature, "switch", "-q", "-c", "feat/y");
  const renamed = await until([feature], (p) => p?.worktrees[1]?.branch === "feat/y");
  expect(renamed?.worktrees[1]).toEqual({
    path: feature,
    branch: "feat/y",
    head: headOf(feature),
  });
  expect(renamed?.checkout).toMatchObject({ path: feature, branch: "feat/y", linked: true });
});

test("按落点顺序取第一个能认出仓库的目录；分离 HEAD 时给短提交号", async () => {
  const { main } = cloneWithUpstream();
  const second = join(root, "second");
  git(root, "init", "-q", "-b", "trunk", second);
  git(second, "commit", "-q", "--allow-empty", "-m", "only");
  const sha = git(second, "rev-parse", "HEAD").trim();
  git(second, "switch", "-q", "--detach", "HEAD");

  expect((await projector.project([main]))?.branch).toBe("main");
  // First target is outside any repo: pick the next one (SIGO-198 no longer uses majority vote across panes).
  const plain = join(root, "plain");
  mkdirSync(plain);
  expect((await projector.project([plain, second]))?.checkout).toMatchObject({
    path: second,
    branch: null,
    head: sha.slice(0, 7),
    linked: false,
  });
  expect((await projector.project([second, main]))?.checkout.path).toBe(second);
});

test("非 git 目录、不存在的目录、相对路径都只得到空投影", async () => {
  const plain = join(root, "plain");
  mkdirSync(plain);
  expect(await projector.project([])).toBeUndefined();
  expect(await projector.project([plain])).toBeUndefined();
  expect(await projector.project([join(root, "missing")])).toBeUndefined();
  expect(await projector.project(["relative/dir"])).toBeUndefined();
});

test("恶意仓库 config 不被执行：fsmonitor、hooks、外部 diff、textconv、网络与凭据", async () => {
  const sentinels = join(root, "sentinels");
  mkdirSync(sentinels);
  const trap = (name: string) => {
    const script = join(root, `${name}.sh`);
    writeFileSync(script, `#!/bin/sh\necho "$0 $*" > "${join(sentinels, name)}"\nexit 1\n`);
    chmodSync(script, 0o755);
    return script;
  };

  const { main } = cloneWithUpstream();
  writeFileSync(join(main, "file.txt"), "one\n");
  writeFileSync(join(main, ".gitattributes"), "*.txt diff=evil\n");
  git(main, "add", ".");
  git(main, "commit", "-q", "-m", "files");
  git(main, "push", "-q", "origin", "main");

  const hooks = join(root, "hooks");
  mkdirSync(hooks);
  const hook = trap("hook");
  for (const name of ["pre-commit", "post-checkout", "reference-transaction", "post-index-change"])
    writeFileSync(join(hooks, name), `#!/bin/sh\nexec "${hook}" "$@"\n`, { mode: 0o755 });

  // Repo-controlled config: each entry writes its own sentinel file if executed.
  const config: [string, string][] = [
    ["core.fsmonitor", trap("fsmonitor")],
    ["core.hooksPath", hooks],
    ["diff.external", trap("external-diff")],
    ["diff.evil.textconv", trap("textconv")],
    ["core.pager", trap("pager")],
    ["core.askPass", trap("askpass")],
    ["credential.helper", `!${trap("credential")}`],
    ["core.sshCommand", trap("ssh")],
    ["protocol.ext.allow", "always"],
    ["remote.origin.url", `ext::${trap("network")} %S`],
  ];
  for (const [key, value] of config) git(main, "config", key, value);
  writeFileSync(join(main, "file.txt"), "two\n");

  const projection = await projector.project([main]);
  expect(projection).toMatchObject({ branch: "main", behind: 0 });
  await new Promise((done) => setTimeout(done, 200));
  // Executing any of these would leave a sentinel file behind.
  expect(readdirSync(sentinels)).toEqual([]);

  // Counter-proof that traps work: unhardened plain git commands trigger these sentinels.
  const run = (...args: string[]) => {
    try {
      git(main, ...args);
    } catch {
      // Trap script exits with 1 so git failure is expected; only sentinel files matter.
    }
  };
  run("status");
  run("diff", "--ext-diff");
  run("diff", "--no-ext-diff", "--textconv");
  run("commit", "-q", "-am", "trigger hooks");
  run("fetch", "origin");
  expect(readdirSync(sentinels)).toEqual(
    expect.arrayContaining(["fsmonitor", "hook", "external-diff", "textconv", "network"]),
  );
  // This test runs over a dozen real git commands sequentially and triggers trap scripts, exceeding the default 20s timeout under full-suite concurrency.
}, 60_000);

test("prunable 的检出（目录已删）从工作树列表里丢掉", () => {
  const output = [
    "worktree /r/sigo",
    "HEAD 1111111111111111111111111111111111111111",
    "branch refs/heads/main",
    "",
    "worktree /r/sigo-doomed",
    "HEAD 2222222222222222222222222222222222222222",
    "branch refs/heads/doomed",
    "prunable gitdir file points to non-existent location",
    "",
  ].join("\0");
  expect(parseWorktreeList(output).map(({ path }) => path)).toEqual(["/r/sigo"]);
});
