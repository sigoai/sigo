import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { CoreMachineTarget } from "@sigo/environment/server";
import { RemoteRepositoryProjector } from "@sigo/environment/server";
import { expect, test } from "vitest";

// SIGO-200: Repository projection for `hc machine` targets runs entirely via the target's `machine.exec`.
// Local git simulates the target machine here, failing `worktree list -z` to cover the fallback for Ubuntu 22.04 (git 2.34) which lacks `-z`.

const gitEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com",
};

function remoteMachine({
  legacyGit = true,
  truncated = false,
  timedOut = false,
  holdFirst = false,
}: {
  legacyGit?: boolean;
  truncated?: boolean;
  timedOut?: boolean;
  holdFirst?: boolean;
} = {}): CoreMachineTarget & {
  requests: { argv: readonly string[]; env?: Readonly<Record<string, string>> }[];
} {
  const requests: { argv: readonly string[]; env?: Readonly<Record<string, string>> }[] = [];
  let held = false;
  const machine: CoreMachineTarget & { requests: typeof requests } = {
    id: "machine-tx",
    name: "tx",
    state: "connected",
    sourceCoreId: "local-core",
    since_ms: null,
    why: null,
    host: "tx",
    version: "0.1.16",
    requests,
    async exec({ argv, cwd, env }, signal) {
      requests.push({ argv, ...(env && { env }) });
      if (holdFirst && !held) {
        held = true;
        return new Promise((resolve) => {
          const done = () =>
            resolve({
              code: 1,
              timedOut: true,
              truncated: false,
              stdout: Buffer.alloc(0),
              stderr: Buffer.from("aborted"),
            });
          if (signal.aborted) done();
          else signal.addEventListener("abort", done, { once: true });
        });
      }
      // git 2.34 `worktree list` does not support `-z`: fail this command so projection falls back to line-based parsing.
      if (legacyGit && argv.includes("worktree") && argv.includes("-z")) {
        return {
          code: 129,
          timedOut: false,
          truncated: false,
          stdout: Buffer.alloc(0),
          stderr: Buffer.from("unknown switch `z'"),
        };
      }
      try {
        const stdout = execFileSync(argv[0]!, argv.slice(1), {
          cwd: cwd ?? undefined,
          env: gitEnv,
          stdio: ["ignore", "pipe", "pipe"],
        });
        return {
          code: 0,
          timedOut,
          truncated,
          stdout,
          stderr: Buffer.alloc(0),
        };
      } catch (error) {
        const failure = error as { status?: number; stdout?: Buffer; stderr?: Buffer };
        return {
          code: failure.status ?? 1,
          timedOut,
          truncated,
          stdout: failure.stdout ?? Buffer.alloc(0),
          stderr: failure.stderr ?? Buffer.alloc(0),
        };
      }
    },
  };
  return machine;
}

test("远端仓库投影按目标机路径算检出，旧 git 不认 -z 时按行退回", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sigo-remote-repo-")));
  const repo = join(root, "sigo");
  const linked = join(root, "sigo.worktrees", "feat");
  mkdirSync(repo);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, env: gitEnv, stdio: "pipe" });
  try {
    git(root, "init", "-q", "-b", "main", repo);
    git(repo, "commit", "-q", "--allow-empty", "-m", "first");
    git(repo, "worktree", "add", "-q", "-b", "feat", linked);

    const machine = remoteMachine();
    const projector = new RemoteRepositoryProjector(machine);
    const projection = await projector.project([linked]);
    expect(projection?.commonDir).toBe(join(repo, ".git"));
    expect(projection?.checkout).toMatchObject({
      path: linked,
      branch: "feat",
      linked: true,
    });
    expect(projection?.worktrees.map(({ path }) => path)).toEqual([repo, linked]);

    // TTL spans the layout poll interval (SIGO-195 review C7): repeated reads of the same checkout within 10s skip ssh, with identical branch/behind counts.
    const requests = machine.requests.length;
    const again = await projector.project([linked]);
    expect(again).toEqual(projection);
    expect(machine.requests).toHaveLength(requests);

    const added = await projector.addWorktree(repo, { name: "task", branch: "task" });
    expect(added.kind).toBe("added");
    if (added.kind !== "added") return;
    expect(added.path).toBe(join(root, "sigo.worktrees", "task"));
    expect(existsSync(added.path)).toBe(true);
    expect(git(repo, "worktree", "list", "--porcelain").toString()).toContain(added.path);
    // Remote git also disables optional locks and credential prompts (review L8).
    expect(
      machine.requests.some(
        ({ argv, env }) =>
          argv[0] === "git" && env?.GIT_TERMINAL_PROMPT === "0" && env.GIT_OPTIONAL_LOCKS === "0",
      ),
    ).toBe(true);

    // Canceling A's session only drops that read's result; the next read recomputes without reusing an aborted cache entry (review M3).
    const aborting = new RemoteRepositoryProjector(remoteMachine({ holdFirst: true }));
    const controller = new AbortController();
    const first = aborting.project([repo], controller.signal);
    controller.abort();
    await expect(first).resolves.toBeUndefined();
    await expect(aborting.project([repo])).resolves.toMatchObject({
      commonDir: join(repo, ".git"),
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("截断或超时的输出不当作完整投影；调用方取消时中止", async () => {
  expect(
    await new RemoteRepositoryProjector(remoteMachine({ truncated: true })).project(["/repo"]),
  ).toBeUndefined();
  expect(
    await new RemoteRepositoryProjector(remoteMachine({ timedOut: true })).project(["/repo"]),
  ).toBeUndefined();
  await expect(
    new RemoteRepositoryProjector(remoteMachine()).project(["/repo"], AbortSignal.abort()),
  ).resolves.toBeUndefined();
});

test("worktree entry validates branch and path on the machine target", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sigo-remote-entry-")));
  const repo = join(root, "sigo");
  const linked = join(root, "linked");
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, env: gitEnv, stdio: "pipe", encoding: "utf8" });
  try {
    git(root, "init", "-q", "-b", "main", repo);
    git(repo, "commit", "-q", "--allow-empty", "-m", "first");
    git(repo, "worktree", "add", "-q", "-b", "linked", linked);
    git(linked, "commit", "-q", "--allow-empty", "-m", "linked-head");
    const machine = remoteMachine();
    const target = new RemoteRepositoryProjector(machine).worktreeTarget();
    const source = await target.location(linked);
    expect(source).toEqual({ checkout: linked, commonDir: join(repo, ".git") });
    expect(await target.location(root)).toBeUndefined();
    const catalog = await target.catalog(source!);
    const path = join(root, "sigo.worktrees", "feature+remote");
    const plan = { kind: "new-branch", path } as const;
    expect(await target.branchIntent(catalog, "feature/remote")).toEqual(plan);
    let canWrite = true;
    const exec = machine.exec.bind(machine);
    machine.exec = async (request, signal) => {
      const result = await exec(request, signal);
      if (request.argv.includes("--show-scope")) canWrite = false;
      return result;
    };
    await expect(
      target.forBranch(catalog, "feature/remote", plan, () => {
        if (!canWrite) throw new Error("Worktree write denied");
      }),
    ).rejects.toThrow("Worktree write denied");
    expect(existsSync(path)).toBe(false);
    expect(await target.forBranch(catalog, "feature/remote", plan)).toEqual({ path });
    expect(git(path, "rev-parse", "HEAD")).toBe(git(linked, "rev-parse", "HEAD"));
    expect(
      machine.requests.some(({ argv }) => argv.includes("worktree") && argv.includes("-z")),
    ).toBe(true);
    expect(machine.requests.some(({ argv }) => argv[0] === "test" && argv[1] === "-L")).toBe(true);
    expect(await target.forBranch(await target.catalog(source!), "feature/remote", plan)).toEqual({
      path,
    });

    const unavailable = new RemoteRepositoryProjector(
      remoteMachine({ timedOut: true }),
    ).worktreeTarget();
    await expect(unavailable.location(linked)).rejects.toThrow("could not read");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
