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
import { join } from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";

import { layoutRpc } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

// G5b (SIGO-113): "or New worktree" in the New terminal dialog. Expectations come from independent sources: the test creates a git repo,
// verifies directory, branch, and new terminal cwd via git and `hc get`, and places a post-checkout hook that writes a sentinel file if executed.
// Targets Local workbench (Local owner, ADR-0014); Desktop shares the Host daemon API and dialog component, while main-process interception of Cmd+T / Cmd+Enter
// is covered by desktop.spec. Uses an isolated real core (temp HOME/XDG, explicit socket) stopped at the end.

const hc = process.env.SIGO_TEST_HC;

test.setTimeout(150_000);

function isolatedCore(root: string) {
  mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
  const socket = join(root, "herdr-core", "default.sock");
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: root,
    XDG_RUNTIME_DIR: root,
    XDG_CONFIG_HOME: root,
    XDG_STATE_HOME: root,
    XDG_DATA_HOME: root,
    XDG_CACHE_HOME: root,
  };
  const core = (...args: string[]) =>
    execFileSync(hc!, args, {
      env: { ...env, HC_SOCKET: socket },
      cwd: root,
      encoding: "utf8",
      timeout: 15_000,
    });
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, {
      env: {
        ...env,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_AUTHOR_NAME: "t",
        GIT_AUTHOR_EMAIL: "t@example.com",
        GIT_COMMITTER_NAME: "t",
        GIT_COMMITTER_EMAIL: "t@example.com",
      },
      cwd,
      encoding: "utf8",
      stdio: "pipe",
    });
  return { socket, env, core, git };
}

/** Create repo `<root>/sigo` with one commit and a post-checkout hook writing a sentinel if invoked; return repo, sentinel, and HEAD. */
function repository(root: string, git: ReturnType<typeof isolatedCore>["git"]) {
  const repo = join(root, "sigo");
  git(root, "init", "-q", "-b", "main", repo);
  writeFileSync(join(repo, "README.md"), "sigo\n");
  git(repo, "add", "README.md");
  git(repo, "commit", "-q", "-m", "first");
  const sentinel = join(root, "hook-ran");
  const hook = join(repo, ".git", "hooks", "post-checkout");
  writeFileSync(hook, `#!/bin/sh\ntouch ${sentinel}\n`);
  chmodSync(hook, 0o755);
  return { repo, sentinel, head: git(repo, "rev-parse", "HEAD").trim() };
}

/** One Space, one Tab, containing a login shell opened inside the repo. */
async function seedSpace(socket: string, terminal: string) {
  const reply = await layoutRpc(socket, "doc.set", {
    version: 0,
    value: {
      spaces: [
        {
          id: "sp-sigo",
          name: "sigo",
          folder: "",
          tabs: [
            {
              id: "tb-main",
              name: "Main",
              root: {
                type: "row",
                id: "tb-main",
                children: [{ id: "p-main", type: "block", content: { terminal } }],
              },
            },
          ],
        },
      ],
    },
  });
  expect(reply.result).toEqual({ version: 1 });
}

/** Terminal address placed in the new tab named `name` in the layout. */
async function terminalOfTab(socket: string, name: string) {
  const { value } = (await layoutRpc(socket, "doc.get")).result;
  const tab = value.spaces[0].tabs.find((item: { name?: string }) => item.name === name);
  return tab?.root.children[0].content.terminal as string | undefined;
}

/** Fill "New worktree" in the dialog: verify board copy on the link first, then fill name and branch. */
async function fillNewWorktree(
  dialog: Locator,
  name: string,
  branch: string,
  from = "sigo (main)",
) {
  await expect(dialog).toContainText("or New worktree, giving this task its own branch");
  await dialog.getByRole("button", { name: "New worktree" }).click();
  const group = dialog.getByRole("group", { name: "New worktree" });
  await expect(group).toContainText(`Creates from HEAD of ${from}`);
  await group.getByLabel("Worktree name").fill(name);
  await group.getByLabel("Branch").fill(branch);
  await dialog.getByRole("radio", { name: /shell/ }).click();
}

/** Post-creation checks: directory, branch, HEAD, new terminal cwd, and hook did not run. */
async function verifyCreated(
  setup: ReturnType<typeof isolatedCore>,
  repo: ReturnType<typeof repository>,
  root: string,
  terminal: string,
  branch: string,
) {
  const target = join(root, "sigo.worktrees", "sigo-23");
  expect(existsSync(join(target, "README.md"))).toBe(true);
  expect(setup.git(target, "symbolic-ref", "--short", "HEAD").trim()).toBe(branch);
  expect(setup.git(target, "rev-parse", "HEAD").trim()).toBe(repo.head);
  const facts = JSON.parse(setup.core("get", terminal, "--json"));
  expect(facts).toMatchObject({ state: "live", cwd: target });
  expect(existsSync(repo.sentinel)).toBe(false);
  return { target, cwd: facts.cwd as string };
}

const worktreeRows = (scope: Page | Locator) => scope.locator('[data-slot="worktree-row"]');

test("local workbench: creates worktree when opening terminal without adding disk worktree sidebar rows or running hooks, and rejects duplicate branch", async ({
  page,
}) => {
  test.skip(!hc, "需要隔离测试用的 hc（SIGO_TEST_HC）。");
  const root = realpathSync(mkdtempSync("/tmp/sigo-new-wt-web-"));
  const setup = isolatedCore(root);
  const repo = repository(root, setup.git);
  let started = false;
  let local: LocalEnvironment | undefined;
  try {
    setup.core("server", "start");
    started = true;
    const shell = JSON.parse(
      setup.core("run", "--bg", "--no-parent", "--no-notify", "--json", "--cwd", repo.repo, "sh"),
    ).address as string;
    await seedSpace(setup.socket, shell);
    local = await startLocalEnvironment({ root, coreSocket: setup.socket, env: setup.env });
    await local.signIn(page);
    await page.goto(local.href);
    const sidebar = page.getByRole("complementary", { name: "Sidebar" });
    const evidence = process.env.SIGO_EVIDENCE_DIR ?? root;
    await expect(page.getByRole("region", { name: "Terminal screen" })).toHaveCount(1, {
      timeout: 20_000,
    });
    // Space row shows repo branch; disk worktrees without a Space have no sidebar row (SIGO-198).
    await expect(
      sidebar
        .locator('[data-slot="space-row"]')
        .filter({ hasText: "sigo" })
        .locator('[data-slot="space-branch"]'),
    ).toHaveText("main", { timeout: 20_000 });
    await expect(worktreeRows(sidebar)).toHaveCount(0);

    await page.getByRole("button", { name: "New terminal" }).click();
    const dialog = page.getByRole("dialog", { name: "New terminal" });
    await fillNewWorktree(dialog, "sigo-23", "web/sigo-23");
    await page.screenshot({ path: join(evidence, "local-new-worktree-dialog.png") });
    await dialog.getByLabel("Task name").fill("Web worktree 任务");
    await dialog.getByRole("button", { name: /Create/ }).click();
    await expect(dialog).toHaveCount(0, { timeout: 30_000 });

    const terminal = await terminalOfTab(setup.socket, "Web worktree 任务");
    if (!terminal) throw new Error("布局里没有新标签。");
    const { target } = await verifyCreated(setup, repo, root, terminal, "web/sigo-23");
    // New terminal is placed in a new tab of the existing Space: sidebar keeps one real Space and adds no disk worktree row.
    await expect(sidebar.locator('[data-slot="space-row"]')).toHaveCount(1);
    await expect(worktreeRows(sidebar)).toHaveCount(0);
    await page.screenshot({ path: join(evidence, "local-new-worktree-created.png") });

    // Open again with an existing branch name: environment rejects it, dialog shows an alert, and no directory is created.
    await page.getByRole("button", { name: "New terminal" }).click();
    await expect(dialog).toBeVisible();
    // Default target follows the focused pane, which is already the new worktree: branch creates from its HEAD.
    await fillNewWorktree(dialog, "dup", "web/sigo-23", "sigo-23 (web/sigo-23)");
    await dialog.getByRole("button", { name: /Create/ }).click();
    await expect(dialog.getByRole("alert")).toContainText(
      "A worktree directory or branch with that name already exists",
    );
    expect(existsSync(join(root, "sigo.worktrees", "dup"))).toBe(false);
    console.log("本机页面新建 worktree", { terminal, target });
  } finally {
    try {
      await local?.dispose();
    } finally {
      try {
        if (started) setup.core("server", "stop");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});
