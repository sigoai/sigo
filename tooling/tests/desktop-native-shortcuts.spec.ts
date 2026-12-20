import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import {
  resolveShortcutBindings,
  type ShortcutOverride,
  type ShortcutTrigger,
} from "../../packages/keymap/src/index.ts";
import { startCoreFaultProxy, type CoreFaultProxy } from "./core-fault-fixture.ts";
import { coreRpc, layoutRpc, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { waitForStablePaneGrids } from "./desktop-native-grid-fixture.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

// Native NSH Desktop shortcuts, Keyboard Settings, backup/reset, and Shortcut Diagnostic E2E suite
// (SIGO-1057, ADR-0087). Covers DP-107, DP-108, DP-109, DP-110, DP-111, DP-113, DP-114, DP-115,
// and DP-117 against real isolated `herdr-core`, real Rust `sigo` Host daemon, and packaged `Sigo.app`.

const hc = process.env.SIGO_TEST_HC;

const registeredBindingSchema = z.object({
  action: z.string(),
  keystroke: z.string(),
  when: z.string(),
  repeat: z.boolean(),
  scope: z.string(),
  label: z.string(),
});

const menuItemSchema = z.object({
  id: z.string(),
  menu: z.string(),
  title: z.string(),
  shortcutLabel: z.string(),
  displayLabel: z.string(),
  accelerator: z.string(),
  enabled: z.boolean(),
  generation: z.number(),
  targetSpaceId: z.string(),
});

const shortcutsSnapshotSchema = z.object({
  preferencesJson: z.string(),
  paletteOpen: z.boolean(),
  settingsOpen: z.boolean(),
  settingsSection: z.string(),
  scratchOpen: z.boolean(),
  newTerminalDialogOpen: z.boolean(),
  newTerminalTargetSpaceId: z.string(),
  pageZoomSteps: z.number(),
  diagnosticOpen: z.boolean(),
  diagnosticFocused: z.boolean(),
  diagnosticContext: z.string(),
  diagnosticLastChord: z.string(),
  diagnosticLastOwner: z.string(),
  diagnosticLastAction: z.string(),
  diagnosticLastExecutable: z.boolean(),
  menuGeneration: z.number(),
  menuTargetSpaceId: z.string(),
  keymapRevision: z.number(),
  menuItems: z.array(menuItemSchema),
  registeredBindings: z.array(registeredBindingSchema),
  revision: z.number(),
});

const keyDispatchOutcomeSchema = z.object({
  handledBy: z.string(),
  action: z.string(),
  keystroke: z.string(),
  consumed: z.boolean(),
  sentToPty: z.boolean(),
  snapshot: shortcutsSnapshotSchema,
});

const menuInvokeResultSchema = z.object({
  itemId: z.string(),
  outcome: z.string(),
  executed: z.boolean(),
  menuGeneration: z.number(),
  targetSpaceId: z.string(),
});

function resolveSigoBin(): string | undefined {
  try {
    const bin = compiledSigo();
    return existsSync(bin) ? bin : undefined;
  } catch {
    return undefined;
  }
}

function block(id: string, terminal: string, title?: string) {
  return {
    id,
    type: "block",
    ...(title ? { title } : {}),
    content: { terminal },
  };
}

async function getShortcutsSnapshot(session: NativeDesktopSession) {
  return shortcutsSnapshotSchema.parse(await session.client.call("shortcuts.snapshot"));
}

async function dispatchShortcutKey(session: NativeDesktopSession, params: Record<string, unknown>) {
  return keyDispatchOutcomeSchema.parse(await session.client.call("shortcuts.dispatchKey", params));
}

async function invokeMenuItem(session: NativeDesktopSession, params: Record<string, unknown>) {
  return menuInvokeResultSchema.parse(
    await session.client.call("shortcuts.invokeMenuItem", params),
  );
}

test.describe("native NSH desktop shortcuts, settings, backup, and diagnostic @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087 section 1).",
  );

  let root: string | undefined;
  let session: NativeDesktopSession | undefined;
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let proxy: CoreFaultProxy | undefined;

  test.afterEach(async () => {
    if (session) {
      await session.close();
      session = undefined;
    }
    if (proxy) {
      await proxy.stop();
      proxy = undefined;
    }
    if (core) {
      await core.stop();
      core = undefined;
    }
    if (root) {
      rmSync(root, { recursive: true, force: true });
      root = undefined;
    }
  });

  for (const firstDown of [false, true]) {
    test(`continues splitting from the new pane after splitting ${firstDown ? "down" : "right"}`, async () => {
      const sigoBin = resolveSigoBin();
      test.skip(!hc || !sigoBin, "Requires an isolated real core and compiled Sigo Host daemon.");
      if (!sigoBin) throw new Error("Missing Sigo Host daemon");
      test.setTimeout(60_000);

      root = mkdtempSync("/tmp/sigo-split-focus-");
      chmodSync(root, 0o700);
      mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
      const coreSocket = join(root, "herdr-core", "default.sock");
      core = await startCore(join(root, "core"), "split-source", coreSocket, {
        extraTerminals: ["split-neighbor"],
      });
      const [neighbor] = core.extraAddresses;
      if (!neighbor) throw new Error("Missing neighboring terminal");
      await layoutRpc(coreSocket, "doc.set", {
        version: 0,
        value: {
          spaces: [
            {
              id: "sp-splits",
              folder: root,
              tabs: [
                {
                  id: "tb-splits",
                  root: {
                    id: "split",
                    type: firstDown ? "column" : "row",
                    children: [block("neighbor", "t7"), block("source", neighbor)],
                  },
                },
              ],
            },
          ],
        },
      });

      proxy = await startCoreFaultProxy(coreSocket, join(root, "proxy.sock"));
      session = await launchNativeDesktop(root, {
        coreSocket: proxy.socketPath,
        env: { SIGO_HOST_DAEMON_BIN: sigoBin, SIGO_MANAGE_HOST_DAEMON: "1" },
      });
      const { client } = session;
      await expect.poll(async () => (await client.layoutSnapshot()).stagePanes?.length).toBe(2);
      expect((await client.layoutSnapshot()).focusedPaneId).toBe("neighbor");
      await expect
        .poll(() => client.call("test.window.clickTerminal", { paneId: "source" }))
        .toEqual({ clicked: true });
      await expect.poll(async () => (await client.layoutSnapshot()).focusedPaneId).toBe("source");
      const before = await client.layoutSnapshot();

      const split = async (shift: boolean) => {
        if (!session) throw new Error("Missing Desktop session");
        const outcome = await dispatchShortcutKey(session, {
          key: "d",
          code: "KeyD",
          meta: true,
          shift,
          focus: "terminal",
        });
        expect(outcome).toMatchObject({
          action: shift ? "split-down" : "split-right",
          consumed: true,
        });
      };
      const initialProbe = await core.probeExtra?.(0);
      if (!initialProbe) throw new Error("Missing real split-source probe");
      let firstSplit: Promise<void> | undefined;
      let waitingPaneId = "";
      const heldSplit = proxy.holdNextReply("terminal.run");
      try {
        firstSplit = split(firstDown);
        await expect.poll(async () => (await client.layoutSnapshot()).stagePanes?.length).toBe(3);
        await heldSplit.held;
        const pending = await client.layoutSnapshot();
        waitingPaneId = pending.waitingPaneId ?? "";
        expect(waitingPaneId).not.toBe("");
        expect(pending.version).toBe(before.version);
        expect(await layoutRpc(coreSocket, "doc.get")).toMatchObject({
          result: { version: before.version },
        });
        expect(pending.focusedPaneId).toBe(waitingPaneId);
        expect(pending.panes.find(({ paneId }) => paneId === waitingPaneId)?.terminalId).toBe("");
        expect(
          await client.call("test.window.keyDown", {
            windowPaneId: "source",
            expectedPaneId: "source",
            text: "z",
            keyCode: 6,
          }),
        ).toEqual({ firstResponderPaneId: "source" });
        expect((await core.probeExtra?.(0))?.keys).toBe(initialProbe.keys);
      } finally {
        heldSplit.release();
        await firstSplit;
      }
      await expect.poll(async () => (await client.layoutSnapshot()).waitingPaneId).toBe("");
      const first = await client.layoutSnapshot();
      const firstPane = first.stagePanes?.find(
        ({ paneId }) => paneId !== "neighbor" && paneId !== "source",
      );
      if (!firstPane) throw new Error("First split pane did not mount");
      expect(first.focusedPaneId).toBe(firstPane.paneId);
      expect(firstPane.paneId).toBe(waitingPaneId);
      expect((await core.probeExtra?.(0))?.pid).toBe(initialProbe.pid);
      expect((await core.probeExtra?.(0))?.keys).toBe(initialProbe.keys);

      await split(!firstDown);
      await expect.poll(async () => (await client.layoutSnapshot()).stagePanes?.length).toBe(4);
      const second = await client.layoutSnapshot();
      const secondPane = second.stagePanes?.find(
        ({ paneId }) => !first.stagePanes?.some((pane) => pane.paneId === paneId),
      );
      if (!secondPane) throw new Error("Second split pane did not mount");
      expect(second.focusedPaneId).toBe(secondPane.paneId);
      await expect
        .poll(() =>
          client.call("test.window.keyDown", {
            windowPaneId: "neighbor",
            expectedPaneId: secondPane.paneId,
            text: "z",
            keyCode: 6,
          }),
        )
        .toEqual({ firstResponderPaneId: secondPane.paneId });
      await expect
        .poll(async () => (await client.paneGridText(secondPane.paneId)).text.trimEnd())
        .toMatch(/z$/);
      await client.paneIme(secondPane.paneId, { action: "insertText", text: "你好" });
      await expect
        .poll(async () => (await client.paneGridText(secondPane.paneId)).text.trimEnd())
        .toMatch(/z你好$/);
      const firstResized = second.stagePanes?.find(({ paneId }) => paneId === firstPane.paneId);
      if (!firstResized) throw new Error("First split pane disappeared");
      if (firstDown) {
        expect(secondPane.x).toBeGreaterThanOrEqual(firstResized.x + firstResized.width);
      } else {
        expect(secondPane.y).toBeGreaterThanOrEqual(firstResized.y + firstResized.height);
      }
      expect(firstDown ? secondPane.y : secondPane.x).toBe(firstDown ? firstPane.y : firstPane.x);
      expect(second.stagePanes?.find(({ paneId }) => paneId === "neighbor")).toEqual(
        before.stagePanes?.find(({ paneId }) => paneId === "neighbor"),
      );
      const terminalId = second.panes.find(
        ({ paneId }) => paneId === secondPane.paneId,
      )?.terminalId;
      if (!terminalId) throw new Error("Missing terminal in confirmed split");
      const close = async () => {
        if (!session) throw new Error("Missing Desktop session");
        if (firstDown) {
          const result = await invokeMenuItem(session, { id: "close-pane" });
          expect(result.outcome).toBe("executed");
        } else {
          const result = await dispatchShortcutKey(session, {
            key: "w",
            code: "KeyW",
            meta: true,
            focus: "terminal",
          });
          expect(result).toMatchObject({ action: "close-pane", consumed: true });
        }
      };
      let closing: Promise<void> | undefined;
      const heldClose = proxy.holdNextReply("doc.set");
      try {
        closing = close();
        await expect
          .poll(async () => (await client.layoutSnapshot()).closingPaneId)
          .toBe(secondPane.paneId);
        await heldClose.held;
        const pending = await client.layoutSnapshot();
        expect(pending.version).toBe(second.version);
        expect(pending.stagePanes?.map(({ paneId }) => paneId)).not.toContain(secondPane.paneId);
      } finally {
        heldClose.release();
        await closing;
      }
      expect(core.get?.(terminalId).state).toBe("live");
      const reopened = await client.layoutDispatchIntent({ type: "reopenClosed" });
      const restored = reopened.panes.find((pane) => pane.terminalId === terminalId);
      if (!restored) throw new Error("Undo did not restore the running terminal");
      await client.layoutDispatchIntent({
        type: "closePane",
        paneId: restored.paneId,
        disposition: "end",
      });
      const terminals = z.object({ terminals: z.array(z.object({ address: z.string() })) });
      await expect
        .poll(async () => {
          const { result } = await coreRpc(coreSocket, "terminal.list");
          return terminals.parse(result).terminals.map(({ address }) => address);
        })
        .not.toContain(terminalId);
    });
  }

  test("DP-107, DP-108, DP-109, DP-110, DP-111: immediate rebind, held-key single New Space, unified creation shortcuts, shared sidebar action, and stale menu target rejection", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!hc, "Requires SIGO_TEST_HC for real isolated herdr-core PTY probe verification.");
    test.skip(!sigoBin, "Requires compiled Rust sigo binary.");
    test.setTimeout(150_000);

    root = mkdtempSync("/tmp/sigo-n1057-shortcuts-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "shortcut-probe", coreSocket, {
      mode: "keyboard-events",
    });

    await layoutRpc(coreSocket, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: "sp-old",
            name: "Primary Space",
            folder: root,
            tabs: [{ id: "tb-main", name: "Main", root: block("p-main", "t7", "Main") }],
          },
        ],
      },
    });

    session = await launchNativeDesktop(root, {
      coreSocket,
      env: {
        SIGO_HOST_DAEMON_BIN: sigoBin,
        SIGO_MANAGE_HOST_DAEMON: "1",
      },
    });

    await expect
      .poll(async () => (await session!.client.layoutSnapshot()).connected, { timeout: 20_000 })
      .toBe(true);
    await expect
      .poll(async () => (await session!.client.paneGridText("p-main")).text, { timeout: 20_000 })
      .toContain("KEYS[]");
    await expect
      .poll(async () => (await getShortcutsSnapshot(session!)).registeredBindings.length, {
        timeout: 20_000,
      })
      .toBeGreaterThan(10);

    // DP-110: Native sidebar shortcut (`Cmd+B`), macOS menu item, and UI toggle execute the same
    // single active action; repeat does not double-toggle; editor focus preserves `Cmd+B` bold!
    const beforeSidebar = await core.probe();
    const sidebarCollapsed = await dispatchShortcutKey(session, {
      key: "b",
      code: "KeyB",
      meta: true,
      focus: "terminal",
    });
    expect(sidebarCollapsed.action).toBe("toggle-sidebar");
    expect((await session.client.layoutSnapshot()).sidebarCollapsed).toBe(true);

    // Held/repeated `Cmd+B` must be ignored (`repeat: false`).
    const repeatedSidebar = await dispatchShortcutKey(session, {
      key: "b",
      code: "KeyB",
      meta: true,
      repeat: true,
      focus: "terminal",
    });
    expect(repeatedSidebar.handledBy).toBe("keymap-repeat-ignored");
    expect((await session.client.layoutSnapshot()).sidebarCollapsed).toBe(true);
    expect((await core.probe()).keys).toBe(beforeSidebar.keys);

    // Wait for TSX bootstrap to update native menu title to `Expand sidebar  ⌘B`.
    await expect
      .poll(
        async () =>
          (await getShortcutsSnapshot(session!)).menuItems.find((m) => m.id === "toggle-sidebar")
            ?.displayLabel,
        { timeout: 10_000 },
      )
      .toBe("Expand sidebar  ⌘B");

    // Editor focus (`webviewEditor` / TipTap) keeps `Cmd+B` for bold (`when: "notEditing"`).
    const editorCmdB = await dispatchShortcutKey(session, {
      key: "b",
      code: "KeyB",
      meta: true,
      focus: "webviewEditor",
    });
    expect(editorCmdB.handledBy).toBe("editor");
    expect(editorCmdB.consumed).toBe(false);
    expect((await session.client.layoutSnapshot()).sidebarCollapsed).toBe(true);

    // Clicking live native menu item expands sidebar back; stale handle is rejected.
    const liveMenuSnap = await getShortcutsSnapshot(session);
    const staleGen = liveMenuSnap.menuGeneration;
    const expandedMenu = await invokeMenuItem(session, {
      id: "toggle-sidebar",
      expectedGeneration: staleGen,
    });
    expect(expandedMenu.outcome).toBe("executed");
    expect((await session.client.layoutSnapshot()).sidebarCollapsed).toBe(false);

    await expect
      .poll(async () => (await getShortcutsSnapshot(session!)).menuGeneration, { timeout: 10_000 })
      .toBeGreaterThan(staleGen);
    const staleToggle = await invokeMenuItem(session, {
      id: "toggle-sidebar",
      expectedGeneration: staleGen,
    });
    expect(staleToggle.outcome).toBe("stale");
    expect(staleToggle.executed).toBe(false);
    expect((await session.client.layoutSnapshot()).sidebarCollapsed).toBe(false);

    // DP-109: `Cmd+T` (New tab), `Cmd+D` (Split right), `Shift+Cmd+D` (Split down), and
    // `Shift+Cmd+Enter` (Zoom pane) route through the unified workbench creation flow.
    const tabsBefore = (await session.client.layoutSnapshot()).tabs.length;
    await dispatchShortcutKey(session, { key: "t", code: "KeyT", meta: true, focus: "terminal" });
    await expect
      .poll(async () => (await session!.client.layoutSnapshot()).tabs.length, { timeout: 15_000 })
      .toBe(tabsBefore + 1);

    await session.client.layoutDispatchIntent({ type: "selectTab", tabId: "tb-main" });
    await dispatchShortcutKey(session, { key: "d", code: "KeyD", meta: true, focus: "terminal" });
    await expect
      .poll(async () => (await session!.client.layoutSnapshot()).panes.length, { timeout: 15_000 })
      .toBe(2);

    await dispatchShortcutKey(session, {
      key: "Enter",
      code: "Enter",
      meta: true,
      shift: true,
      focus: "terminal",
    });
    expect((await session.client.layoutSnapshot()).zoomedPaneId).not.toBe("");
    await dispatchShortcutKey(session, {
      key: "Enter",
      code: "Enter",
      meta: true,
      shift: true,
      focus: "terminal",
    });
    expect((await session.client.layoutSnapshot()).zoomedPaneId).toBe("");

    await dispatchShortcutKey(session, {
      key: "d",
      code: "KeyD",
      meta: true,
      shift: true,
      focus: "terminal",
    });
    await expect
      .poll(async () => (await session!.client.layoutSnapshot()).panes.length, { timeout: 15_000 })
      .toBe(3);

    // DP-108 & DP-111: Capture `new-terminal` handle for `sp-old`, then trigger held/repeated
    // `Cmd+N` (New Space): creates ONLY ONE new Space (`sp-new`), bumps menu generation, and
    // rejects the stale `new-terminal` handle from `sp-old` while fresh handle targets new Space!
    const beforeSpaceSnap = await getShortcutsSnapshot(session);
    const oldSpaceId = (await session.client.layoutSnapshot()).activeSpaceId;
    const oldMenuGen = beforeSpaceSnap.menuGeneration;
    const spacesBefore = (await session.client.layoutSnapshot()).spaces.length;

    await dispatchShortcutKey(session, { key: "n", code: "KeyN", meta: true, focus: "terminal" });
    const repeatNewSpace = await dispatchShortcutKey(session, {
      key: "n",
      code: "KeyN",
      meta: true,
      repeat: true,
      focus: "terminal",
    });
    expect(repeatNewSpace.handledBy).toBe("keymap-repeat-ignored");
    await expect
      .poll(async () => (await session!.client.layoutSnapshot()).spaces.length, { timeout: 15_000 })
      .toBe(spacesBefore + 1);

    const afterSpaceLayout = await session.client.layoutSnapshot();
    expect(afterSpaceLayout.activeSpaceId).not.toBe(oldSpaceId);
    await expect
      .poll(async () => (await getShortcutsSnapshot(session!)).menuGeneration, { timeout: 10_000 })
      .toBeGreaterThan(oldMenuGen);

    const staleNewTerminal = await invokeMenuItem(session, {
      id: "new-terminal",
      expectedGeneration: oldMenuGen,
      expectedSpaceId: oldSpaceId,
    });
    expect(staleNewTerminal.outcome).toBe("stale");
    expect((await getShortcutsSnapshot(session)).newTerminalDialogOpen).toBe(false);

    const freshMenuGen = (await getShortcutsSnapshot(session)).menuGeneration;
    const freshNewTerminal = await invokeMenuItem(session, {
      id: "new-terminal",
      expectedGeneration: freshMenuGen,
      expectedSpaceId: afterSpaceLayout.activeSpaceId,
    });
    expect(freshNewTerminal.outcome).toBe("executed");
    const withDialog = await getShortcutsSnapshot(session);
    expect(withDialog.newTerminalDialogOpen).toBe(true);
    expect(withDialog.newTerminalTargetSpaceId).toBe(afterSpaceLayout.activeSpaceId);
    await session.client.call("shortcuts.closeNewTerminalDialog");

    // DP-107: Rebinding `toggle-scratch` to `Ctrl+Shift+Y` takes effect immediately across native
    // menus and keymaps without resizing the main pane PTY (`grid` and `winches` unchanged).
    await session.client.layoutDispatchIntent({ type: "selectSpace", spaceId: "sp-old" });
    const mainPane = [{ paneId: "p-main", probe: core.probe }];
    const [probeBeforeScratch] = await waitForStablePaneGrids(session.client, mainPane);
    const revBeforeScratch = (await getShortcutsSnapshot(session)).keymapRevision;
    await session.client.call("shortcuts.savePreferences", {
      preferences: {
        version: 3,
        host: "desktop",
        platform: "macos",
        autoCopy: false,
        bindings: [
          {
            action: "toggle-scratch",
            scope: "terminal",
            kind: "bind",
            trigger: { kind: "character", key: "y", modifiers: ["Control", "Shift"] },
          },
        ],
      },
    });
    await expect
      .poll(async () => (await getShortcutsSnapshot(session!)).keymapRevision, { timeout: 10_000 })
      .toBeGreaterThan(revBeforeScratch);
    await expect
      .poll(
        async () =>
          (await getShortcutsSnapshot(session!)).menuItems.find((m) => m.id === "toggle-scratch")
            ?.displayLabel,
        { timeout: 10_000 },
      )
      .toBe("Toggle Scratch  ⌃⇧Y");

    // Old default `Cmd+J` no longer toggles Scratch.
    await dispatchShortcutKey(session, { key: "j", code: "KeyJ", meta: true, focus: "workbench" });
    expect((await getShortcutsSnapshot(session)).scratchOpen).toBe(false);

    // Rebound `Ctrl+Shift+Y` toggles Scratch on and off without disturbing main PTY grid/winches.
    const scratchOn = await dispatchShortcutKey(session, {
      key: "y",
      code: "KeyY",
      ctrl: true,
      shift: true,
      focus: "terminal",
    });
    expect(scratchOn.action).toBe("toggle-scratch");
    expect(scratchOn.snapshot.scratchOpen).toBe(true);
    const [probeWhileScratch] = await waitForStablePaneGrids(session.client, mainPane);
    expect(probeWhileScratch!.grid).toEqual(probeBeforeScratch!.grid);
    expect(probeWhileScratch!.winches ?? 0).toBe(probeBeforeScratch!.winches ?? 0);

    const scratchOff = await dispatchShortcutKey(session, {
      key: "y",
      code: "KeyY",
      ctrl: true,
      shift: true,
      focus: "terminal",
    });
    expect(scratchOff.snapshot.scratchOpen).toBe(false);
    const [probeAfterScratch] = await waitForStablePaneGrids(session.client, mainPane);
    expect(probeAfterScratch!.grid).toEqual(probeBeforeScratch!.grid);
    expect(probeAfterScratch!.winches ?? 0).toBe(probeBeforeScratch!.winches ?? 0);
  });

  test("DP-113, DP-114, DP-115, DP-117: 0600 backup persistence across restart, reset menu sync, terminal pass-through PTY bytes, cross-scope confirmation, and diagnostic capture", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!hc, "Requires SIGO_TEST_HC for real isolated herdr-core PTY probe verification.");
    test.skip(!sigoBin, "Requires compiled Rust sigo binary.");
    test.setTimeout(180_000);

    root = mkdtempSync("/tmp/sigo-n1057-backup-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "binding-probe", coreSocket, {
      mode: "keyboard-events",
    });

    await layoutRpc(coreSocket, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: "sp-bind",
            name: "Bind Space",
            folder: root,
            tabs: [{ id: "tb-bind", name: "Main", root: block("p-bind", "t7", "Bind") }],
          },
        ],
      },
    });

    const launchOpts = {
      coreSocket,
      env: {
        SIGO_HOST_DAEMON_BIN: sigoBin,
        SIGO_MANAGE_HOST_DAEMON: "1",
      },
    };
    session = await launchNativeDesktop(root, launchOpts);

    await expect
      .poll(async () => (await session!.client.layoutSnapshot()).connected, { timeout: 20_000 })
      .toBe(true);
    await expect
      .poll(async () => (await session!.client.paneGridText("p-bind")).text, { timeout: 20_000 })
      .toContain("KEYS[]");
    await expect
      .poll(async () => (await getShortcutsSnapshot(session!)).registeredBindings.length, {
        timeout: 20_000,
      })
      .toBeGreaterThan(10);

    // DP-113: Import confirmed backup (`autoCopy: true`, `toggle-sidebar` -> `Ctrl+Shift+KeyY`),
    // verify `0600` file permissions, restart the app, and confirm binding persists!
    const backup = {
      version: 3,
      host: "desktop",
      platform: "macos",
      autoCopy: true,
      bindings: [
        {
          action: "toggle-sidebar",
          scope: "terminal",
          kind: "bind",
          trigger: { kind: "physical", code: "KeyY", modifiers: ["Control", "Shift"] },
        },
      ],
    };
    await session.client.call("shortcuts.savePreferences", { preferences: backup });
    const prefsPath = join(root, "data", "keyboard-preferences.json");
    expect(existsSync(prefsPath)).toBe(true);
    expect(statSync(prefsPath).mode & 0o777).toBe(0o600);

    await session.close();
    session = undefined;

    // Relaunch against the same isolated data dir and isolated core.
    session = await launchNativeDesktop(root, launchOpts);
    await expect
      .poll(async () => (await session!.client.layoutSnapshot()).connected, { timeout: 20_000 })
      .toBe(true);
    await expect
      .poll(async () => (await session!.client.paneGridText("p-bind")).text, { timeout: 20_000 })
      .toContain("KEYS[]");
    await expect
      .poll(
        async () =>
          (await getShortcutsSnapshot(session!)).menuItems.find((m) => m.id === "toggle-sidebar")
            ?.displayLabel,
        { timeout: 20_000 },
      )
      .toBe("Collapse sidebar  ⌃⇧KeyY");

    // DP-114: Rebound `Ctrl+Shift+Y` toggles sidebar (zero bytes sent to PTY), while old `Cmd+B`
    // passes straight through canonical `sigo-vt::KeyEncoder` into the real enhanced PTY!
    const beforeKeys = (await core.probe()).keys;
    const toggleViaNew = await dispatchShortcutKey(session, {
      key: "y",
      code: "KeyY",
      ctrl: true,
      shift: true,
      focus: "terminal",
      paneId: "p-bind",
    });
    expect(toggleViaNew.action).toBe("toggle-sidebar");
    expect(toggleViaNew.sentToPty).toBe(false);
    expect((await session.client.layoutSnapshot()).sidebarCollapsed).toBe(true);
    expect((await core.probe()).keys).toBe(beforeKeys);

    const oldCmdB = await dispatchShortcutKey(session, {
      key: "b",
      code: "KeyB",
      meta: true,
      focus: "terminal",
      paneId: "p-bind",
    });
    expect(oldCmdB.handledBy).toBe("terminal");
    expect(oldCmdB.sentToPty).toBe(true);
    const expectedOldKeyHex = Buffer.from("\x1b[98;9u\x1b[98;9:3u").toString("hex");
    await expect
      .poll(async () => (await core!.probe()).keys, { timeout: 10_000 })
      .toBe(beforeKeys + expectedOldKeyHex);

    // DP-114 (part 2): Pass `toggle-sidebar` to terminal -> menu drops shortcut label and
    // `Ctrl+Shift+Y` now delivers Kitty keyboard escape bytes straight to the real enhanced PTY!
    const afterOldKey = (await core.probe()).keys;
    await session.client.call("shortcuts.savePreferences", {
      preferences: {
        version: 3,
        host: "desktop",
        platform: "macos",
        autoCopy: true,
        bindings: [
          {
            action: "toggle-sidebar",
            scope: "terminal",
            kind: "terminal",
            triggers: [{ kind: "physical", code: "KeyY", modifiers: ["Control", "Shift"] }],
          },
        ],
      },
    });
    await expect
      .poll(
        async () =>
          (await getShortcutsSnapshot(session!)).menuItems.find((m) => m.id === "toggle-sidebar")
            ?.displayLabel,
        { timeout: 10_000 },
      )
      .toBe("Expand sidebar");

    const releasedKey = await dispatchShortcutKey(session, {
      key: "y",
      code: "KeyY",
      ctrl: true,
      shift: true,
      focus: "terminal",
      paneId: "p-bind",
    });
    expect(releasedKey.handledBy).toBe("terminal");
    expect(releasedKey.sentToPty).toBe(true);
    const expectedReleasedHex = Buffer.from("\x1b[121;6u\x1b[121;6:3u").toString("hex");
    await expect
      .poll(async () => (await core!.probe()).keys, { timeout: 10_000 })
      .toBe(afterOldKey + expectedReleasedHex);

    // DP-115: Cross-scope pass-to-terminal detects conflict with `command-palette` sharing `F8`
    // across `workbench`/`terminal`, requiring confirmation to unbind `command-palette`.
    const f8Trigger: ShortcutTrigger = { kind: "named", key: "F8", modifiers: [] };
    const crossScopeBeforeConfirm: ShortcutOverride[] = [
      { action: "toggle-sidebar", scope: "terminal", kind: "terminal", triggers: [f8Trigger] },
      {
        action: "command-palette",
        scope: "terminal",
        kind: "bind",
        trigger: f8Trigger,
        allowProgramInput: true,
      },
    ];
    const crossScopeCheck = resolveShortcutBindings(
      { host: "desktop", platform: "macos" },
      ["toggle-sidebar", "command-palette"],
      crossScopeBeforeConfirm,
    );
    expect(crossScopeCheck.issues.get("command-palette")).toEqual({
      reason: "conflict",
      conflicts: ["toggle-sidebar"],
    });
    // Confirming pass-to-terminal unbinds `command-palette` and persists cleanly.
    await session.client.call("shortcuts.savePreferences", {
      preferences: {
        version: 3,
        host: "desktop",
        platform: "macos",
        autoCopy: true,
        bindings: [
          { action: "toggle-sidebar", scope: "terminal", kind: "terminal", triggers: [f8Trigger] },
          { action: "command-palette", scope: "terminal", kind: "unbound" },
        ],
      },
    });
    await expect
      .poll(
        async () =>
          (await getShortcutsSnapshot(session!)).menuItems.find((m) => m.id === "command-palette")
            ?.shortcutLabel,
        { timeout: 10_000 },
      )
      .toBe("");

    // DP-113 (part 2): Full `Restore defaults` resets `autoCopy: false`, `bindings: []`, and
    // resynchronizes native menus back to default macOS chords (`⌘B`, `⌘K`).
    await session.client.call("shortcuts.resetAll");
    await expect
      .poll(
        async () => {
          const s = await getShortcutsSnapshot(session!);
          return {
            sidebar: s.menuItems.find((m) => m.id === "toggle-sidebar")?.shortcutLabel,
            palette: s.menuItems.find((m) => m.id === "command-palette")?.shortcutLabel,
            prefs: JSON.parse(s.preferencesJson),
          };
        },
        { timeout: 10_000 },
      )
      .toEqual({
        sidebar: "⌘B",
        palette: "⌘K",
        prefs: {
          version: 3,
          host: "desktop",
          platform: "macos",
          autoCopy: false,
          bindings: [],
        },
      });

    // DP-117: Shortcut Diagnostic records `Shift+Escape`, `Ctrl+Tab`, and `Cmd+=` without zooming
    // or navigating; blurring clears result; leaving focus executes `Cmd+=` zoom exactly once!
    await session.client.call("shortcuts.syncDiagnosticState", {
      open: true,
      focused: true,
      context: "terminal-input",
    });
    const diagExit = await dispatchShortcutKey(session, {
      key: "Escape",
      code: "Escape",
      shift: true,
      focus: "diagnostic",
    });
    expect(diagExit.handledBy).toBe("diagnostic");
    expect(diagExit.snapshot.diagnosticLastAction).toBe("Back to output area");
    expect(diagExit.snapshot.pageZoomSteps).toBe(0);

    await session.client.call("shortcuts.syncDiagnosticState", {
      open: true,
      focused: true,
      context: "workbench",
    });
    const diagZoom = await dispatchShortcutKey(session, {
      key: "=",
      code: "Equal",
      meta: true,
      focus: "diagnostic",
    });
    expect(diagZoom.handledBy).toBe("diagnostic");
    expect(diagZoom.snapshot.diagnosticLastOwner).toBe("host");
    expect(diagZoom.snapshot.diagnosticLastAction).toBe("Handled by host");
    expect(diagZoom.snapshot.pageZoomSteps).toBe(0);

    // Blur clears diagnostic result immediately; subsequent `Cmd+=` outside diagnostic zooms once.
    const blurredDiag = shortcutsSnapshotSchema.parse(
      await session.client.call("shortcuts.syncDiagnosticState", {
        open: true,
        focused: false,
        context: "workbench",
      }),
    );
    expect(blurredDiag.diagnosticLastChord).toBe("");

    const zoomedOnce = await dispatchShortcutKey(session, {
      key: "=",
      code: "Equal",
      meta: true,
      focus: "settings",
    });
    expect(zoomedOnce.handledBy).toBe("host");
    expect(zoomedOnce.action).toBe("page-zoom");
    expect(zoomedOnce.snapshot.pageZoomSteps).toBe(1);
  });
});
