import { execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";

import { evidenceDir, expectStableVersion, layoutRpc } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

// SIGO-198: Sidebar lists only real Spaces from the shared layout, grouped by each Space's actual checkout.
// Linked worktree Spaces indent under the repo's first main-checkout Space; when no main-checkout Space exists, they remain top-level; worktrees on disk without a Space do not appear;
// same-named independent repos, multiple main-checkout Spaces for one repo, and non-Git Spaces are each handled by identity; Spaces regroup when a terminal changes directory.
// Grouped order is written back to the shared layout and converges with Herdr App's space.move to the same order (checks document state and no-op stability).
// Expected values come from an independent source: test creates git repos and linked worktrees directly, terminal cwd comes from core, and layout is written directly to core's doc.
// Requires an isolated real core (SIGO_TEST_HC); temporary HOME/XDG, explicit socket, stopped on cleanup.

const hc = process.env.SIGO_TEST_HC;

/** Check whether an external client (rodeo / Herdr) is installed locally; skip with a clear reason if missing. */
function hasCommand(name: string): boolean {
  try {
    execFileSync("sh", ["-c", `command -v ${name}`], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

// Sidebar accessibility: run axe (WCAG 2.x A/AA) on the Spaces section and check only violations within it.
const axeSource = readFileSync(
  createRequire(import.meta.url).resolve("axe-core/axe.min.js"),
  "utf8",
);
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

type AxeViolation = { id: string; nodes: { target: unknown[] }[] };

async function sidebarViolations(page: Page): Promise<AxeViolation[]> {
  // Workbench page enforces CSP, so addScriptTag cannot inject inline scripts; evaluate runs at runtime without script-src restriction.
  await page.evaluate(axeSource);
  return page.evaluate(async (tags) => {
    const { axe } = window as unknown as {
      axe: {
        run: (context: string, options: unknown) => Promise<{ violations: AxeViolation[] }>;
      };
    };
    const result = await axe.run('[data-slot="sidebar-spaces"]', {
      runOnly: { type: "tag", values: tags },
    });
    return result.violations;
  }, AXE_TAGS);
}

function isolatedCore(root: string, socket: string) {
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
  const gitEnv = {
    ...env,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.com",
  };
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { env: gitEnv, cwd, encoding: "utf8", stdio: "pipe" });
  return {
    env,
    git,
    core,
    start() {
      core("server", "start");
    },
    /** Start a shell terminal at the given cwd; its name becomes the Pane title. */
    run(name: string, cwd: string) {
      return (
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
    },
    type(address: string, text: string) {
      // `hc send` pastes text and presses Enter; `hc keys` only accepts key names.
      core("send", address, text);
    },
    stop() {
      core("server", "stop");
    },
  };
}

function space(id: string, name: string, terminals: string[], folder = "") {
  return {
    id,
    name,
    folder,
    tabs: [
      {
        id: `tb-${id}`,
        name: "Main",
        root: {
          type: "row",
          id: `tb-${id}`,
          children: terminals.map((terminal, index) => ({
            id: `p-${id}-${index}`,
            type: "block",
            content: { terminal },
          })),
        },
      },
    ],
  };
}

type Document = { version: number; value: { spaces: { id: string }[] } };

async function readDocument(socketPath: string) {
  return (await layoutRpc(socketPath, "doc.get")).result as Document;
}

async function writeSpaces(socketPath: string, spaces: object[]) {
  const { version } = await readDocument(socketPath);
  const reply = await layoutRpc(socketPath, "doc.set", { version, value: { spaces } });
  expect(reply.result).toEqual({ version: version + 1 });
}

const pane = (page: Page, title: string) =>
  page.locator('[data-slot="pane-card"]').filter({
    has: page.locator('[data-slot="pane-title"]', { hasText: new RegExp(`^${title}$`) }),
  });

const row = (sidebar: Locator, id: string) =>
  sidebar.locator(`[data-slot="space-row"][data-space-id="${id}"]`);

test("侧栏按真实工作树 Space 归组：缩进、顶层、只列真实 Space、顺序写回共享文档", async ({
  page,
}) => {
  test.skip(!hc, "需要隔离测试用的 hc（SIGO_TEST_HC）。");
  test.setTimeout(180_000);
  const root = realpathSync(mkdtempSync("/tmp/sigo-space-groups-"));
  const socket = join(root, "hc.sock");
  const core = isolatedCore(root, socket);
  let started = false;
  let local: LocalEnvironment | undefined;
  try {
    // Repo sigo: main checkout + two linked worktrees (sigo-b has no Space). Same-named other/sigo is an independent repo.
    const repo = join(root, "sigo");
    core.git(root, "init", "-q", "-b", "main", repo);
    core.git(repo, "commit", "-q", "--allow-empty", "-m", "first");
    core.git(repo, "worktree", "add", "-q", "-b", "feat/a", join(root, "sigo-a"));
    core.git(repo, "worktree", "add", "-q", "-b", "feat/b", join(root, "sigo-b"));
    const other = join(root, "other", "sigo");
    mkdirSync(join(root, "other"));
    core.git(root, "init", "-q", "-b", "trunk", other);
    core.git(other, "commit", "-q", "--allow-empty", "-m", "other");
    // Repo worked on only in a linked worktree: no main-checkout Space exists, so its Space should stay top-level.
    const berth = join(root, "berth");
    core.git(root, "init", "-q", "-b", "main", berth);
    core.git(berth, "commit", "-q", "--allow-empty", "-m", "berth");
    core.git(berth, "worktree", "add", "-q", "-b", "wip", join(root, "berth-wip"));
    const plain = join(root, "notes");
    mkdirSync(plain);

    core.start();
    started = true;
    const main = core.run("main-shell", repo);
    const mainSecond = core.run("main-shell-2", repo);
    const worktree = core.run("wt-shell", join(root, "sigo-a"));
    const otherShell = core.run("other-shell", other);
    const orphanShell = core.run("berth-wt-shell", join(root, "berth-wip"));
    const noteShell = core.run("note-shell", plain);
    await writeSpaces(socket, [
      space("sp-wt", "工作树 A", [worktree]),
      space("sp-note", "笔记", [noteShell], plain),
      space("sp-main", "sigo-1", [main]),
      space("sp-main2", "sigo-2", [mainSecond]),
      space("sp-other", "sigo-other", [otherShell]),
      space("sp-orphan", "仅有工作树", [orphanShell]),
      // Space without Git info: terminal is no longer in the directory and folder does not exist; it is still an openable Space.
      space("sp-missing", "缺失", ["t-missing"], join(root, "missing-repo")),
      // Deleted worktree: Git cannot resolve the repo, but folder is still under the main checkout's .worktrees, so it should indent beneath it.
      space("sp-gone-wt", "已删工作树", ["t-missing"], join(repo, ".worktrees", "gone")),
    ]);

    local = await startLocalEnvironment({ root, coreSocket: socket });
    await local.signIn(page);
    await page.goto(local.href);
    const sidebar = page.getByRole("complementary", { name: "Sidebar" });
    const evidence = evidenceDir("SIGO-198");
    const rows = sidebar.locator('[data-slot="space-row"]');
    const order = () =>
      rows.evaluateAll((elements) =>
        elements.map((element) => element.getAttribute("data-space-id")),
      );

    // Linked worktree Space was written to the doc out of order first: [worktree, note, main, main2, independent, orphan, missing, deleted-wt].
    // After grouping: note, sigo-1, indented worktree A, indented deleted worktree, sigo-2, sigo-other, worktree-only (top-level), missing.
    await expect(row(sidebar, "sp-main")).toHaveAttribute("data-branch", "main", {
      timeout: 20_000,
    });
    await expect
      .poll(order, { timeout: 20_000 })
      .toEqual([
        "sp-note",
        "sp-main",
        "sp-wt",
        "sp-gone-wt",
        "sp-main2",
        "sp-other",
        "sp-orphan",
        "sp-missing",
      ]);
    await expect(row(sidebar, "sp-wt")).toHaveAttribute("data-nested", "true");
    await expect(row(sidebar, "sp-main")).not.toHaveAttribute("data-nested", "true");
    // When the worktree directory is deleted and Git cannot resolve the repo, it still indents under the main checkout by folder path.
    await expect(row(sidebar, "sp-gone-wt")).toHaveAttribute("data-nested", "true");
    // A second main-checkout Space of the same repo stays top-level; independent repos with the same name do not indent under each other.
    await expect(row(sidebar, "sp-main2")).not.toHaveAttribute("data-nested", "true");
    await expect(row(sidebar, "sp-other")).not.toHaveAttribute("data-nested", "true");
    // Repo worked on only in a linked worktree has no main-checkout Space: its Space remains top-level.
    await expect(row(sidebar, "sp-orphan")).not.toHaveAttribute("data-nested", "true");

    // Branch and behind count come from each Space's own checkout, not the main worktree.
    // Worktree rows show one label (DeskShell board, f61cb3e8): the Space name does not match the branch's last segment, so the
    // branch moves to the row tooltip instead of a branch label.
    await expect(row(sidebar, "sp-wt")).toHaveAttribute("title", "feat/a");
    await expect(row(sidebar, "sp-wt").locator('[data-slot="space-branch"]')).toHaveCount(0);
    await expect(row(sidebar, "sp-main")).toHaveAttribute("data-branch", "main");
    await expect(row(sidebar, "sp-main").locator('[data-slot="space-branch"]')).toHaveCount(0);
    await expect(row(sidebar, "sp-other").locator('[data-slot="space-branch"]')).toHaveText(
      "trunk",
    );
    // Non-Git Spaces have no branch; sigo-b without a Space on disk does not appear, and no worktree sub-rows are drawn.
    await expect(row(sidebar, "sp-note").locator('[data-slot="space-branch"]')).toHaveCount(0);
    await expect(row(sidebar, "sp-missing").locator('[data-slot="space-branch"]')).toHaveCount(0);
    await expect(rows.filter({ hasText: "sigo-b" })).toHaveCount(0);
    await expect(sidebar.locator('[data-slot="worktree-row"]')).toHaveCount(0);
    await expect(rows).toHaveCount(8);
    await page.screenshot({ path: join(evidence, "space-worktree-groups.png") });

    // Grouped order writes back to shared layout: all Spaces preserved in sidebar order, with no subsequent round-trip rewrites.
    await expect
      .poll(async () => (await readDocument(socket)).value.spaces.map(({ id }) => id), {
        timeout: 20_000,
      })
      .toEqual([
        "sp-note",
        "sp-main",
        "sp-wt",
        "sp-gone-wt",
        "sp-main2",
        "sp-other",
        "sp-orphan",
        "sp-missing",
      ]);
    const settled = await readDocument(socket);
    // No subsequent round-trip rewrites: version remains unchanged across at least one 5s poll cycle instead of relying on a single fixed sleep.
    await expectStableVersion(async () => (await readDocument(socket)).version, settled.version);

    // Click the linked worktree Space: opens its actual layout with the shell in that worktree focused.
    await row(sidebar, "sp-wt").click();
    await expect(row(sidebar, "sp-wt")).toHaveAttribute("aria-pressed", "true");
    await expect(pane(page, "wt-shell")).toBeVisible({ timeout: 20_000 });
    // Space without Git info can still be opened.
    await row(sidebar, "sp-missing").click();
    await expect(row(sidebar, "sp-missing")).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => new URL(page.url()).searchParams.get("space")).toBe("sp-missing");

    // Terminal changes directory to linked worktree sigo-b: note groups under the main checkout, updating both sidebar and shared doc.
    core.type(noteShell, `cd ${join(root, "sigo-b")}`);
    await expect
      .poll(() => row(sidebar, "sp-note").getAttribute("data-nested"), {
        timeout: 30_000,
        intervals: [250, 500, 1000, 2000],
      })
      .toBe("true");
    await expect
      .poll(order, { timeout: 20_000 })
      .toEqual([
        "sp-main",
        "sp-note",
        "sp-wt",
        "sp-gone-wt",
        "sp-main2",
        "sp-other",
        "sp-orphan",
        "sp-missing",
      ]);
    await expect
      .poll(async () => (await readDocument(socket)).value.spaces.map(({ id }) => id), {
        timeout: 20_000,
      })
      .toEqual([
        "sp-main",
        "sp-note",
        "sp-wt",
        "sp-gone-wt",
        "sp-main2",
        "sp-other",
        "sp-orphan",
        "sp-missing",
      ]);
    await page.screenshot({ path: join(evidence, "space-worktree-groups-regrouped.png") });

    // Another client changes the order back: Sigo replays grouping on the latest doc, converges to the same order, and preserves other fields.
    const external = await readDocument(socket);
    const byId = new Map(external.value.spaces.map((item) => [item.id, item]));
    const reset = [
      "sp-wt",
      "sp-note",
      "sp-main",
      "sp-main2",
      "sp-other",
      "sp-orphan",
      "sp-missing",
      "sp-gone-wt",
    ].map((id) => byId.get(id)!);
    expect(
      (
        await layoutRpc(socket, "doc.set", {
          version: external.version,
          value: { ...external.value, spaces: reset },
        })
      ).result,
    ).toEqual({ version: external.version + 1 });
    await expect
      .poll(order, { timeout: 20_000 })
      .toEqual([
        "sp-main",
        "sp-wt",
        "sp-note",
        "sp-gone-wt",
        "sp-main2",
        "sp-other",
        "sp-orphan",
        "sp-missing",
      ]);
    await expect
      .poll(async () => (await readDocument(socket)).value.spaces.map(({ id }) => id), {
        timeout: 20_000,
      })
      .toEqual([
        "sp-main",
        "sp-wt",
        "sp-note",
        "sp-gone-wt",
        "sp-main2",
        "sp-other",
        "sp-orphan",
        "sp-missing",
      ]);
    await page.screenshot({ path: join(evidence, "space-worktree-groups-external.png") });

    // Keyboard: rows are native buttons, focusable via Tab and opened with Enter; linked worktree rows are equally keyboard-accessible.
    await row(sidebar, "sp-main").focus();
    await expect(row(sidebar, "sp-main")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(row(sidebar, "sp-main")).toHaveAttribute("aria-pressed", "true");
    await expect(pane(page, "main-shell")).toBeVisible({ timeout: 20_000 });
    await row(sidebar, "sp-wt").focus();
    await page.keyboard.press("Enter");
    await expect(row(sidebar, "sp-wt")).toHaveAttribute("aria-pressed", "true");
    await expect(pane(page, "wt-shell")).toBeVisible({ timeout: 20_000 });

    // Narrow viewport: rows remain visible, linked rows stay indented, and Spaces section has no axe WCAG A/AA violations.
    // Exception: WCAG 2.5.8 target-size flags dense rows and the 20px `+` button as undersized;
    // this is pre-existing compact sidebar styling (SIGO-197 and earlier), not introduced by grouping here; recorded as a known deviation in evidence.
    await page.setViewportSize({ width: 760, height: 620 });
    await expect(rows).toHaveCount(8);
    await expect(row(sidebar, "sp-wt")).toBeVisible();
    await expect(row(sidebar, "sp-wt")).toHaveAttribute("data-nested", "true");
    const violations = await sidebarViolations(page);
    expect(violations.filter(({ id }) => id !== "target-size")).toEqual([]);
    // Tolerate only known target-size hits: Space row buttons and the two 20px group-header buttons ("+" and "worktree"), up to rowCount + 2 nodes.
    // Checked by selector and count so future regressions aren't filtered out wholesale (SIGO-198 review J5).
    const targetSize = violations
      .filter(({ id }) => id === "target-size")
      .flatMap(({ nodes }) => nodes);
    expect(targetSize.length).toBeLessThanOrEqual(9);
    for (const { target } of targetSize) {
      const selectors = target.filter((part): part is string => typeof part === "string");
      expect(selectors.length).toBeGreaterThan(0);
      expect(
        selectors.every(
          (selector) =>
            /^button\[data-space-id="[^"]+"\]$/.test(selector) ||
            // Identify the two 20px group-header buttons solely by accessible name so no other 20px target slips through by class name (SIGO-199 review K6).
            /^button\[aria-label="(Open or create worktree|New Space on this computer)"\]$/.test(
              selector,
            ),
        ),
      ).toBe(true);
    }
    await page.screenshot({ path: join(evidence, "space-worktree-groups-narrow.png") });

    console.log("侧栏按真实工作树 Space 归组", {
      main,
      mainSecond,
      worktree,
      otherShell,
      orphanShell,
      noteShell,
    });
  } finally {
    try {
      await local?.dispose();
    } finally {
      try {
        if (started) core.stop();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});

test("真实 core：Sigo 与 rodeo 终端共用同一份 herdr-app，归组顺序稳定（SIGO_TEST_THREE_CLIENTS=1）", async ({
  page,
}) => {
  test.skip(
    process.env.SIGO_TEST_THREE_CLIENTS !== "1" || !hc,
    "设 SIGO_TEST_THREE_CLIENTS=1 且安装 rodeo 时跑真实多端。",
  );
  test.skip(!hasCommand("rodeo"), "本机没有 rodeo。");
  test.setTimeout(180_000);
  const root = realpathSync(mkdtempSync("/tmp/sigo-space-groups-three-"));
  mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
  const socket = join(root, "herdr-core", "groups.sock");
  const core = isolatedCore(root, socket);
  const evidence = evidenceDir("SIGO-198");
  let started = false;
  let local: LocalEnvironment | undefined;
  let rodeo: string | undefined;
  try {
    const repo = join(root, "sigo");
    core.git(root, "init", "-q", "-b", "main", repo);
    core.git(repo, "commit", "-q", "--allow-empty", "-m", "first");
    core.git(repo, "worktree", "add", "-q", "-b", "feat/a", join(root, "sigo-a"));
    const plain = join(root, "notes");
    mkdirSync(plain);
    core.start();
    started = true;
    const main = core.run("main-shell", repo);
    const worktree = core.run("wt-shell", join(root, "sigo-a"));
    const noteShell = core.run("note-shell", plain);
    await writeSpaces(socket, [
      space("sp-wt", "工作树 A", [worktree]),
      space("sp-note", "笔记", [noteShell], plain),
      space("sp-main", "sigo-1", [main]),
    ]);

    local = await startLocalEnvironment({ root, coreSocket: socket });
    await local.signIn(page);
    await page.goto(local.href);
    const sidebar = page.getByRole("complementary", { name: "Sidebar" });
    const rows = sidebar.locator('[data-slot="space-row"]');
    const order = () =>
      rows.evaluateAll((elements) =>
        elements.map((element) => element.getAttribute("data-space-id")),
      );
    // Sigo groups by checkout and writes back first.
    await expect.poll(order, { timeout: 30_000 }).toEqual(["sp-note", "sp-main", "sp-wt"]);
    const settled = await readDocument(socket);
    expect(settled.value.spaces.map(({ id }) => id)).toEqual(["sp-note", "sp-main", "sp-wt"]);

    // rodeo runs in a terminal on the same core and reads the same doc; nested launch is required inside a terminal.
    mkdirSync(join(root, "rodeo"), { recursive: true });
    writeFileSync(join(root, "rodeo", "config.toml"), "[experimental]\nallow_nested = true\n");
    rodeo = (
      JSON.parse(
        core.core(
          "run",
          "--json",
          "--bg",
          "--no-parent",
          "--no-notify",
          "--name",
          "rodeo",
          "rodeo",
        ),
      ) as { address: string }
    ).address;
    await expect
      .poll(
        () => {
          try {
            return (JSON.parse(core.core("get", rodeo!, "--json")) as { state: string }).state;
          } catch {
            return "missing";
          }
        },
        { timeout: 15_000, intervals: [250, 500, 1000] },
      )
      .toBe("live");
    await expectStableVersion(async () => (await readDocument(socket)).version, settled.version);
    const shared = await readDocument(socket);
    const ids = shared.value.spaces.map(({ id }) => id);
    expect(ids).toEqual(expect.arrayContaining(["sp-note", "sp-main", "sp-wt"]));
    expect(ids.filter((id) => ["sp-note", "sp-main", "sp-wt"].includes(id))).toEqual([
      "sp-note",
      "sp-main",
      "sp-wt",
    ]);
    const versions = {
      rodeo: execFileSync("rodeo", ["--version"], { env: core.env }).toString().trim(),
      hc: execFileSync(hc!, ["--version"], { env: core.env }).toString().trim(),
    };
    console.log("Sigo 与 rodeo 共用布局", {
      ...versions,
      socket,
      docVersion: shared.version,
      spaces: ids,
      terminals: { main, worktree, noteShell, rodeo },
    });
    await page.screenshot({ path: join(evidence, "space-worktree-groups-rodeo.png") });
  } finally {
    if (rodeo) {
      try {
        core.core("kill", rodeo);
      } catch {
        // Terminal may already have exited.
      }
    }
    try {
      await local?.dispose();
    } finally {
      try {
        if (started) core.stop();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});

test("真实 Herdr App 单独运行：把同一批 Space 收敛到与 Sigo 相同的顺序（SIGO_TEST_THREE_CLIENTS=1）", async () => {
  test.skip(
    process.env.SIGO_TEST_THREE_CLIENTS !== "1" || !hc,
    "设 SIGO_TEST_THREE_CLIENTS=1 且安装 Herdr App 时跑真实三端。",
  );
  test.skip(!existsSync("/Applications/Herdr.app/Contents/MacOS/Herdr"), "本机没有 Herdr App。");
  test.setTimeout(120_000);
  const root = realpathSync(mkdtempSync("/tmp/sigo-space-groups-herdr-"));
  mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
  const socket = join(root, "herdr-core", "herdr-only.sock");
  const core = isolatedCore(root, socket);
  let started = false;
  let herdr: ReturnType<typeof spawn> | undefined;
  try {
    const repo = join(root, "sigo");
    core.git(root, "init", "-q", "-b", "main", repo);
    core.git(repo, "commit", "-q", "--allow-empty", "-m", "first");
    core.git(repo, "worktree", "add", "-q", "-b", "feat/a", join(root, "sigo-a"));
    const plain = join(root, "notes");
    mkdirSync(plain);
    core.start();
    started = true;
    // Grouping works even without terminals: Herdr uses the Space's folder as its location just like we do.
    await writeSpaces(socket, [
      space("sp-wt", "工作树 A", [], join(root, "sigo-a")),
      space("sp-note", "笔记", [], plain),
      space("sp-main", "sigo-1", [], repo),
    ]);

    // Without opening Sigo: connect only Herdr App to the same isolated core and observe how it reorders the doc on its own.
    herdr = spawn("/Applications/Herdr.app/Contents/MacOS/Herdr", [], {
      env: core.env,
      stdio: ["ignore", "ignore", "ignore"],
    });
    await expect
      .poll(async () => (await readDocument(socket)).value.spaces.map(({ id }) => id), {
        timeout: 40_000,
        intervals: [500, 1000, 2000],
      })
      .toEqual(["sp-note", "sp-main", "sp-wt"]);
    const converged = await readDocument(socket);
    expect(converged.value.spaces.map(({ id }) => id)).toEqual(["sp-note", "sp-main", "sp-wt"]);
    console.log("Herdr 单独收敛", {
      version: converged.version,
      herdr: execFileSync("defaults", [
        "read",
        "/Applications/Herdr.app/Contents/Info.plist",
        "CFBundleShortVersionString",
      ])
        .toString()
        .trim(),
      hc: execFileSync(hc!, ["--version"], { env: core.env }).toString().trim(),
    });
  } finally {
    herdr?.kill("SIGTERM");
    try {
      if (started) core.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});
