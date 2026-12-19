import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { cleanUp, layoutRpc, readProbe, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import {
  launchNativeDesktop,
  type NativeDesktopSession,
  type WindowPlacementSnapshot,
} from "./desktop-native-fixture.ts";
import { createFilesRepoFixture } from "./files-repo-fixture.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";
import { readCoreScreen } from "./scratch-terminal-fixture.ts";
import {
  gitRunner,
  hc,
  readSpaces,
  repository,
  space,
  terminalCount,
  terminalFacts,
  writeSpaces,
} from "./worktree-entry-fixture.ts";

// Native NSH Desktop E2E verification for SIGO-1062 parity closure:
// - DP-078: Header Create -> "Open worktree" opens worktree picker, filters via WorktreeService,
//   and creates + activates a new Space & live terminal with cwd = selected worktree.
// - DP-112: Offline signed-out Cmd+J (and View -> Toggle Scratch) toggles Scratch sheet (cwd = git
//   root) with zero main pane SIGWINCH / resize / key leak, returning focus on close.
// - DP-091: Scratch Cmd+V and Edit -> Paste paste once into Scratch while main pane stays selected;
//   header focus disables Paste; stale async paste discarded; Command palette Search terminal
//   enabled only when Scratch focused.
// - DP-130: First launch and Dock activate reopen center the window at min(1280, w) x min(900, h)
//   on the cursor screen's workArea (margin delta <= 1 px).

function assertCenteredPlacement(snap: WindowPlacementSnapshot) {
  expect(snap.visible).toBe(true);
  expect(snap.bounds).not.toBeNull();
  const bounds = snap.bounds!;
  const { workArea } = snap;
  expect(bounds.x).toBeGreaterThanOrEqual(workArea.x - 1);
  expect(bounds.y).toBeGreaterThanOrEqual(workArea.y - 1);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(workArea.x + workArea.width + 1);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(workArea.y + workArea.height + 1);
  expect(bounds.width).toBe(Math.min(1280, Math.floor(workArea.width)));
  expect(bounds.height).toBe(Math.min(900, Math.floor(workArea.height)));
  const leftMargin = bounds.x - workArea.x;
  const rightMargin = workArea.x + workArea.width - (bounds.x + bounds.width);
  const topMargin = bounds.y - workArea.y;
  const bottomMargin = workArea.y + workArea.height - (bounds.y + bounds.height);
  expect(Math.abs(leftMargin - rightMargin)).toBeLessThanOrEqual(1);
  expect(Math.abs(topMargin - bottomMargin)).toBeLessThanOrEqual(1);
}

test.describe("native NSH desktop worktree, scratch, clipboard, and placement parity @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087).",
  );

  test("DP-078: Create -> Open worktree filters via WorktreeService and activates new Space with worktree cwd", async () => {
    test.skip(!hc, "Requires an isolated real herdr-core (SIGO_TEST_HC).");
    test.setTimeout(90_000);

    const root = realpathSync(mkdtempSync("/tmp/sigo-nsh-wt-"));
    const git = gitRunner(root);
    const repo = repository(root, git);
    const coreRoot = join(root, "core");
    const socket = join(coreRoot, "herdr-core", "default.sock");
    const core = await startCore(coreRoot, "native-worktree", socket, {
      extraTerminals: [{ name: "main-shell", cwd: repo.repo }],
    });
    let app: NativeDesktopSession | undefined;
    try {
      const [mainAddr] = core.extraAddresses;
      expect(mainAddr).toBeTruthy();
      await writeSpaces(socket, [space("sp-main", "sigo", mainAddr!, repo.repo)]);
      const beforeCount = terminalCount(root, socket);

      app = await launchNativeDesktop(join(root, "desktop"), {
        coreSocket: socket,
        env: { SIGO_HOST_DAEMON_BIN: compiledSigo(), SIGO_DISABLE_AUTO_UPDATE: "1" },
      });

      await expect
        .poll(async () => (await app!.client.layoutSnapshot()).activeSpaceId, { timeout: 20_000 })
        .toBe("sp-main");

      // Open Worktree picker via header Create -> "Open worktree".
      const opened = await app.client.layoutDispatchIntent({ type: "openWorktreePicker" });
      expect(opened.worktreePicker?.open).toBe(true);
      expect(opened.worktreePicker?.error).toBe("");
      expect(opened.worktreePicker?.entries.map((e) => e.path)).toContain(repo.idle);

      // Filter worktrees by "idle".
      const filtered = await app.client.layoutDispatchIntent({
        type: "filterWorktrees",
        query: "idle",
      });
      expect(filtered.worktreePicker?.entries).toHaveLength(1);
      expect(filtered.worktreePicker?.entries[0]?.path).toBe(repo.idle);

      // Enter the selected worktree: creates + activates a new Space & terminal with cwd = repo.idle.
      const entered = await app.client.layoutDispatchIntent({
        type: "enterWorktree",
        path: repo.idle,
      });
      expect(entered.worktreePicker?.open).toBe(false);

      const spaces = await readSpaces(socket);
      const idleSpace = spaces.find(({ folder }) => folder === repo.idle);
      expect(idleSpace).toBeDefined();
      expect(idleSpace?.tabs).toHaveLength(1);
      expect(entered.activeSpaceId).toBe(idleSpace?.id);
      expect(terminalCount(root, socket)).toBe(beforeCount + 1);

      const address = JSON.stringify(idleSpace?.tabs).match(/"terminal":"([^"]+)"/)?.[1];
      expect(address).toBeTruthy();
      expect(terminalFacts(root, socket, address!)).toMatchObject({
        cwd: repo.idle,
        state: "live",
      });
    } finally {
      await cleanUp(
        () => app?.close(),
        () => core.stop(),
        () => rmSync(root, { recursive: true, force: true }),
      );
    }
  });

  test("DP-112: offline Cmd+J and View menu toggle Scratch at Git root with zero main pane SIGWINCH or key leak", async () => {
    test.skip(!hc, "Requires an isolated real herdr-core (SIGO_TEST_HC).");
    test.setTimeout(90_000);

    const temp = mkdtempSync("/tmp/sigo-nsh-scratch112-");
    const root = join(temp, "core");
    const socket = join(root, "herdr-core", "default.sock");
    const files = createFilesRepoFixture();
    let core: Awaited<ReturnType<typeof startCore>> | undefined;
    let app: NativeDesktopSession | undefined;
    try {
      core = await startCore(root, "scratch-native-probe", socket, { probeCwd: files.nestedDir });
      expect(
        (
          await layoutRpc(socket, "doc.set", {
            version: 0,
            value: {
              spaces: [
                {
                  id: "scratch-desktop-space",
                  name: "Scratch Desktop",
                  folder: files.nestedDir,
                  tabs: [
                    {
                      id: "scratch-desktop-tab",
                      name: "Main",
                      root: { id: "main-pane", type: "block", content: { terminal: "t7" } },
                    },
                  ],
                },
              ],
            },
          })
        ).result,
      ).toEqual({ version: 1 });

      // Launch completely offline and signed out.
      app = await launchNativeDesktop(join(temp, "desktop"), {
        coreSocket: socket,
        env: { SIGO_HOST_DAEMON_BIN: compiledSigo(), SIGO_DISABLE_AUTO_UPDATE: "1" },
      });

      await expect
        .poll(async () => (await app!.client.layoutSnapshot()).focusedPaneId, { timeout: 20_000 })
        .toBe("main-pane");
      await app.client.dispatchIntent({ type: "takeControl", paneId: "main-pane" });
      await app.client.dispatchIntent({ type: "sendPaneInput", paneId: "main-pane", text: "A" });
      await expect
        .poll(async () => (await core!.probe()).keys, { timeout: 10_000 })
        .toContain("41");

      const before = await core.probe();
      const beforeWinches = before.winches ?? 0;

      // Wait for DesktopShortcutsBootstrap to register the real Toggle Scratch binding (`Cmd+J`,
      // `when: "always"`) and display-only View menu item (no native accelerator interception).
      const shortcutsSnapSchema = z.object({
        registeredBindings: z.array(
          z.object({ action: z.string(), keystroke: z.string(), when: z.string() }),
        ),
        menuItems: z.array(
          z.object({ id: z.string(), accelerator: z.string(), enabled: z.boolean() }),
        ),
      });
      await expect
        .poll(
          async () => {
            const snap = shortcutsSnapSchema.parse(await app!.client.call("shortcuts.snapshot"));
            const binding = snap.registeredBindings.find((b) => b.action === "toggle-scratch");
            const menuItem = snap.menuItems.find((item) => item.id === "toggle-scratch");
            return Boolean(
              binding &&
              binding.keystroke === "cmd+j" &&
              binding.when === "always" &&
              menuItem &&
              menuItem.accelerator === "" &&
              menuItem.enabled,
            );
          },
          { timeout: 10_000 },
        )
        .toBe(true);

      // Summon Scratch via Cmd+J.
      const openKey = z.object({ action: z.string(), consumed: z.boolean() }).parse(
        await app.client.call("shortcuts.dispatchKey", {
          phase: "keyDown",
          key: "j",
          code: "KeyJ",
          meta: true,
          focus: "terminal",
        }),
      );
      expect(openKey).toEqual({ action: "toggle-scratch", consumed: true });

      const opened = await app.client.scratchSnapshot();
      expect(opened.open).toBe(true);
      expect(opened.heading).toBe("Scratch · repo");
      expect(opened.observing).toBe(false);
      expect(opened.focusTarget).toBe("scratch-input");
      expect(opened.terminalId.length).toBeGreaterThan(0);

      // Verify Scratch cwd is the Git root (NOT files.nestedDir) and input reaches Scratch immediately.
      await expect
        .poll(() => readCoreScreen(socket, opened.terminalId), { timeout: 10_000 })
        .toMatch(/\S/u);
      await app.client.scratchSendInput("pwd && echo SIGO_DESKTOP_SCRATCH_112\r");
      await expect
        .poll(() => readCoreScreen(socket, opened.terminalId), { timeout: 10_000 })
        .toContain("SIGO_DESKTOP_SCRATCH_112");
      const screen = await readCoreScreen(socket, opened.terminalId);
      expect(screen).toContain(files.repoDir);
      expect(screen).not.toContain(files.nestedDir);

      // Main layout pane PTY size, SIGWINCH count, PID, and keys MUST stay 100% unchanged!
      const whileOpen = await core.probe();
      expect(whileOpen.grid).toEqual(before.grid);
      expect(whileOpen.winches ?? 0).toBe(beforeWinches);
      expect(whileOpen.pid).toBe(before.pid);
      expect(whileOpen.keys).toBe(before.keys);

      // Close Scratch via Cmd+J -> returns focus to main pane with zero SIGWINCH.
      await app.client.call("shortcuts.dispatchKey", {
        phase: "keyDown",
        key: "j",
        code: "KeyJ",
        meta: true,
        focus: "terminal",
      });
      const closed = await app.client.scratchSnapshot();
      expect(closed.open).toBe(false);
      expect(closed.focusTarget).toBe("main-pane");

      await app.client.dispatchIntent({ type: "sendPaneInput", paneId: "main-pane", text: "B" });
      await expect
        .poll(async () => (await core!.probe()).keys, { timeout: 10_000 })
        .toContain("4142");
      const afterHide = await core.probe();
      expect(afterHide.grid).toEqual(before.grid);
      expect(afterHide.winches ?? 0).toBe(beforeWinches);
      expect(afterHide.pid).toBe(before.pid);

      // View menu "toggle-scratch" reopens the exact same Scratch terminal address and toggles closed cleanly.
      const menuOpen = z
        .object({ executed: z.boolean() })
        .parse(await app.client.call("shortcuts.invokeMenuItem", { id: "toggle-scratch" }));
      expect(menuOpen.executed).toBe(true);
      const reopened = await app.client.scratchSnapshot();
      expect(reopened.open).toBe(true);
      expect(reopened.terminalId).toBe(opened.terminalId);

      await app.client.call("shortcuts.invokeMenuItem", { id: "toggle-scratch" });
      expect((await app.client.scratchSnapshot()).open).toBe(false);
      const afterMenu = await core.probe();
      expect(afterMenu.grid).toEqual(before.grid);
      expect(afterMenu.winches ?? 0).toBe(beforeWinches);
      expect(afterMenu.pid).toBe(before.pid);
    } finally {
      await cleanUp(
        () => app?.close(),
        () => core?.stop(),
        () => files.cleanup(),
        () => rmSync(temp, { recursive: true, force: true }),
      );
    }
  });

  test("DP-091: Scratch Cmd+V and Edit->Paste paste once, header focus disables Paste, stale async paste discarded, Search terminal scoped to Scratch focus", async () => {
    test.skip(!hc, "Requires an isolated real herdr-core (SIGO_TEST_HC).");
    test.setTimeout(90_000);

    const root = mkdtempSync("/tmp/sigo-nsh-scratch91-");
    const socket = join(root, "core", "herdr-core", "default.sock");
    let core: Awaited<ReturnType<typeof startCore>> | undefined;
    let app: NativeDesktopSession | undefined;
    try {
      core = await startCore(join(root, "core"), "scratch-paste-layout", socket, {
        probeCwd: root,
      });
      const monitor = join(root, "scratch.sock");
      const scratchProbe = () => readProbe(monitor);
      await seedSinglePaneSpace(socket);

      app = await launchNativeDesktop(join(root, "desktop"), {
        coreSocket: socket,
        env: { SIGO_HOST_DAEMON_BIN: compiledSigo(), SIGO_DISABLE_AUTO_UPDATE: "1" },
      });

      await expect
        .poll(async () => (await app!.client.layoutSnapshot()).focusedPaneId, { timeout: 20_000 })
        .toBe("probe-pane");
      await app.client.dispatchIntent({ type: "takeControl", paneId: "probe-pane" });
      const beforeMain = await core.probe();

      // Open Scratch while main layout pane stays selected.
      const scratchSnap = await app.client.scratchOpen();
      expect(scratchSnap.open).toBe(true);
      expect(scratchSnap.focusTarget).toBe("scratch-input");
      expect((await app.client.layoutSnapshot()).focusedPaneId).toBe("probe-pane");

      await expect
        .poll(() => readCoreScreen(socket, scratchSnap.terminalId), { timeout: 10_000 })
        .toMatch(/\S/u);

      // Launch real PTY probe inside Scratch terminal.
      const probePath = fileURLToPath(
        new URL("../../docs/prototypes/dual-viewer/probe.py", import.meta.url),
      );
      const args = [probePath, monitor].map((p) => "'" + p.replaceAll("'", "'\\''") + "'");
      await app.client.scratchSendInput(`exec python3 ${args.join(" ")}\r`);
      await expect
        .poll(() => scratchProbe().catch(() => undefined), { timeout: 15_000 })
        .toBeDefined();
      const scratchBase = await scratchProbe();
      const expectedScratch = (text: string) => ({
        pid: scratchBase.pid,
        keys: scratchBase.keys + Buffer.from(text).toString("hex"),
      });

      await app.client.call("test.clipboard.set", { text: "scratch_paste_witness" });
      await app.client.scratchSendInput("x");
      await expect.poll(scratchProbe).toMatchObject(expectedScratch("x"));

      // Cmd+V pastes once into Scratch PTY.
      const firstPaste = await app.client.scratchPaste();
      expect(firstPaste.status).toBe("pasted");
      await expect.poll(scratchProbe).toMatchObject(expectedScratch("xscratch_paste_witness"));
      await app.client.scratchSendInput("y");
      await expect.poll(scratchProbe).toMatchObject(expectedScratch("xscratch_paste_witnessy"));

      // Focusing Scratch header disables Paste menu and ignores paste (0 bytes).
      const headerFocus = await app.client.scratchSetFocus("scratch-header");
      expect(headerFocus.pasteMenuEnabled).toBe(false);
      const ignored = await app.client.scratchPaste();
      expect(ignored.status).toBe("ignored_disabled");
      expect(ignored.bytesSent).toBe(0);

      // Returning to Scratch input re-enables Edit -> Paste and pastes once.
      const inputFocus = await app.client.scratchSetFocus("scratch-input");
      expect(inputFocus.pasteMenuEnabled).toBe(true);
      const menuPaste = await app.client.scratchPaste();
      expect(menuPaste.status).toBe("pasted");
      const pasted = "xscratch_paste_witnessyscratch_paste_witness";
      await expect.poll(scratchProbe).toMatchObject(expectedScratch(pasted));

      // Stale async paste guard: focus moves header -> input while clipboard read is pending -> discarded!
      await app.client.scratchSetHoldPaste(true);
      const held = await app.client.scratchPaste();
      expect(held.status).toBe("held");
      await app.client.scratchSetFocus("scratch-header");
      await app.client.scratchSetFocus("scratch-input");
      const stale = await app.client.scratchFinishHeldPaste("stale_paste");
      expect(stale.status).toBe("discarded_stale");
      expect(stale.bytesSent).toBe(0);
      await app.client.scratchSetHoldPaste(false);
      await app.client.scratchSendInput("z");
      await expect.poll(scratchProbe).toMatchObject(expectedScratch(`${pasted}z`));

      // Command palette "Search terminal" enabled when Scratch focused, disables Paste while search open.
      expect((await app.client.scratchSnapshot()).searchCommandEnabled).toBe(true);
      const searchOpened = await app.client.scratchSetSearchOpen(true);
      expect(searchOpened.searchOpen).toBe(true);
      expect(searchOpened.pasteMenuEnabled).toBe(false);
      const searchClosed = await app.client.scratchSetSearchOpen(false);
      expect(searchClosed.searchOpen).toBe(false);
      expect(searchClosed.focusTarget).toBe("scratch-input");

      // When sidebar is focused, Search terminal is disabled and main pane received zero leaked keys.
      const sidebarFocus = await app.client.scratchSetFocus("sidebar");
      expect(sidebarFocus.searchCommandEnabled).toBe(false);
      expect((await core.probe()).keys).toBe(beforeMain.keys);

      // Clicking main layout pane pastes into main pane PTY while Scratch stays open and untouched!
      await app.client.scratchSetFocus("main-pane");
      await app.client.call("test.clipboard.set", { text: "scratch_paste_witness" });
      const mainPaste = await app.client.scratchPaste();
      expect(mainPaste.status).toBe("pasted");
      await expect
        .poll(async () => (await core!.probe()).keys, { timeout: 10_000 })
        .toBe(beforeMain.keys + Buffer.from("scratch_paste_witness").toString("hex"));
      expect((await app.client.scratchSnapshot()).open).toBe(true);
      expect(await scratchProbe()).toMatchObject(expectedScratch(`${pasted}z`));
    } finally {
      await cleanUp(
        () => app?.close(),
        () => core?.stop(),
        () => rmSync(root, { recursive: true, force: true }),
      );
    }
  });

  test("DP-130: first launch and Dock activate reopen center window at min(1280, w) x min(900, h) on cursor workArea", async () => {
    test.skip(!hc, "Requires an isolated real herdr-core (SIGO_TEST_HC).");
    test.setTimeout(60_000);

    const root = mkdtempSync("/tmp/sigo-nsh-placement-");
    let core: Awaited<ReturnType<typeof startCore>> | undefined;
    let app: NativeDesktopSession | undefined;
    try {
      mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
      const socket = join(root, "herdr-core", "default.sock");
      core = await startCore(join(root, "core"), "placement-probe", socket);

      app = await launchNativeDesktop(join(root, "desktop"), {
        coreSocket: socket,
        env: { SIGO_HOST_DAEMON_BIN: compiledSigo(), SIGO_DISABLE_AUTO_UPDATE: "1" },
      });

      // First launch: wait for AppKit initial placement to center on the cursor screen's workArea.
      await expect
        .poll(
          async () => {
            const snap = await app!.client.windowPlacement();
            if (!snap.visible || !snap.bounds) return false;
            const targetW = Math.min(1280, Math.floor(snap.workArea.width));
            const targetH = Math.min(900, Math.floor(snap.workArea.height));
            return snap.bounds.width === targetW && snap.bounds.height === targetH;
          },
          { timeout: 15_000 },
        )
        .toBe(true);
      const launchPlacement = await app.client.windowPlacement();
      assertCenteredPlacement(launchPlacement);

      // Close main window without quitting, then Dock activate reopen -> re-centered on cursor screen!
      const closed = await app.client.windowClose();
      expect(closed.visible).toBe(false);
      expect(closed.bounds).toBeNull();

      const reopened = await app.client.windowActivate();
      assertCenteredPlacement(reopened);
    } finally {
      await cleanUp(
        () => app?.close(),
        () => core?.stop(),
        () => rmSync(root, { recursive: true, force: true }),
      );
    }
  });
});
