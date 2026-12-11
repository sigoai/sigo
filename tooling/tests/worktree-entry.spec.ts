import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { evidenceDir, layoutRpc, startCore } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { waitForScene } from "./scene-fixture.ts";

// SIGO-199: Worktree entry. Sidebar Computer header lists checkouts in the current Space's real repository:
// checkouts that already have a Space enter the existing Space and terminal without opening a second shell; checkouts without a Space create one at that checkout directory;
// creating a new Worktree enters its Space directly, and failures can be retried while reusing the already-created Worktree.
// Expected values come from independent sources: the test creates git repos and Worktrees itself, layout comes from core's plan, and directory, branch, terminal cwd, and Space count are verified against git and the layout document.
// Defaults to protocol fixture (terminal.run can inject startup failures); real core cases require SIGO_TEST_HC.

const hc = process.env.SIGO_TEST_HC;

// Worktree dialog accessibility: run axe (WCAG 2.x A/AA) on the dialog and check violations only within this scope.
const axeSource = readFileSync(
  createRequire(import.meta.url).resolve("axe-core/axe.min.js"),
  "utf8",
);
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

type AxeViolation = { id: string; nodes: { target: unknown[] }[] };

async function dialogViolations(page: Page): Promise<AxeViolation[]> {
  // Workbench page has a CSP that blocks inline scripts; evaluate via runtime execution.
  await page.evaluate(axeSource);
  return page.evaluate(async (tags) => {
    const { axe } = window as unknown as {
      axe: {
        run: (context: string, options: unknown) => Promise<{ violations: AxeViolation[] }>;
      };
    };
    const result = await axe.run('[data-slot="dialog-content"]', {
      runOnly: { type: "tag", values: tags },
    });
    return result.violations;
  }, AXE_TAGS);
}

type Git = (cwd: string, ...args: string[]) => string;

function gitRunner(root: string): Git {
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: root,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.com",
  };
  return (cwd, ...args) => execFileSync("git", args, { env, cwd, encoding: "utf8", stdio: "pipe" });
}

/** Main checkout `<root>/sigo` with a linked Worktree `sigo-feat` (feat/x) and a `sigo-idle` without a Space. */
function repository(root: string, git: Git) {
  const repo = join(root, "sigo");
  git(root, "init", "-q", "-b", "main", repo);
  git(repo, "commit", "-q", "--allow-empty", "-m", "first");
  git(repo, "worktree", "add", "-q", "-b", "feat/x", join(root, "sigo-feat"));
  git(repo, "worktree", "add", "-q", "-b", "idle", join(root, "sigo-idle"));
  return {
    repo,
    feat: join(root, "sigo-feat"),
    idle: join(root, "sigo-idle"),
    target: (name: string) => join(root, "sigo.worktrees", name),
  };
}

/** One Space; when given multiple terminals, each gets one Tab with the first Tab named Main. */
function space(id: string, name: string, terminals: string | readonly string[], folder: string) {
  const list = typeof terminals === "string" ? [terminals] : terminals;
  return {
    id,
    name,
    folder,
    tabs: list.map((terminal, index) => ({
      id: `tb-${id}-${index}`,
      name: index === 0 ? "Main" : `Tab ${index + 1}`,
      root: {
        type: "row",
        id: `tb-${id}-${index}`,
        children: [{ id: `p-${id}-${index}`, type: "block", content: { terminal } }],
      },
    })),
  };
}

async function writeSpaces(socket: string, spaces: object[]) {
  const reply = await layoutRpc(socket, "doc.set", { version: 0, value: { spaces } });
  expect(reply.result).toEqual({ version: 1 });
}

async function readSpaces(socket: string) {
  return (
    (await layoutRpc(socket, "doc.get")).result as {
      value: {
        spaces: { id: string; folder?: string; tabs: { id: string; root: unknown }[] }[];
      };
    }
  ).value.spaces;
}

function coreCliEnv(root: string, socket: string) {
  return {
    PATH: process.env.PATH ?? "",
    HOME: root,
    HC_SOCKET: socket,
    XDG_RUNTIME_DIR: root,
    XDG_CONFIG_HOME: root,
    XDG_STATE_HOME: root,
    XDG_DATA_HOME: root,
    XDG_CACHE_HOME: root,
  };
}

/** Verify terminal count and cwd in real core mode; fixture mode uses `core.runs`. */
function terminalCount(root: string, socket: string): number {
  return (
    JSON.parse(
      execFileSync(hc!, ["ls", "--json"], {
        env: coreCliEnv(root, socket),
        cwd: root,
        encoding: "utf8",
      }),
    ) as { terminals: unknown[] }
  ).terminals.length;
}

function terminalFacts(root: string, socket: string, address: string) {
  return JSON.parse(
    execFileSync(hc!, ["get", address, "--json"], {
      env: coreCliEnv(root, socket),
      cwd: root,
      encoding: "utf8",
    }),
  ) as { state: string; cwd?: string; labels?: Record<string, string> };
}

const groupOf = (page: Page) => page.locator('[data-slot="computer-spaces"]');
const rows = (page: Page) => page.locator('[data-slot="space-row"]');
const row = (page: Page, id: string) =>
  page.locator(`[data-slot="space-row"][data-space-id="${id}"]`);

/** Open the Worktree entry from the group header. */
async function openWorktrees(page: Page) {
  await groupOf(page).getByRole("button", { name: "Open or create worktree" }).click();
  return page.getByRole("dialog", { name: "Worktrees" });
}

/** A checkout button in the dialog (by path). */
const choice = (dialog: ReturnType<Page["getByRole"]>, path: string) =>
  dialog.locator(`[data-slot="worktree-choice"][data-worktree-path="${path}"]`);

test("工作树入口：已有 Space 直接进入不开 shell，没有 Space 的检出以该目录新建并归组", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const root = realpathSync(mkdtempSync("/tmp/sigo-worktree-entry-"));
  const git = gitRunner(root);
  const repo = repository(root, git);
  const socket = join(root, "core", "core.sock");
  const core = await startCore(join(root, "core"), "worktree-entry", socket, {
    extraTerminals: [
      { name: "main-shell", cwd: repo.repo },
      { name: "feat-shell", cwd: repo.feat },
      { name: "second-shell", cwd: repo.repo },
    ],
  });
  const runs = core.runs ?? [];
  let local: LocalEnvironment | undefined;
  try {
    await writeSpaces(socket, [
      space("sp-main", "sigo", ["t8", "t10"], repo.repo),
      space("sp-feat", "工作树 A", "t9", repo.feat),
    ]);
    local = await startLocalEnvironment({ root, coreSocket: socket });
    await local.signIn(page);
    await page.goto(local.href);
    // Current Space is the first Space (main checkout); repo projection reads the main checkout and both linked Worktrees.
    await expect(row(page, "sp-main").locator('[data-slot="space-branch"]')).toHaveText("main", {
      timeout: 20_000,
    });
    await row(page, "sp-main").click();
    await expect(row(page, "sp-main")).toHaveAttribute("aria-pressed", "true");
    const terminalsBefore = hc ? terminalCount(root, socket) : 0;
    // Same Space is currently on the second Tab: entering it via Worktree entry must switch back to the first Tab first, otherwise the first Tab's Pane is unmounted and focus misses.
    const tabBar = page.getByRole("region", { name: "Tab bar" });
    const second = tabBar.getByRole("tab", { name: "Tab 2" });
    await second.click();
    await expect(second).toHaveAttribute("aria-selected", "true");
    await waitForScene(page, {
      until: "interactive",
      target: page.getByRole("region", { name: "second-shell terminal", exact: true }),
    });

    const dialog = await openWorktrees(page);
    // All three real checkouts are present; the two with Spaces are marked with their Spaces, while idle without a Space is unmarked.
    await expect(dialog.locator('[data-slot="worktree-choice"]')).toHaveCount(3);
    await expect(choice(dialog, repo.repo)).toContainText("Main checkout");
    await expect(choice(dialog, repo.repo).locator('[data-slot="worktree-opened"]')).toContainText(
      "Open",
    );
    await expect(choice(dialog, repo.feat)).toHaveAttribute("data-opened", "true");
    await expect(choice(dialog, repo.idle)).not.toHaveAttribute("data-opened", "true");
    await expect(dialog).toContainText(repo.idle);
    const evidence = evidenceDir("SIGO-199");
    await page.screenshot({ path: join(evidence, "worktree-entry-dialog.png") });

    // Enter an existing Space (currently on the second Tab): switches back to the first Tab, focuses the original terminal, and leaves no pending focus request.
    await choice(dialog, repo.repo).click();
    await expect(dialog).toHaveCount(0);
    await expect(tabBar.getByRole("tab", { name: "Main" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const mainPane = page.locator('[data-slot="pane-card"]').filter({ hasText: "main-shell" });
    // Terminal viewport receives focus; the focus request clears once fulfilled so later Tab switches will not steal focus again.
    await expect(mainPane.getByRole("textbox", { name: "Terminal input" })).toBeFocused({
      timeout: 20_000,
    });
    await expect(mainPane.locator('[data-focus-requested="true"]')).toHaveCount(0);
    await expect(row(page, "sp-main")).toHaveAttribute("aria-pressed", "true");
    if (hc) expect(terminalCount(root, socket)).toBe(terminalsBefore);
    else expect(runs).toHaveLength(0);

    // Pick another checkout that already has a Space: enters the original Space and terminal, and the fixture receives zero terminal.run calls.
    const featDialog = await openWorktrees(page);
    await choice(featDialog, repo.feat).click();
    await expect(featDialog).toHaveCount(0);
    await expect(row(page, "sp-feat")).toHaveAttribute("aria-pressed", "true");
    await expect(
      page.locator('[data-slot="pane-card"]').filter({ hasText: "feat-shell" }),
    ).toBeVisible({ timeout: 20_000 });
    if (hc) expect(terminalCount(root, socket)).toBe(terminalsBefore);
    else expect(runs).toHaveLength(0);

    // Checkout without a Space: creates a Space at its own directory, opens only one shell, and the first terminal's cwd is that checkout.
    const again = await openWorktrees(page);
    await expect(choice(again, repo.idle)).not.toHaveAttribute("data-opened", "true");
    // Narrow viewport and accessibility: checkout buttons remain native buttons so Enter creates after keyboard focus; dialog has zero WCAG A/AA violations.
    await page.setViewportSize({ width: 760, height: 620 });
    await expect(choice(again, repo.idle)).toBeInViewport();
    expect(await dialogViolations(page)).toEqual([]);
    await page.screenshot({ path: join(evidence, "worktree-entry-narrow.png") });
    await choice(again, repo.idle).focus();
    await expect(choice(again, repo.idle)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(again).toHaveCount(0, { timeout: 30_000 });
    await expect(rows(page)).toHaveCount(3);
    const created = (await readSpaces(socket)).find(({ folder }) => folder === repo.idle);
    expect(created).toBeDefined();
    expect(created?.tabs).toHaveLength(1);
    const createdTerminal = JSON.stringify(created!.tabs).match(/"terminal":"([^"]+)"/)?.[1];
    expect(createdTerminal).toBeTruthy();
    // First terminal launches in the target checkout with shared herdr.space / herdr.tab labels so Herdr App and rodeo mount from the same document.
    if (hc) {
      expect(terminalFacts(root, socket, createdTerminal!)).toMatchObject({
        state: "live",
        cwd: repo.idle,
        labels: { "herdr.space": created!.id, "herdr.tab": created!.tabs[0]!.id },
      });
    } else {
      expect(runs).toHaveLength(1);
      expect(runs[0]?.cwd).toBe(repo.idle);
      expect(runs[0]?.labels).toMatchObject({
        "herdr.space": created!.id,
        "herdr.tab": created!.tabs[0]!.id,
      });
    }
    await expect(row(page, created!.id)).toHaveAttribute("aria-pressed", "true");
    // Sidebar groups by the established rule: the new linked Worktree Space nests indented under the first main-checkout Space.
    await expect(row(page, created!.id)).toHaveAttribute("data-nested", "true", {
      timeout: 20_000,
    });
    await expect(row(page, created!.id)).toContainText("sigo-idle");
    await page.screenshot({ path: join(evidence, "worktree-entry-created.png") });
    console.log("工作树入口：已有与新建 Space", {
      idle: repo.idle,
      address: runs[0]?.address,
    });
  } finally {
    try {
      await local?.dispose();
    } finally {
      try {
        await core.stop();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});

test("工作树入口：非法名字和同名分支有提示；工作树已建但 shell 启动失败后重试复用，只留一个 Space", async ({
  page,
}) => {
  // Startup failure injection only works on the protocol fixture: real core's login shell comes from the system account and cannot safely fail just once;
  // real core existing/new Worktree, navigation, and cwd are covered by cases 1 and 3.
  test.skip(Boolean(hc), "启动失败注入只对协议夹具生效。");
  test.setTimeout(120_000);
  const root = realpathSync(mkdtempSync("/tmp/sigo-worktree-entry-fail-"));
  const git = gitRunner(root);
  const repo = repository(root, git);
  // Pre-existing Worktree directory with the same name: creating again with another branch name is rejected by git (worktree_exists).
  git(
    repo.repo,
    "worktree",
    "add",
    "-q",
    "-b",
    "taken-branch",
    join(root, "sigo.worktrees", "taken"),
  );
  const socket = join(root, "core", "core.sock");
  // First terminal.run fails: simulates a Worktree created successfully while the shell fails to start.
  const core = await startCore(join(root, "core"), "worktree-entry-fail", socket, {
    extraTerminals: [{ name: "main-shell", cwd: repo.repo }],
    failRuns: 1,
  });
  const runs = core.runs ?? [];
  let local: LocalEnvironment | undefined;
  try {
    await writeSpaces(socket, [space("sp-main", "sigo", "t8", repo.repo)]);
    local = await startLocalEnvironment({ root, coreSocket: socket });
    await local.signIn(page);
    await page.goto(local.href);
    await expect(row(page, "sp-main").locator('[data-slot="space-branch"]')).toHaveText("main", {
      timeout: 20_000,
    });
    const evidence = evidenceDir("SIGO-199");

    const dialog = await openWorktrees(page);
    await dialog.getByRole("button", { name: "New worktree" }).click();
    const fields = dialog.getByRole("group", { name: "New worktree" });
    await expect(fields).toContainText("Creates from HEAD of sigo (main)");
    const name = fields.getByLabel("Worktree name");
    const branch = fields.getByLabel("Branch");

    // Invalid name: blocked client-side before calling the Environment.
    await name.fill("Bad Name");
    await branch.fill("feat/sigo-3");
    await dialog.getByRole("button", { name: "Create and open" }).click();
    await expect(dialog.getByRole("alert")).toContainText("Worktree name must use");
    expect(runs).toHaveLength(0);

    // Git conflict: a Worktree with that name already exists; switching branch still fails and prompts to pick another name.
    await name.fill("taken");
    await branch.fill("another");
    await dialog.getByRole("button", { name: "Create and open" }).click();
    await expect(dialog.getByRole("alert")).toContainText(
      "A worktree directory or branch with that name already exists",
    );
    expect(runs).toHaveLength(0);
    await page.screenshot({ path: join(evidence, "worktree-entry-conflict.png") });

    // Worktree is created, but the first shell fails to start: dialog shows retry prompt and no new Space exists yet.
    await name.fill("sigo-3");
    await branch.fill("feat/sigo-3");
    await dialog.getByRole("button", { name: "Create and open" }).click();
    await expect(dialog.getByRole("alert")).toContainText(
      "Could not create worktree Space. Please try again.",
      {
        timeout: 30_000,
      },
    );
    expect(existsSync(repo.target("sigo-3"))).toBe(true);
    expect(git(repo.target("sigo-3"), "symbolic-ref", "--short", "HEAD").trim()).toBe(
      "feat/sigo-3",
    );
    expect(await readSpaces(socket)).toHaveLength(1);
    await page.screenshot({ path: join(evidence, "worktree-entry-start-failed.png") });

    // Retry the same gesture: reuses the already-created Worktree, opens only one shell, and leaves only one Space.
    await dialog.getByRole("button", { name: "Create and open" }).click();
    await expect(dialog).toHaveCount(0, { timeout: 30_000 });
    await expect(rows(page)).toHaveCount(2);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.cwd).toBe(repo.target("sigo-3"));
    const created = (await readSpaces(socket)).find(
      ({ folder }) => folder === repo.target("sigo-3"),
    );
    expect(created).toBeDefined();
    expect(created?.tabs).toHaveLength(1);
    await expect(row(page, created!.id)).toHaveAttribute("data-nested", "true", {
      timeout: 20_000,
    });
    await page.screenshot({ path: join(evidence, "worktree-entry-retried.png") });
    console.log("工作树入口：失败重试", {
      target: repo.target("sigo-3"),
      address: runs[0]?.address,
    });
  } finally {
    try {
      await local?.dispose();
    } finally {
      try {
        await core.stop();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});

test("工作树入口：已删目录的检出不回退到主目录，报错不新增 Space；prunable 检出从列表消失", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const root = realpathSync(mkdtempSync("/tmp/sigo-worktree-entry-gone-"));
  const git = gitRunner(root);
  const repo = repository(root, git);
  const doomed = join(root, "sigo-doomed");
  git(repo.repo, "worktree", "add", "-q", "-b", "doomed", doomed);
  const socket = join(root, "core", "core.sock");
  const core = await startCore(join(root, "core"), "worktree-entry-gone", socket, {
    extraTerminals: [{ name: "main-shell", cwd: repo.repo }],
  });
  const runs = core.runs ?? [];
  let local: LocalEnvironment | undefined;
  try {
    await writeSpaces(socket, [space("sp-main", "sigo", "t8", repo.repo)]);
    local = await startLocalEnvironment({ root, coreSocket: socket });
    await local.signIn(page);
    await page.goto(local.href);
    await expect(row(page, "sp-main").locator('[data-slot="space-branch"]')).toHaveText("main", {
      timeout: 20_000,
    });
    const dialog = await openWorktrees(page);
    await expect(dialog.locator('[data-slot="worktree-choice"]')).toHaveCount(4);
    // Directory disappears after the dialog opens: clicking this checkout without a folder fails Environment Worktree path validation and rejects instead of falling back to the main directory.
    rmSync(doomed, { recursive: true, force: true });
    await choice(dialog, doomed).click();
    await expect(dialog.getByRole("alert")).toContainText("This worktree no longer exists", {
      timeout: 30_000,
    });
    await expect(rows(page)).toHaveCount(1);
    expect(runs).toHaveLength(0);
    // Trigger repository recomputation: parseWorktreeList drops prunable entries so the deleted directory disappears from the dialog.
    git(repo.repo, "commit", "-q", "--allow-empty", "-m", "refresh projections");
    await expect(dialog.locator('[data-slot="worktree-choice"]')).toHaveCount(3, {
      timeout: 20_000,
    });
    await expect(dialog.locator(`[data-worktree-path="${doomed}"]`)).toHaveCount(0);
    const evidence = evidenceDir("SIGO-199");
    await page.screenshot({ path: join(evidence, "worktree-entry-gone.png") });
    console.log("工作树入口：已删检出被拒", { doomed });
  } finally {
    try {
      await local?.dispose();
    } finally {
      try {
        await core.stop();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});

test.describe("真实 core", () => {
  test.skip(!hc, "需要隔离测试用的 hc（SIGO_TEST_HC）。");
  test.setTimeout(180_000);

  test("工作树入口在真实 core 上打开已有检出、在空闲检出新建、并新建工作树后进入", async ({
    page,
  }) => {
    const root = realpathSync(mkdtempSync("/tmp/sigo-worktree-entry-hc-"));
    const git = gitRunner(root);
    const repo = repository(root, git);
    const socket = join(root, "hc.sock");
    const env = {
      PATH: process.env.PATH ?? "",
      HOME: root,
      HC_SOCKET: socket,
      XDG_RUNTIME_DIR: root,
      XDG_CONFIG_HOME: root,
      XDG_STATE_HOME: root,
      XDG_DATA_HOME: root,
      XDG_CACHE_HOME: root,
    };
    const core = (...args: string[]) =>
      execFileSync(hc!, args, { env, cwd: root, encoding: "utf8", timeout: 15_000 });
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
    let local: LocalEnvironment | undefined;
    let started = false;
    try {
      core("server", "start");
      started = true;
      const mainShell = run("main-shell", repo.repo);
      const featShell = run("feat-shell", repo.feat);
      await writeSpaces(socket, [
        space("sp-main", "sigo", mainShell, repo.repo),
        space("sp-feat", "工作树 A", featShell, repo.feat),
      ]);
      local = await startLocalEnvironment({ root, coreSocket: socket, env });
      await local.signIn(page);
      await page.goto(local.href);
      await expect(row(page, "sp-main").locator('[data-slot="space-branch"]')).toHaveText("main", {
        timeout: 30_000,
      });
      await row(page, "sp-main").click();
      const evidence = evidenceDir("SIGO-199");

      // Checkout with an existing Space: enters the original Tab and terminal while terminal count in core stays unchanged.
      const before = (JSON.parse(core("ls", "--json", "--all")) as { terminals: unknown[] })
        .terminals.length;
      const dialog = await openWorktrees(page);
      await choice(dialog, repo.feat).click();
      await expect(row(page, "sp-feat")).toHaveAttribute("aria-pressed", "true");
      await expect(
        page.locator('[data-slot="pane-card"]').filter({ hasText: "feat-shell" }),
      ).toBeVisible({ timeout: 30_000 });
      expect(
        (JSON.parse(core("ls", "--json", "--all")) as { terminals: unknown[] }).terminals.length,
      ).toBe(before);

      // Idle checkout: creates a Space at its own directory and the real terminal's cwd is that checkout.
      const again = await openWorktrees(page);
      await choice(again, repo.idle).click();
      await expect(again).toHaveCount(0, { timeout: 60_000 });
      await expect(rows(page)).toHaveCount(3);
      const idleSpace = (await readSpaces(socket)).find(({ folder }) => folder === repo.idle);
      expect(idleSpace).toBeDefined();
      const idleTerminal = JSON.stringify(idleSpace!.tabs).match(/"terminal":"([^"]+)"/)?.[1];
      expect(idleTerminal).toBeTruthy();
      expect(JSON.parse(core("get", idleTerminal!, "--json")) as object).toMatchObject({
        state: "live",
        cwd: repo.idle,
        labels: { "herdr.space": idleSpace!.id, "herdr.tab": idleSpace!.tabs[0]!.id },
      });
      await page.screenshot({ path: join(evidence, "worktree-entry-hc-idle.png") });

      // New Worktree: once created, enters the new Space directly and the first real terminal's cwd is the new Worktree.
      await row(page, idleSpace!.id).click();
      const third = await openWorktrees(page);
      await third.getByRole("button", { name: "New worktree" }).click();
      const fields = third.getByRole("group", { name: "New worktree" });
      await fields.getByLabel("Worktree name").fill("sigo-new");
      await fields.getByLabel("Branch").fill("feat/sigo-new");
      await third.getByRole("button", { name: "Create and open" }).click();
      await expect(third).toHaveCount(0, { timeout: 60_000 });
      const target = repo.target("sigo-new");
      expect(git(target, "symbolic-ref", "--short", "HEAD").trim()).toBe("feat/sigo-new");
      await expect(rows(page)).toHaveCount(4);
      const newSpace = (await readSpaces(socket)).find(({ folder }) => folder === target);
      expect(newSpace).toBeDefined();
      const newTerminal = JSON.stringify(newSpace!.tabs).match(/"terminal":"([^"]+)"/)?.[1];
      expect(newTerminal).toBeTruthy();
      expect(JSON.parse(core("get", newTerminal!, "--json")) as object).toMatchObject({
        state: "live",
        cwd: target,
        labels: { "herdr.space": newSpace!.id, "herdr.tab": newSpace!.tabs[0]!.id },
      });
      await expect(row(page, newSpace!.id)).toHaveAttribute("data-nested", "true", {
        timeout: 20_000,
      });
      await page.screenshot({ path: join(evidence, "worktree-entry-hc-new.png") });
      console.log("工作树入口（真实 core）", {
        mainShell,
        featShell,
        idleTerminal,
        newTerminal,
        target,
      });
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
});

const createMenuButton = (page: Page) => page.getByRole("button", { name: "Create", exact: true });

async function openHeaderWorktree(page: Page, action: "New worktree" | "Open worktree") {
  await createMenuButton(page).focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu");
  const item = menu.getByRole("menuitem", { name: action });
  await expect(item).not.toContainText("Checking Git");
  await expect(item).toBeEnabled();
  await page.keyboard.press("End");
  await expect(menu.getByRole("menuitem", { name: "Open worktree" })).toBeFocused();
  if (action === "New worktree") await page.keyboard.press("ArrowUp");
  await expect(item).toBeFocused();
  await page.keyboard.press("Enter");
  return page.getByRole("dialog", { name: action });
}

for (const lostReceipt of [false, true]) {
  const failure = lostReceipt ? "a lost shell receipt" : "a shell failure";
  test(`Header worktree creation reuses the checkout after ${failure}`, async ({ page }) => {
    test.skip(Boolean(hc), "Shell failure requires the protocol fixture.");
    const root = realpathSync(mkdtempSync("/tmp/sigo-compact-retry-"));
    const git = gitRunner(root);
    const repo = repository(root, git);
    const socket = join(root, "core", "core.sock");
    const core = await startCore(join(root, "core"), "compact-retry", socket, {
      extraTerminals: [{ name: "main-shell", cwd: repo.repo }],
      ...(lostReceipt ? { loseRunReceipts: 1 } : { failRuns: 1 }),
    });
    let local: LocalEnvironment | undefined;
    try {
      await writeSpaces(socket, [space("sp-main", "sigo", "t8", repo.repo)]);
      local = await startLocalEnvironment({ root, coreSocket: socket });
      await local.signIn(page);
      await page.goto(local.href);
      await row(page, "sp-main").click();
      const dialog = await openHeaderWorktree(page, "New worktree");
      const branch = dialog.getByRole("textbox", { name: "Branch name" });
      await expect(branch).toBeFocused();
      await branch.fill("feature/retry");
      await expect(dialog).toContainText(repo.target("feature+retry"));
      await expect(dialog.getByRole("button", { name: "Create worktree" })).toBeEnabled();
      await branch.press("Enter");
      await expect(dialog.getByRole("alert")).toContainText(
        lostReceipt
          ? "Could not confirm whether the checkout opened"
          : "Could not open the worktree",
      );
      expect(core.runs).toHaveLength(lostReceipt ? 1 : 0);
      expect(await readSpaces(socket)).toHaveLength(1);
      expect(git(repo.target("feature+retry"), "symbolic-ref", "--short", "HEAD").trim()).toBe(
        "feature/retry",
      );
      await expect(branch).toHaveValue("feature/retry");
      await expect(dialog.getByRole("button", { name: "Open worktree" })).toBeEnabled();
      await branch.press("Enter");
      await expect(dialog).toHaveCount(0);
      await expect(rows(page)).toHaveCount(2);
      expect(core.runs).toHaveLength(1);
      expect(core.runs?.[0]?.cwd).toBe(repo.target("feature+retry"));
      const spaces = (await readSpaces(socket)).filter(
        ({ folder }) => folder === repo.target("feature+retry"),
      );
      expect(spaces).toHaveLength(1);
      expect(JSON.stringify(spaces[0]?.tabs)).toContain(
        `"terminal":"${core.runs?.[0]?.address}"`,
      );
    } finally {
      try {
        await local?.dispose();
      } finally {
        try {
          await core.stop();
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      }
    }
  });
}

test("Header worktree keyboard flow preserves Git commits and returns to the remembered Tab", async ({
  page,
}) => {
  test.skip(!hc, "Requires an isolated real core.");
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const root = realpathSync(mkdtempSync("/tmp/scwt-"));
  const git = gitRunner(root);
  const repo = repository(root, git);
  git(repo.feat, "commit", "--allow-empty", "-m", "linked-base");
  git(repo.repo, "commit", "--allow-empty", "-m", "local-branch-base");
  git(repo.repo, "branch", "saved");
  git(repo.repo, "tag", "saved", "HEAD~1");
  git(repo.repo, "worktree", "add", "--detach", join(root, "detached"), "HEAD~1");
  mkdirSync(repo.target("taken"), { recursive: true });
  const linkedHead = git(repo.feat, "rev-parse", "HEAD").trim();
  const savedHead = git(repo.repo, "rev-parse", "refs/heads/saved").trim();
  const socket = join(root, "core", "core.sock");
  const core = await startCore(join(root, "core"), "compact-worktree", socket, {
    extraTerminals: [
      { name: "main-shell", cwd: repo.repo },
      { name: "feature-primary", cwd: repo.feat },
      { name: "feature-continued", cwd: repo.feat },
    ],
  });
  let local: LocalEnvironment | undefined;
  try {
    const [main, feature, continued] = core.extraAddresses;
    expect(main && feature && continued).toBeTruthy();
    await writeSpaces(socket, [
      space("sp-main", "sigo", main!, repo.repo),
      space("sp-feat", "Feature", [feature!, continued!], repo.feat),
    ]);
    local = await startLocalEnvironment({ root, coreSocket: socket });
    await local.signIn(page);
    await page.goto(local.href);
    await row(page, "sp-feat").click();
    await page.getByRole("tab", { name: "Tab 2" }).click();
    const before = terminalCount(root, socket);

    const cancelled = await openHeaderWorktree(page, "Open worktree");
    const filter = cancelled.getByRole("combobox", { name: "Filter worktrees" });
    await expect(filter).toBeFocused();
    const options = cancelled.getByRole("option");
    await expect(options).toHaveCount(4);
    await expect(options.first()).toContainText("Current");
    const detached = git(join(root, "detached"), "rev-parse", "--short=7", "HEAD").trim();
    await expect(options.filter({ hasText: detached })).toHaveCount(1);
    await expect(options.filter({ hasText: "Main checkout" })).toContainText("Space open");
    expect(await dialogViolations(page)).toEqual([]);
    await filter.press("Escape");
    await expect(createMenuButton(page)).toBeFocused();

    const create = await openHeaderWorktree(page, "New worktree");
    const branch = create.getByRole("textbox", { name: "Branch name" });
    await expect(branch).toBeFocused();
    await branch.fill("bad branch");
    await expect(create.getByRole("status")).toContainText("Enter a valid Git branch name");
    await branch.fill("taken");
    await expect(create.getByRole("status")).toContainText("The target directory already exists");
    await branch.fill("feature/from-linked");
    await expect(create.getByRole("status")).toContainText("HEAD (feat/x)");
    await expect(create.getByRole("status")).toContainText(repo.target("feature+from-linked"));
    expect(await dialogViolations(page)).toEqual([]);
    const evidence = evidenceDir("SIGO-443");
    await page.screenshot({ path: join(evidence, "compact-new.png") });
    await branch.press("Enter");
    await expect(create).toHaveCount(0);
    const linked = repo.target("feature+from-linked");
    expect(git(linked, "rev-parse", "HEAD").trim()).toBe(linkedHead);
    expect(git(linked, "symbolic-ref", "--short", "HEAD").trim()).toBe("feature/from-linked");

    const linkedSpace = (await readSpaces(socket)).find(({ folder }) => folder === linked);
    expect(linkedSpace?.id).toBeTruthy();
    await page.reload();
    await row(page, linkedSpace!.id).click();
    const restore = await openHeaderWorktree(page, "Open worktree");
    const restoreFilter = restore.getByRole("combobox");
    const restoreOptions = restore.getByRole("option");
    await expect(restoreOptions.nth(1)).toContainText("feat/x");
    await restoreFilter.dispatchEvent("keydown", { key: "ArrowDown", isComposing: true });
    await expect(restoreOptions.first()).toHaveAttribute("aria-selected", "true");
    expect(
      await restoreFilter.evaluate((input) =>
        input.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Enter",
            bubbles: true,
            cancelable: true,
            isComposing: true,
          }),
        ),
      ),
    ).toBe(false);
    await expect(restore).toBeVisible();
    expect(terminalCount(root, socket)).toBe(before + 1);
    await restoreFilter.press("ArrowDown");
    await expect(restoreFilter).toBeFocused();
    await expect(restore.getByRole("status")).toContainText("Enter opens Feature");
    await page.screenshot({ path: join(evidence, "compact-open.png") });
    await restoreFilter.press("Enter");
    await expect(restore).toHaveCount(0);
    await expect(row(page, "sp-feat")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("tab", { name: "Tab 2" })).toHaveAttribute("aria-selected", "true");
    await expect(
      page
        .getByRole("region", { name: "feature-continued", exact: true })
        .getByRole("region", { name: "Terminal screen" }),
    ).toBeFocused();
    expect(terminalCount(root, socket)).toBe(before + 1);

    const saved = await openHeaderWorktree(page, "New worktree");
    const existingBranch = saved.getByRole("textbox", { name: "Branch name" });
    await existingBranch.fill("saved");
    await expect(saved.getByRole("status")).toContainText("existing local branch");
    await existingBranch.press("Enter");
    await expect(saved).toHaveCount(0);
    const target = repo.target("saved");
    expect(git(target, "symbolic-ref", "HEAD").trim()).toBe("refs/heads/saved");
    expect(git(target, "rev-parse", "HEAD").trim()).toBe(savedHead);
    const targetSpace = (await readSpaces(socket)).find(({ folder }) => folder === target);
    const address = JSON.stringify(targetSpace?.tabs).match(/"terminal":"([^"]+)"/)?.[1];
    expect(address).toBeTruthy();
    expect(terminalFacts(root, socket, address!)).toMatchObject({ cwd: target, state: "live" });
    expect(terminalCount(root, socket)).toBe(before + 2);

    const read = await layoutRpc(socket, "doc.get");
    const { version, value } = z
      .object({
        version: z.number(),
        value: z.object({
          spaces: z.array(z.looseObject({ id: z.string(), tabs: z.array(z.unknown()) })),
        }),
      })
      .parse(read.result);
    const remaining = value.spaces;
    const endedTabSpace = remaining.find(({ id }) => id === "sp-feat");
    expect(endedTabSpace).toBeDefined();
    endedTabSpace!.tabs.splice(1);
    const updated = await layoutRpc(socket, "doc.set", { version, value: { spaces: remaining } });
    expect(updated.result).toEqual({ version: version + 1 });
    const existing = await openHeaderWorktree(page, "New worktree");
    const existingField = existing.getByRole("textbox", { name: "Branch name" });
    await existingField.fill("feat/x");
    await expect(existing.getByRole("button", { name: "Open worktree" })).toBeEnabled();
    await existingField.press("Enter");
    await expect(row(page, "sp-feat")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("tab", { name: "Main" })).toHaveAttribute("aria-selected", "true");
    expect(terminalCount(root, socket)).toBe(before + 2);
  } finally {
    try {
      await local?.dispose();
    } finally {
      try {
        await core.stop();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});

test("Header worktree entry rejects replaced checkouts and converges across clients", async ({
  page,
}) => {
  test.skip(Boolean(hc), "Controlled response timing requires the protocol fixture.");
  test.setTimeout(90_000);
  const root = realpathSync(mkdtempSync("/tmp/scwr-"));
  const git = gitRunner(root);
  const repo = repository(root, git);
  const socket = join(root, "core", "core.sock");
  const core = await startCore(join(root, "core"), "compact-worktree-race", socket, {
    extraTerminals: [
      { name: "main-shell", cwd: repo.repo },
      { name: "feature-shell", cwd: repo.feat },
      { name: "plain-shell", cwd: root },
    ],
  });
  let held = () => {};
  const replyHeld = new Promise<void>((resolve) => {
    held = resolve;
  });
  let release = () => {};
  const releaseReply = new Promise<void>((resolve) => {
    release = resolve;
  });
  let local: LocalEnvironment | undefined;
  try {
    await writeSpaces(socket, [
      space("sp-main", "sigo", "t8", repo.repo),
      space("sp-feat", "Feature", "t9", repo.feat),
      space("sp-plain", "Plain", "t10", root),
    ]);
    local = await startLocalEnvironment({ root, coreSocket: socket });
    await local.signIn(page);
    await page.goto(local.href);
    await row(page, "sp-plain").click();
    await expect(row(page, "sp-plain")).toHaveAttribute("aria-pressed", "true");
    await page.locator("[data-workbench-tab]").filter({ hasText: "Main" }).first().focus();
    await createMenuButton(page).focus();
    await expect(createMenuButton(page)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menuitem", { name: /Outside a Git repository/ })).toHaveCount(2);
    await expect(page.getByRole("menuitem", { name: /Open worktree/ })).toBeDisabled();
    await page.keyboard.press("Escape");
    await row(page, "sp-main").click();
    await expect(page.getByRole("tablist", { name: "sigo tabs" })).toBeVisible();
    const stale = await openHeaderWorktree(page, "Open worktree");
    const filter = stale.getByRole("combobox");
    await filter.fill("feat/x");
    await expect(stale.getByRole("option")).toHaveCount(1);
    rmSync(repo.feat, { recursive: true, force: true });
    mkdirSync(repo.feat);
    await filter.press("Enter");
    await expect(stale.getByRole("alert")).toContainText("This checkout is no longer available");
    await expect(filter).toHaveValue("feat/x");
    await filter.press("Escape");
    await expect(createMenuButton(page)).toBeFocused();
    expect(core.runs).toHaveLength(0);

    const changed = await openHeaderWorktree(page, "New worktree");
    const changedBranch = changed.getByRole("textbox", { name: "Branch name" });
    await changedBranch.fill("idle");
    await expect(changed.getByRole("button", { name: "Open worktree" })).toBeEnabled();
    git(repo.repo, "worktree", "remove", repo.idle);
    await changedBranch.press("Enter");
    await expect(changed.getByRole("alert")).toContainText("This branch changed");
    await expect(changedBranch).toHaveValue("idle");
    expect(existsSync(repo.target("idle"))).toBe(false);
    await changedBranch.press("Escape");
    git(repo.repo, "worktree", "add", repo.idle, "idle");

    const other = await page.context().newPage();
    await other.goto(local.href);
    await row(other, "sp-main").click();
    await expect(other.getByRole("tablist", { name: "sigo tabs" })).toBeVisible();
    const open = await openHeaderWorktree(other, "Open worktree");
    const openFilter = open.getByRole("combobox");
    await openFilter.fill(repo.idle);
    await expect(open.getByRole("option")).toHaveCount(1);
    const create = await openHeaderWorktree(page, "New worktree");
    const branch = create.getByRole("textbox", { name: "Branch name" });
    await branch.fill("idle");
    await expect(create.getByRole("button", { name: "Open worktree" })).toBeEnabled();
    await page.route("**/api/worktrees/enter", async (route) => {
      const response = await route.fetch();
      held();
      await releaseReply;
      await route.fulfill({ response });
    });
    await Promise.all([branch.press("Enter"), openFilter.press("Enter")]);
    await replyHeld;
    await expect(open).toHaveCount(0);
    const idleSpace = (await readSpaces(socket)).find(({ folder }) => folder === repo.idle);
    expect(idleSpace).toBeDefined();
    await expect(row(other, idleSpace!.id)).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");
    await row(page, "sp-plain").click();
    release();
    await expect(row(page, "sp-plain")).toHaveAttribute("aria-pressed", "true");
    expect(core.runs).toHaveLength(1);
    expect((await readSpaces(socket)).filter(({ folder }) => folder === repo.idle)).toHaveLength(1);
    await other.close();
  } finally {
    release();
    try {
      await local?.dispose();
    } finally {
      try {
        await core.stop();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});

test("Desktop opens a worktree from the header Create menu @desktop", async () => {
  test.skip(
    !hc || process.env.SIGO_TEST_DESKTOP !== "1",
    "Requires Electron and an isolated real core.",
  );
  test.setTimeout(90_000);
  const root = realpathSync(mkdtempSync("/tmp/scwd-"));
  const git = gitRunner(root);
  const repo = repository(root, git);
  const coreRoot = join(root, "core");
  const socket = join(coreRoot, "herdr-core", "default.sock");
  const core = await startCore(coreRoot, "desktop-worktree", socket, {
    extraTerminals: [{ name: "main-shell", cwd: repo.repo }],
  });
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    const [main] = core.extraAddresses;
    expect(main).toBeTruthy();
    await writeSpaces(socket, [space("sp-main", "sigo", main!, repo.repo)]);
    const before = terminalCount(root, socket);
    app = await launchDesktop(coreRoot, undefined, { env: { HC_SOCKET: socket } });
    const page = await app.firstWindow();
    await expect(row(page, "sp-main")).toHaveAttribute("aria-pressed", "true");
    const dialog = await openHeaderWorktree(page, "Open worktree");
    const filter = dialog.getByRole("combobox", { name: "Filter worktrees" });
    await expect(filter).toBeFocused();
    await filter.fill("idle");
    await expect(dialog.getByRole("option")).toContainText(repo.idle);
    await filter.press("Enter");
    await expect(dialog).toHaveCount(0);
    const idleSpace = (await readSpaces(socket)).find(({ folder }) => folder === repo.idle);
    expect(idleSpace?.tabs).toHaveLength(1);
    await expect(row(page, idleSpace!.id)).toHaveAttribute("aria-pressed", "true");
    expect(terminalCount(root, socket)).toBe(before + 1);
    const address = JSON.stringify(idleSpace?.tabs).match(/"terminal":"([^"]+)"/)?.[1];
    expect(terminalFacts(root, socket, address!)).toMatchObject({ cwd: repo.idle, state: "live" });
    await page.screenshot({ path: join(evidenceDir("SIGO-443"), "compact-desktop-opened.png") });
  } finally {
    try {
      await app?.close();
    } finally {
      try {
        await core.stop();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});
