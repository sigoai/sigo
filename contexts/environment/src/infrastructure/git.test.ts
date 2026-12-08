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

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  buildHardenedReadOnlyGitArgs,
  createReadOnlyGitRunner,
  GIT_HARDENING,
  GIT_HARDENING_ENV,
  gitEnvironment,
  READ_ONLY_GIT_SUBCOMMANDS,
} from "./git.ts";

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

function initRepo(dir: string): void {
  execFileSync("git", ["init", "-q", "-b", "main", dir], { env: gitEnv, stdio: "pipe" });
  writeFileSync(join(dir, "README.md"), "hello\n");
  execFileSync("git", ["add", "."], { cwd: dir, env: gitEnv, stdio: "pipe" });
  execFileSync("git", ["commit", "-q", "-m", "initial"], { cwd: dir, env: gitEnv, stdio: "pipe" });
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "sigo-git-runner-")));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("buildHardenedReadOnlyGitArgs", () => {
  test("prefixes ADR-0009 hardening flags for allowlisted read-only subcommands", () => {
    expect(READ_ONLY_GIT_SUBCOMMANDS).toEqual(
      expect.arrayContaining([
        "rev-parse",
        "rev-list",
        "status",
        "diff",
        "ls-files",
        "check-ignore",
        "check-ref-format",
        "symbolic-ref",
        "worktree",
      ]),
    );
    expect(GIT_HARDENING_ENV).toEqual({
      GIT_OPTIONAL_LOCKS: "0",
      GIT_TERMINAL_PROMPT: "0",
      GIT_PAGER: "cat",
    });

    const revParse = buildHardenedReadOnlyGitArgs(["rev-parse", "--show-toplevel"]);
    expect(revParse).toEqual({
      ok: true,
      args: [...GIT_HARDENING, "rev-parse", "--show-toplevel"],
    });

    const statusWithLockFlag = buildHardenedReadOnlyGitArgs([
      "--no-optional-locks",
      "status",
      "--porcelain=v2",
      "-z",
    ]);
    expect(statusWithLockFlag).toEqual({
      ok: true,
      args: [...GIT_HARDENING, "--no-optional-locks", "status", "--porcelain=v2", "-z"],
    });

    const worktreeList = buildHardenedReadOnlyGitArgs(["worktree", "list", "--porcelain", "-z"]);
    expect(worktreeList).toEqual({
      ok: true,
      args: [...GIT_HARDENING, "worktree", "list", "--porcelain", "-z"],
    });

    const symbolicRead = buildHardenedReadOnlyGitArgs(["symbolic-ref", "-q", "--short", "HEAD"]);
    expect(symbolicRead).toEqual({
      ok: true,
      args: [...GIT_HARDENING, "symbolic-ref", "-q", "--short", "HEAD"],
    });
  });

  test("enforces --no-ext-diff and --no-textconv on diff commands and blocks write/external flags", () => {
    const plainDiff = buildHardenedReadOnlyGitArgs(["diff", "--numstat", "-z", "HEAD"]);
    expect(plainDiff).toEqual({
      ok: true,
      args: [...GIT_HARDENING, "diff", "--no-ext-diff", "--no-textconv", "--numstat", "-z", "HEAD"],
    });

    const alreadySafe = buildHardenedReadOnlyGitArgs([
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "HEAD",
      "--",
      "file.txt",
    ]);
    expect(alreadySafe).toEqual({
      ok: true,
      args: [...GIT_HARDENING, "diff", "--no-ext-diff", "--no-textconv", "HEAD", "--", "file.txt"],
    });

    // Pathspecs after `--` that look like flags are allowed because they are paths, not diff options.
    const pathspecNamedFlag = buildHardenedReadOnlyGitArgs(["diff", "HEAD", "--", "--ext-diff"]);
    expect(pathspecNamedFlag).toEqual({
      ok: true,
      args: [
        ...GIT_HARDENING,
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "HEAD",
        "--",
        "--ext-diff",
      ],
    });

    expect(buildHardenedReadOnlyGitArgs(["diff", "--ext-diff", "HEAD"])).toMatchObject({
      ok: false,
      subcommand: "diff",
    });
    expect(buildHardenedReadOnlyGitArgs(["diff", "--textconv", "HEAD"])).toMatchObject({
      ok: false,
      subcommand: "diff",
    });
    expect(buildHardenedReadOnlyGitArgs(["diff", "--output=/tmp/pwn", "HEAD"])).toMatchObject({
      ok: false,
      subcommand: "diff",
    });
    expect(buildHardenedReadOnlyGitArgs(["diff", "--output", "/tmp/pwn", "HEAD"])).toMatchObject({
      ok: false,
      subcommand: "diff",
    });
  });

  test("rejects non-allowlisted subcommands, write variants, and leading global overrides", () => {
    const disallowed: readonly (readonly string[])[] = [
      [],
      ["--no-optional-locks"],
      ["commit", "-m", "nope"],
      ["checkout", "main"],
      ["push", "origin", "main"],
      ["fetch", "origin"],
      ["reset", "--hard"],
      ["clean", "-fd"],
      ["config", "--list"],
      ["worktree"],
      ["worktree", "add", "/tmp/wt"],
      ["worktree", "remove", "/tmp/wt"],
      ["worktree", "prune"],
      ["symbolic-ref", "HEAD", "refs/heads/other"],
      ["symbolic-ref", "-d", "HEAD"],
      ["symbolic-ref", "--delete", "HEAD"],
      ["-c", "core.fsmonitor=/tmp/evil", "status"],
      ["-C", "/tmp", "status"],
      ["--git-dir=/tmp/.git", "status"],
    ];

    for (const args of disallowed) {
      expect(
        buildHardenedReadOnlyGitArgs(args),
        `expected reject for ${JSON.stringify(args)}`,
      ).toMatchObject({
        ok: false,
      });
    }
  });
});

describe("createReadOnlyGitRunner", () => {
  test("rejects disallowed subcommands without spawning the git executable", async () => {
    const marker = join(root, "spawned");
    const fakeGit = join(root, "fake-git.sh");
    writeFileSync(fakeGit, `#!/bin/sh\ntouch "${marker}"\n`);
    chmodSync(fakeGit, 0o755);

    const runner = createReadOnlyGitRunner({ git: fakeGit });
    const result = await runner.run(["commit", "-m", "evil"], root);
    expect(result).toEqual({
      ok: false,
      reason: "disallowed",
      subcommand: "commit",
    });
    expect(existsSync(marker)).toBe(false);
  });

  test("supports stdin piping for check-ignore and distinguishes exitCode on failure", async () => {
    const repo = join(root, "repo");
    initRepo(repo);
    writeFileSync(join(repo, ".gitignore"), "ignored.log\n");

    const runner = createReadOnlyGitRunner();
    const ignored = await runner.run(["check-ignore", "-z", "--stdin"], repo, {
      stdin: "ignored.log\0README.md\0",
    });
    expect(ignored).toEqual({
      ok: true,
      stdout: "ignored.log\0",
    });

    // git check-ignore exits with code 1 when no input paths are ignored.
    const notIgnored = await runner.run(["check-ignore", "-z", "--stdin"], repo, {
      stdin: "README.md\0",
    });
    expect(notIgnored).toMatchObject({
      ok: false,
      reason: "failed",
      exitCode: 1,
    });
  });

  test("distinguishes timeout, abort, and command failure without throwing", async () => {
    const slowGit = join(root, "slow-git.sh");
    writeFileSync(slowGit, "#!/bin/sh\nexec sleep 5\n");
    chmodSync(slowGit, 0o755);

    const slowRunner = createReadOnlyGitRunner({ git: slowGit, timeoutMs: 80 });
    const timedOut = await slowRunner.run(["status", "--porcelain"], root);
    expect(timedOut).toEqual({ ok: false, reason: "timeout" });

    // Pre-aborted signal returns aborted immediately without waiting.
    const preAborted = new AbortController();
    preAborted.abort();
    const abortedEarly = await slowRunner.run(["status", "--porcelain"], root, {
      timeoutMs: 5_000,
      signal: preAborted.signal,
    });
    expect(abortedEarly).toEqual({ ok: false, reason: "aborted" });

    // Mid-flight abort kills child and returns aborted.
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 50);
    const abortedMidFlight = await slowRunner.run(["status", "--porcelain"], root, {
      timeoutMs: 5_000,
      signal: controller.signal,
    });
    expect(abortedMidFlight).toEqual({ ok: false, reason: "aborted" });

    // Regular failure returns exitCode and stderr.
    const plain = join(root, "plain");
    mkdirSync(plain);
    const realRunner = createReadOnlyGitRunner();
    const failed = await realRunner.run(["rev-parse", "--show-toplevel"], plain);
    expect(failed.ok).toBe(false);
    if (failed.ok) throw new Error("Expected failure");
    expect(failed.reason).toBe("failed");
    if (failed.reason !== "failed") throw new Error("Expected failed reason");
    expect(failed.exitCode).toBe(128);
    expect(failed.stderr.toLowerCase()).toContain("not a git repository");
  });

  test("respects configurable maxBuffer and strips inherited GIT_* env vars", async () => {
    const bigGit = join(root, "big-git.sh");
    writeFileSync(bigGit, "#!/bin/sh\nhead -c 4096 /dev/zero | tr '\\0' 'a'\n");
    chmodSync(bigGit, 0o755);

    const smallRunner = createReadOnlyGitRunner({ git: bigGit, maxBuffer: 1024 });
    const overflow = await smallRunner.run(["status"], root);
    expect(overflow).toMatchObject({ ok: false, reason: "failed" });

    const okWithOverride = await smallRunner.run(["status"], root, { maxBuffer: 16 * 1024 });
    expect(okWithOverride.ok).toBe(true);
    if (!okWithOverride.ok) throw new Error("Expected maxBuffer override to succeed");
    expect(okWithOverride.stdout.length).toBe(4096);

    const previousGitDir = process.env.GIT_DIR;
    process.env.GIT_DIR = "/tmp/malicious-git-dir";
    try {
      const env = gitEnvironment();
      expect(env.GIT_DIR).toBeUndefined();
      expect(env.GIT_OPTIONAL_LOCKS).toBe("0");
      expect(env.GIT_TERMINAL_PROMPT).toBe("0");
    } finally {
      if (previousGitDir === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = previousGitDir;
    }
  });
});
