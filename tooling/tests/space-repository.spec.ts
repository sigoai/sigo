import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Locator } from "@playwright/test";

import { evidenceDir, layoutRpc } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

// F5a (SIGO-107): Host daemon derives the repository and checkout from the Space's first terminal cwd, and the Local workbench Space row displays
// that checkout's branch and ↓N (SIGO-198: no longer displays worktree count, and worktrees on disk without a Space render no sub-rows). Desktop and local browser share the same
// Host daemon API (ADR-0014); this tests the Local workbench.
// Expected values come from an independent source: the test creates git repos, worktrees, and upstream commits directly and writes core's layout document without going through UI.
// Uses an isolated real core (temp HOME/XDG, explicit socket) and stops it on cleanup.

const hc = process.env.SIGO_TEST_HC;

function shell(root: string) {
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: root,
    XDG_RUNTIME_DIR: root,
    XDG_CONFIG_HOME: root,
    XDG_STATE_HOME: root,
    XDG_DATA_HOME: root,
    XDG_CACHE_HOME: root,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.com",
  };
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { env, cwd, encoding: "utf8", stdio: "pipe" });
  return { env, git };
}

function space(id: string, name: string, terminal: string) {
  return {
    id,
    name,
    folder: "",
    tabs: [
      {
        id: `tb-${id}`,
        name: "Main",
        root: {
          type: "row",
          id: `tb-${id}`,
          children: [{ id: `p-${id}`, type: "block", content: { terminal } }],
        },
      },
    ],
  };
}

async function writeSpaces(socketPath: string, spaces: object[]) {
  const current = await layoutRpc(socketPath, "doc.get");
  const { version } = current.result as { version: number };
  const reply = await layoutRpc(socketPath, "doc.set", { version, value: { spaces } });
  expect(reply.result).toEqual({ version: version + 1 });
}

const row = (sidebar: Locator, name: string) =>
  sidebar.locator('[data-slot="space-row"]').filter({ hasText: name });

test("Space 行显示所在检出的分支和 ↓N，切分支、cwd 变化后更新，非 git 目录只显示名字", async ({
  page,
}) => {
  test.skip(!hc, "需要隔离测试用的 hc（SIGO_TEST_HC）。");
  test.setTimeout(120_000);
  const root = realpathSync(mkdtempSync("/tmp/sigo-space-repo-"));
  const socket = join(root, "hc.sock");
  const { env, git } = shell(root);
  const core = (...args: string[]) =>
    execFileSync(hc!, args, {
      env: { ...env, HC_SOCKET: socket },
      cwd: root,
      encoding: "utf8",
      timeout: 15_000,
    });

  // Repository sigo: tracks origin/main with another worktree; upstream has 2 new fetched commits.
  const origin = join(root, "origin.git");
  const repo = join(root, "sigo");
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  git(root, "clone", "-q", origin, repo);
  git(repo, "commit", "-q", "--allow-empty", "-m", "first");
  git(repo, "push", "-q", "-u", "origin", "main");
  git(repo, "worktree", "add", "-q", "-b", "feat/x", join(root, "sigo-feat"));
  const other = join(root, "other");
  git(root, "clone", "-q", origin, other);
  git(other, "commit", "-q", "--allow-empty", "-m", "second");
  git(other, "commit", "-q", "--allow-empty", "-m", "third");
  git(other, "push", "-q", "origin", "main");
  git(repo, "fetch", "-q", "origin");
  // Second repository berth: single worktree, no upstream.
  const berth = join(root, "berth");
  git(root, "init", "-q", "-b", "develop", berth);
  git(berth, "commit", "-q", "--allow-empty", "-m", "only");
  const plain = join(root, "plain");
  mkdirSync(plain);

  let started = false;
  let local: LocalEnvironment | undefined;
  try {
    core("server", "start");
    started = true;
    const run = (name: string, cwd: string) =>
      (
        JSON.parse(
          core(
            "run",
            "--bg",
            "--no-parent",
            "--no-notify",
            "--json",
            "--name",
            name,
            "--cwd",
            cwd,
            "/bin/sh",
          ),
        ) as { address: string }
      ).address;
    const inRepo = run("in-repo", repo);
    const inPlain = run("in-plain", plain);
    const autoShell = run("auto-name", plain);
    await writeSpaces(socket, [
      space("sp-sigo", "sigo", inRepo),
      space("sp-misc", "misc", inPlain),
      // Unnamed Space: display name follows the first terminal's actual cwd rather than staying fixed to creation cwd.
      space("sp-auto", "", autoShell),
    ]);

    local = await startLocalEnvironment({ root, coreSocket: socket, env });
    await local.signIn(page);
    await page.goto(local.href);
    const sidebar = page.getByRole("complementary", { name: "Sidebar" });
    // The local unit is called a Space in the sidebar (ADR-0056).
    await expect(sidebar.getByRole("button", { name: "Spaces", exact: true })).toBeVisible();
    await expect(sidebar.getByText(/\bProjects\b/)).toHaveCount(0);
    const evidence = evidenceDir("SIGO-107");

    // Repository Space: checkout branch and behind 2; on-disk worktree has no Space, so sidebar shows only these Spaces.
    const sigo = row(sidebar, "sigo");
    await expect(sigo).toHaveAttribute("data-branch", "main", {
      timeout: 20_000,
    });
    // The default branch is left out of the row (decision 0149); other branches show.
    await expect(sigo.locator('[data-slot="space-branch"]')).toHaveCount(0);
    await expect(sigo.locator('[data-slot="space-behind"]')).toHaveText("↓2");
    await expect(sigo.locator('[data-slot="space-behind"]')).toHaveAttribute(
      "title",
      "Behind remote",
    );
    await expect(sidebar.locator('[data-slot="space-row"]')).toHaveCount(3);
    await expect(sidebar.locator('[data-slot="worktree-row"]')).toHaveCount(0);
    // Unnamed Space initially uses the first terminal's directory name.
    const auto = sidebar.locator('[data-slot="space-row"][data-space-id="sp-auto"]');
    await expect(auto).toContainText("plain");
    // Non-git directory Space: name only, no error.
    const misc = row(sidebar, "misc");
    await expect(misc).toBeVisible();
    await expect(misc.locator('[data-slot="space-branch"]')).toHaveCount(0);
    await expect(misc.locator('[data-slot="space-behind"]')).toHaveCount(0);
    await expect(page.getByRole("alert")).toHaveCount(0);
    await page.screenshot({ path: join(evidence, "local-space-repository.png") });

    // Switch main worktree to a branch without upstream: branch updates and ↓N disappears.
    git(repo, "switch", "-q", "-c", "topic");
    await expect(sigo.locator('[data-slot="space-branch"]')).toHaveText("topic", {
      timeout: 15_000,
    });
    await expect(sigo.locator('[data-slot="space-behind"]')).toHaveCount(0);

    // Change terminal directory to berth: misc row shows berth's branch, omitting count with a single worktree.
    core("send", inPlain, `cd ${berth}`);
    await expect(misc.locator('[data-slot="space-branch"]')).toHaveText("develop", {
      timeout: 15_000,
    });
    // Unnamed Space follows the first terminal: moving from plain to a Git checkout renames it from plain to berth.
    core("send", autoShell, `cd ${berth}`);
    await expect(auto).toContainText("berth", { timeout: 15_000 });
    await expect(auto.locator('[data-slot="space-branch"]')).toHaveText("develop", {
      timeout: 15_000,
    });

    // berth gets a new commit, adds an upstream, and falls behind by 1: misc row shows ↓1.
    const berthOrigin = join(root, "berth.git");
    git(root, "clone", "-q", "--bare", berth, berthOrigin);
    git(berth, "remote", "add", "origin", berthOrigin);
    git(berth, "fetch", "-q", "origin");
    git(berth, "branch", "-q", "-u", "origin/develop");
    const berthOther = join(root, "berth-other");
    git(root, "clone", "-q", berthOrigin, berthOther);
    git(berthOther, "commit", "-q", "--allow-empty", "-m", "upstream");
    git(berthOther, "push", "-q", "origin", "develop");
    git(berth, "fetch", "-q", "origin");
    await expect(misc.locator('[data-slot="space-behind"]')).toHaveText("↓1", {
      timeout: 15_000,
    });
    await page.screenshot({ path: join(evidence, "local-space-repository-updated.png") });
    console.log("本机工作台 Space 仓库投影", { repo, berth, plain });
  } finally {
    try {
      await local?.dispose();
    } finally {
      try {
        if (started) core("server", "stop");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});
