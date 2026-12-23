import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { cleanUp, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import {
  chooseMenuItem,
  clickView,
  expectViewVisible,
  openMenuFrom,
  typeInto,
} from "./desktop-native-ui.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";
import {
  gitRunner,
  hc,
  readSpaces,
  repository,
  space,
  writeSpaces,
} from "./worktree-entry-fixture.ts";

// Native Computer and Space menus of the Desktop sidebar, and the target of the worktree picker
// (SIGO-1205, Decision 0168). `sp-a` is the active Space; `sp-b` is another repository.

const pasteboard = () => execFileSync("pbpaste", { encoding: "utf8" });
const setPasteboard = (text: string) => execFileSync("pbcopy", { input: text });

async function startSidebarApp(root: string) {
  const git = gitRunner(root);
  mkdirSync(join(root, "a"));
  mkdirSync(join(root, "b"));
  const repoA = repository(join(root, "a"), git);
  const repoB = repository(join(root, "b"), git);
  const notes = join(root, "notes");
  mkdirSync(notes);
  const socket = join(root, "core", "herdr-core", "default.sock");
  const core = await startCore(join(root, "core"), "native-sidebar", socket, {
    extraTerminals: [
      { name: "shell-a", cwd: repoA.repo },
      { name: "shell-b", cwd: repoB.repo },
      { name: "shell-notes", cwd: notes },
    ],
  });
  let app: NativeDesktopSession | undefined;
  const stop = () =>
    cleanUp(
      () => app?.close(),
      () => core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  try {
    const [a, b, n] = core.extraAddresses;
    await writeSpaces(socket, [
      space("sp-a", "alpha", a!, repoA.repo),
      space("sp-b", "beta", b!, repoB.repo),
      space("sp-notes", "notes", n!, notes),
    ]);
    app = await launchNativeDesktop(join(root, "desktop"), {
      coreSocket: socket,
      env: { SIGO_HOST_DAEMON_BIN: compiledSigo(), SIGO_DISABLE_AUTO_UPDATE: "1" },
    });
    const { client } = app;
    await expect
      .poll(async () => (await client.layoutSnapshot()).activeSpaceId, { timeout: 20_000 })
      .toBe("sp-a");
    const environmentId = (await client.daemonHello()).daemon!.environmentId;
    const { coreId } = await client.layoutSnapshot();
    const rowOf = (spaceId: string) => `sidebar-row-space:${environmentId}:${coreId}:${spaceId}`;
    await expectViewVisible(client, rowOf("sp-b"));
    return { client, socket, repoA, repoB, environmentId, rowOf, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

type SidebarApp = Awaited<ReturnType<typeof startSidebarApp>>;

/** Confirms a new branch in the open picker and waits until its Space is active. */
async function createWorktree({ client, socket }: SidebarApp, branch: string, target: string) {
  await expectViewVisible(client, "worktree-picker-branch-input");
  await typeInto(client, "worktree-picker-branch-input", branch);
  await clickView(client, "worktree-picker-confirm");
  await expect
    .poll(async () => (await readSpaces(socket)).find(({ folder }) => folder === target)?.id, {
      message: `a Space on ${target}`,
      timeout: 20_000,
    })
    .toBeTruthy();
  const created = (await readSpaces(socket)).find(({ folder }) => folder === target)!;
  await expect
    .poll(
      async () => {
        const { activeSpaceId, worktreePicker } = await client.layoutSnapshot();
        return { activeSpaceId, open: worktreePicker?.open, error: worktreePicker?.error };
      },
      { timeout: 10_000 },
    )
    .toEqual({ activeSpaceId: created.id, open: false, error: "" });
}

test.describe("native NSH desktop sidebar menus @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087).",
  );
  test.skip(!hc, "Requires an isolated real herdr-core (SIGO_TEST_HC).");

  let sidebar: SidebarApp;
  test.beforeEach(async () => {
    test.setTimeout(120_000);
    sidebar = await startSidebarApp(realpathSync(mkdtempSync("/tmp/sigo-nsh-side-")));
  });
  test.afterEach(async () => {
    await sidebar?.stop();
  });

  test("a Space menu copies the Space's folder path and explains what it cannot do", async () => {
    const { client, repoB, rowOf } = sidebar;
    const before = pasteboard();
    try {
      expect(await openMenuFrom(client, rowOf("sp-b"), "right")).toEqual([
        "Rename",
        "Icon…",
        "Open in Finder",
        "Copy path",
        "---",
        "New worktree…",
        "Open worktree…",
        "---",
        "Close Space",
        "---",
        "main (off)",
      ]);
      await chooseMenuItem(client, "Copy path");
      await expect.poll(pasteboard).toBe(repoB.repo);
    } finally {
      setPasteboard(before);
    }

    expect(await openMenuFrom(client, rowOf("sp-notes"), "right")).toEqual([
      "Rename",
      "Icon…",
      "Open in Finder",
      "Copy path",
      "---",
      "New worktree… (not a Git repository) (off)",
      "Open worktree… (not a Git repository) (off)",
      "---",
      "Close Space",
    ]);
    await chooseMenuItem(client, "Rename");
    await expectViewVisible(client, "sidebar-rename-input");
  });

  test("New worktree on an unfocused Space keeps its repository when the active Space changes", async () => {
    const { client, repoA, repoB, rowOf } = sidebar;
    await openMenuFrom(client, rowOf("sp-b"), "right");
    await chooseMenuItem(client, "New worktree…");
    await expect
      .poll(async () => (await client.layoutSnapshot()).worktreePicker?.sourceCheckout)
      .toBe(repoB.repo);
    expect((await client.layoutSnapshot()).activeSpaceId).toBe("sp-a");

    // The picker is modal, so focus moves the way a deep link or a shortcut moves it.
    await client.layoutDispatchIntent({ type: "selectSpace", spaceId: "sp-notes" });
    await createWorktree(sidebar, "feat/from-menu", repoB.target("feat+from-menu"));
    expect(existsSync(repoA.target("feat+from-menu"))).toBe(false);
  });

  test("New worktree in the New terminal dialog uses the Space chosen in Where", async () => {
    const { client, repoA, repoB } = sidebar;
    const { menuGeneration } = z
      .object({ menuGeneration: z.number() })
      .parse(await client.call("shortcuts.snapshot"));
    await client.call("shortcuts.invokeMenuItem", {
      id: "new-terminal",
      expectedGeneration: menuGeneration,
      expectedSpaceId: "sp-a",
    });
    const choice = (await openMenuFrom(client, "desk-new-terminal-where")).find((row) =>
      row.endsWith("/ beta"),
    );
    expect(choice).toBeTruthy();
    await chooseMenuItem(client, choice!);
    // The new worktree is a row of the same menu, for the Space that is chosen now.
    expect(await openMenuFrom(client, "desk-new-terminal-where")).toContain(
      "New worktree of beta…",
    );
    await chooseMenuItem(client, "New worktree of beta…");
    await expect
      .poll(async () => (await client.layoutSnapshot()).worktreePicker?.sourceCheckout)
      .toBe(repoB.repo);
    expect((await client.layoutSnapshot()).activeSpaceId).toBe("sp-a");

    await createWorktree(sidebar, "feat/from-dialog", repoB.target("feat+from-dialog"));
    expect(existsSync(repoA.target("feat+from-dialog"))).toBe(false);
  });

  test("the menu of this computer opens General in Settings", async () => {
    const { client, environmentId } = sidebar;
    // Signed out, there is no My computers page to show.
    expect(await openMenuFrom(client, `sidebar-row-computer:${environmentId}`, "right")).toEqual([
      "New Space",
      "---",
      "Computer settings…",
    ]);
    await chooseMenuItem(client, "Computer settings…");
    await expectViewVisible(client, "desk-settings-page-general");
  });
});
