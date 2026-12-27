import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { coreRpc, layoutRpc, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { clickView, expectCopied, expectViewVisible, typeInto } from "./desktop-native-ui.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

// Native NSH Desktop Command palette E2E parity suite (SIGO-1057, ADR-0087).
// Covers DP-104, DP-105, DP-106, and DP-116 against real isolated `herdr-core`,
// real Rust `sigo` Host daemon, and the packaged NSH `Sigo.app`.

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
  preferences: z.object({
    version: z.literal(3),
    host: z.literal("desktop"),
    platform: z.string(),
    autoCopy: z.boolean(),
    bindings: z.array(z.unknown()),
  }),
  palette: z.object({ open: z.boolean(), actionsOpen: z.boolean() }),
  paletteInitialScope: z.string(),
  paletteQuery: z.string(),
  paletteScopeStack: z.array(z.string()),
  paletteSelectedId: z.string(),
  paletteQuickSwitchPhase: z.string(),
  paletteRestorePaneId: z.string(),
  dialogs: z.object({
    settingsOpen: z.boolean(),
    scratchOpen: z.boolean(),
    newTerminalDialogOpen: z.boolean(),
  }),
  settingsSection: z.string(),
  menuGeneration: z.number(),
  keymapRevision: z.number(),
  menuItems: z.array(menuItemSchema),
  registeredBindings: z.array(registeredBindingSchema),
});

const keyDispatchOutcomeSchema = z.object({
  handledBy: z.string(),
  action: z.string(),
  keystroke: z.string(),
  consumed: z.boolean(),
  sentToPty: z.boolean(),
  snapshot: shortcutsSnapshotSchema,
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

test.describe("native NSH desktop Command palette @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087 section 1).",
  );

  let root: string | undefined;
  let session: NativeDesktopSession | undefined;
  let core: Awaited<ReturnType<typeof startCore>> | undefined;

  test.afterEach(async () => {
    if (session) {
      await session.close();
      session = undefined;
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

  test("DP-104, DP-106: platform shortcut opens palette, Tab drills into Space tabs with Select-tab shortcuts, Esc steps back and restores terminal focus", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!hc, "Requires SIGO_TEST_HC for real isolated herdr-core PTY probe verification.");
    test.skip(!sigoBin, "Requires compiled Rust sigo binary.");
    test.setTimeout(150_000);

    root = mkdtempSync("/tmp/sigo-n1057-palette-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "palette-main", coreSocket, {
      extraTerminals: ["palette-web"],
    });
    const webAddr = core.extraAddresses[0];
    expect(webAddr).toBeDefined();

    const layoutRes = await layoutRpc(coreSocket, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: "sp-sigo",
            name: "sigo",
            folder: root,
            tabs: [
              {
                id: "tb-main",
                name: "main",
                root: {
                  id: "r-main",
                  type: "row",
                  children: [block("p-main", "t7", "Main Agent")],
                },
              },
              {
                id: "tb-web",
                name: "web",
                root: {
                  id: "r-web",
                  type: "row",
                  children: [block("p-web", webAddr!, "Web Server")],
                },
              },
            ],
          },
        ],
      },
    });
    expect(layoutRes.result).toEqual({ version: 1 });

    session = await launchNativeDesktop(root, {
      coreSocket,
      daemon: true,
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

    // Verify ADR-0087 Gate 4 editor-key exclusion & generated @sigo/keymap bindings on live NSH app.
    const initialShortcuts = await getShortcutsSnapshot(session);
    const sidebarBinding = initialShortcuts.registeredBindings.find(
      (b) => b.action === "toggle-sidebar",
    );
    expect(sidebarBinding).toMatchObject({
      keystroke: "cmd+b",
      when: "notEditing",
      repeat: false,
    });
    for (const [action, keystroke] of [
      ["command-palette", "cmd+k"],
      ["search-spaces", "cmd+p"],
      ["search-commands", "shift+cmd+p"],
      ["new-space", "cmd+n"],
      ["new-tab", "cmd+t"],
      ["split-right", "cmd+d"],
      ["split-down", "shift+cmd+d"],
      ["select-tab-1", "cmd+1"],
      ["select-tab-2", "cmd+2"],
    ] as const) {
      expect(
        initialShortcuts.registeredBindings.find((b) => b.action === action),
        `${action} must be bound from @sigo/keymap`,
      ).toMatchObject({
        keystroke,
        when: "always",
        repeat: false,
      });
    }

    // DP-106: Shift+Cmd+P opens Commands Scope; Esc steps back to root, second Esc closes.
    const openCommands = await dispatchShortcutKey(session, {
      key: "p",
      code: "KeyP",
      meta: true,
      shift: true,
      focus: "terminal",
    });
    expect(openCommands.action).toBe("search-commands");
    expect(openCommands.snapshot.palette.open).toBe(true);
    expect(openCommands.snapshot.paletteScopeStack).toEqual(["commands"]);

    const popCommands = await dispatchShortcutKey(session, {
      key: "Escape",
      code: "Escape",
      focus: "paletteSearch",
    });
    expect(popCommands.action).toBe("pop-scope");
    expect(popCommands.snapshot.palette.open).toBe(true);
    expect(popCommands.snapshot.paletteScopeStack).toEqual([]);

    const closeCommands = await dispatchShortcutKey(session, {
      key: "Escape",
      code: "Escape",
      focus: "paletteSearch",
    });
    expect(closeCommands.action).toBe("close-palette");
    expect(closeCommands.snapshot.palette.open).toBe(false);

    // DP-106: Cmd+K opens native palette from focused terminal; Cmd+K inside palette toggles
    // Actions panel (never closes palette); Esc closes Actions, then closes palette & restores focus.
    const openRoot = await dispatchShortcutKey(session, {
      key: "k",
      code: "KeyK",
      meta: true,
      focus: "terminal",
    });
    expect(openRoot.action).toBe("command-palette");
    expect(openRoot.snapshot.palette.open).toBe(true);
    expect(openRoot.snapshot.paletteRestorePaneId).toBe("p-main");

    const openActions = await dispatchShortcutKey(session, {
      key: "k",
      code: "KeyK",
      meta: true,
      focus: "paletteSearch",
    });
    expect(openActions.snapshot.palette.open).toBe(true);
    expect(openActions.snapshot.palette.actionsOpen).toBe(true);

    const closeActions = await dispatchShortcutKey(session, {
      key: "Escape",
      code: "Escape",
      focus: "paletteSearch",
    });
    expect(closeActions.action).toBe("close-actions");
    expect(closeActions.snapshot.palette.open).toBe(true);
    expect(closeActions.snapshot.palette.actionsOpen).toBe(false);

    // DP-104: Tab on the current Space drills inside (`inside:sp-sigo`) showing its tabs with
    // Select-tab shortcuts (`⌘1`, `⌘2`), and Esc steps back cleanly.
    const drillIn = await dispatchShortcutKey(session, {
      key: "Tab",
      code: "Tab",
      focus: "paletteSearch",
    });
    expect(drillIn.action).toBe("push-scope");
    expect(drillIn.snapshot.paletteScopeStack).toEqual(["inside:sp-sigo"]);
    expect(drillIn.snapshot.paletteSelectedId).toBe("tb-main");
    expect(
      initialShortcuts.registeredBindings.find((b) => b.action === "select-tab-1")?.label,
    ).toBe("⌘1");
    expect(
      initialShortcuts.registeredBindings.find((b) => b.action === "select-tab-2")?.label,
    ).toBe("⌘2");

    const stepBack = await dispatchShortcutKey(session, {
      key: "Escape",
      code: "Escape",
      focus: "paletteSearch",
    });
    expect(stepBack.action).toBe("pop-scope");
    expect(stepBack.snapshot.palette.open).toBe(true);
    expect(stepBack.snapshot.paletteScopeStack).toEqual([]);

    const closed = await dispatchShortcutKey(session, {
      key: "Escape",
      code: "Escape",
      focus: "paletteSearch",
    });
    expect(closed.action).toBe("close-palette");
    expect(closed.snapshot.palette.open).toBe(false);
    expect(closed.snapshot.paletteRestorePaneId).toBe("p-main");

    // Prove restored terminal focus delivers real bytes to the isolated herdr-core PTY probe.
    await session.client.dispatchIntent({
      type: "sendPaneInput",
      paneId: "p-main",
      text: "z",
    });
    await expect.poll(async () => (await core!.probe()).keys, { timeout: 10_000 }).toBe("7a");
  });

  test("DP-105, DP-116: Cmd+P Spaces quick-switch commits only on Cmd release, cancels on Esc/blur/IME, and Ctrl+J rebind never steals palette search navigation", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!hc, "Requires SIGO_TEST_HC for real isolated herdr-core PTY probe verification.");
    test.skip(!sigoBin, "Requires compiled Rust sigo binary.");
    test.setTimeout(150_000);

    root = mkdtempSync("/tmp/sigo-n1057-spaces-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "alpha-shell", coreSocket, {
      extraTerminals: ["beta-shell", "gamma-shell"],
    });
    const betaAddr = core.extraAddresses[0];
    const gammaAddr = core.extraAddresses[1];
    expect(betaAddr).toBeDefined();
    expect(gammaAddr).toBeDefined();

    await layoutRpc(coreSocket, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: "sp-alpha",
            name: "Alpha Space",
            folder: root,
            tabs: [{ id: "tb-a", name: "Main", root: block("p-a", "t7", "Alpha") }],
          },
          {
            id: "sp-beta",
            name: "Beta Space",
            folder: root,
            tabs: [{ id: "tb-b", name: "Main", root: block("p-b", betaAddr!, "Beta") }],
          },
          {
            id: "sp-gamma",
            name: "Gamma Space",
            folder: root,
            tabs: [{ id: "tb-g", name: "Main", root: block("p-g", gammaAddr!, "Gamma") }],
          },
        ],
      },
    });

    session = await launchNativeDesktop(root, {
      coreSocket,
      daemon: true,
    });

    await expect
      .poll(async () => (await session!.client.layoutSnapshot()).connected, { timeout: 20_000 })
      .toBe(true);
    await expect
      .poll(async () => (await getShortcutsSnapshot(session!)).registeredBindings.length, {
        timeout: 20_000,
      })
      .toBeGreaterThan(10);

    // Establish visit history: Gamma -> Beta -> Alpha (so previous Space is Beta).
    for (const spaceId of ["sp-gamma", "sp-beta", "sp-alpha"]) {
      await session.client.layoutDispatchIntent({ type: "selectSpace", spaceId });
      await session.client.call("shortcuts.recordSpaceVisit", { spaceId });
    }
    expect((await session.client.layoutSnapshot()).activeSpaceId).toBe("sp-alpha");

    // Verify native menu shows Search Spaces as display-only (`Search Spaces  ⌘P`, no native accelerator).
    const snap = await getShortcutsSnapshot(session);
    const spacesMenuItem = snap.menuItems.find((item) => item.id === "search-spaces");
    expect(spacesMenuItem).toMatchObject({
      displayLabel: "Search Spaces  ⌘P",
      accelerator: "",
    });

    // DP-105 (1): First Cmd+P opens Spaces Scope preselecting previous Space (`sp-beta`);
    // releasing Cmd keeps it open without switching; Enter switches to `sp-beta`.
    const openSpaces = await dispatchShortcutKey(session, {
      key: "p",
      code: "KeyP",
      meta: true,
      focus: "terminal",
    });
    expect(openSpaces.snapshot.palette.open).toBe(true);
    expect(openSpaces.snapshot.paletteScopeStack).toEqual(["spaces"]);
    expect(openSpaces.snapshot.paletteSelectedId).toBe("sp-beta");
    expect(openSpaces.snapshot.paletteQuickSwitchPhase).toBe("held");

    const releaseFirst = await dispatchShortcutKey(session, {
      phase: "keyUp",
      key: "Meta",
      code: "MetaLeft",
      focus: "paletteSearch",
    });
    expect(releaseFirst.snapshot.palette.open).toBe(true);
    expect(releaseFirst.snapshot.paletteQuickSwitchPhase).toBe("open");
    expect((await session.client.layoutSnapshot()).activeSpaceId).toBe("sp-alpha");

    const commitEnter = await dispatchShortcutKey(session, {
      key: "Enter",
      code: "Enter",
      focus: "paletteSearch",
    });
    expect(commitEnter.snapshot.palette.open).toBe(false);
    expect((await session.client.layoutSnapshot()).activeSpaceId).toBe("sp-beta");

    // Cmd+P then Enter alternates straight back to `sp-alpha`.
    const openBack = await dispatchShortcutKey(session, {
      key: "p",
      code: "KeyP",
      meta: true,
      focus: "terminal",
    });
    expect(openBack.snapshot.paletteSelectedId).toBe("sp-alpha");
    await dispatchShortcutKey(session, { key: "Enter", code: "Enter", focus: "paletteSearch" });
    expect((await session.client.layoutSnapshot()).activeSpaceId).toBe("sp-alpha");

    // DP-105 (2): Key repeat NEVER arms quick-switch; releasing Cmd keeps Scope open.
    await dispatchShortcutKey(session, { key: "p", code: "KeyP", meta: true, focus: "terminal" });
    const repeated = await dispatchShortcutKey(session, {
      key: "p",
      code: "KeyP",
      meta: true,
      repeat: true,
      focus: "paletteSearch",
    });
    expect(repeated.snapshot.paletteQuickSwitchPhase).toBe("held");
    expect(repeated.snapshot.paletteSelectedId).toBe("sp-beta");
    const releasedAfterRepeat = await dispatchShortcutKey(session, {
      phase: "keyUp",
      key: "Meta",
      code: "MetaLeft",
      focus: "paletteSearch",
    });
    expect(releasedAfterRepeat.snapshot.palette.open).toBe(true);
    expect(releasedAfterRepeat.snapshot.paletteQuickSwitchPhase).toBe("open");
    expect((await session.client.layoutSnapshot()).activeSpaceId).toBe("sp-alpha");

    // DP-105 (3): Distinct second Cmd+P arms quick-switch (`switching`) and advances to `sp-gamma`;
    // releasing Cmd commits `sp-gamma`.
    const armed = await dispatchShortcutKey(session, {
      key: "p",
      code: "KeyP",
      meta: true,
      repeat: false,
      focus: "paletteSearch",
    });
    expect(armed.snapshot.paletteQuickSwitchPhase).toBe("switching");
    expect(armed.snapshot.paletteSelectedId).toBe("sp-gamma");
    const committed = await dispatchShortcutKey(session, {
      phase: "keyUp",
      key: "Meta",
      code: "MetaLeft",
      focus: "paletteSearch",
    });
    expect(committed.action).toBe("commit-space");
    expect(committed.snapshot.palette.open).toBe(false);
    expect((await session.client.layoutSnapshot()).activeSpaceId).toBe("sp-gamma");

    // DP-105 (4): Esc cancels armed quick-switch; later Meta release opens nothing.
    await dispatchShortcutKey(session, { key: "p", code: "KeyP", meta: true, focus: "terminal" });
    await dispatchShortcutKey(session, {
      key: "p",
      code: "KeyP",
      meta: true,
      focus: "paletteSearch",
    });
    const escCanceled = await dispatchShortcutKey(session, {
      key: "Escape",
      code: "Escape",
      meta: true,
      focus: "paletteSearch",
    });
    expect(escCanceled.snapshot.palette.open).toBe(false);
    await dispatchShortcutKey(session, {
      phase: "keyUp",
      key: "Meta",
      code: "MetaLeft",
      focus: "workbench",
    });
    expect((await session.client.layoutSnapshot()).activeSpaceId).toBe("sp-gamma");

    // DP-105 (5): Window blur and IME composition cancel quick-switch without committing.
    await dispatchShortcutKey(session, { key: "p", code: "KeyP", meta: true, focus: "terminal" });
    await dispatchShortcutKey(session, {
      key: "p",
      code: "KeyP",
      meta: true,
      focus: "paletteSearch",
    });
    const blurred = shortcutsSnapshotSchema.parse(
      await session.client.call("shortcuts.windowBlur"),
    );
    expect(blurred.paletteQuickSwitchPhase).toBe("open");
    await dispatchShortcutKey(session, {
      phase: "keyUp",
      key: "Meta",
      code: "MetaLeft",
      focus: "paletteSearch",
    });
    expect((await session.client.layoutSnapshot()).activeSpaceId).toBe("sp-gamma");

    const reArmed = await dispatchShortcutKey(session, {
      key: "p",
      code: "KeyP",
      meta: true,
      focus: "paletteSearch",
    });
    expect(reArmed.snapshot.paletteQuickSwitchPhase).toBe("switching");
    const imeCanceled = await dispatchShortcutKey(session, {
      key: "Process",
      code: "KeyA",
      composing: true,
      focus: "paletteSearch",
    });
    expect(imeCanceled.handledBy).toBe("ime");
    expect(imeCanceled.snapshot.paletteQuickSwitchPhase).toBe("open");
    await session.client.call("shortcuts.closePalette");

    // DP-116: Rebind `command-palette` to `Ctrl+J`; inside palette search input, `Ctrl+J` moves
    // selection to the next item without stealing or closing the palette.
    const prevKeymapRev = (await getShortcutsSnapshot(session)).keymapRevision;
    await session.client.call("shortcuts.savePreferences", {
      preferences: {
        version: 3,
        host: "desktop",
        platform: "macos",
        autoCopy: false,
        bindings: [
          {
            action: "command-palette",
            scope: "workbench",
            kind: "bind",
            trigger: { kind: "character", key: "j", modifiers: ["Control"] },
          },
        ],
      },
    });
    await expect
      .poll(async () => (await getShortcutsSnapshot(session!)).keymapRevision, { timeout: 10_000 })
      .toBeGreaterThan(prevKeymapRev);

    await session.client.call("shortcuts.openPalette", { scope: "spaces" });
    const beforeCtrlJ = await getShortcutsSnapshot(session);
    expect(beforeCtrlJ.palette.open).toBe(true);
    const ctrlJOutcome = await dispatchShortcutKey(session, {
      key: "j",
      code: "KeyJ",
      ctrl: true,
      focus: "paletteSearch",
    });
    expect(ctrlJOutcome.handledBy).toBe("palette-navigation");
    expect(ctrlJOutcome.action).toBe("palette-next-item");
    expect(ctrlJOutcome.snapshot.palette.open).toBe(true);
    expect(ctrlJOutcome.snapshot.paletteSelectedId).not.toBe(beforeCtrlJ.paletteSelectedId);
  });

  /** Two Spaces: `alpha` in front with two panes side by side, and `beta` in its own folder. */
  async function startActionsApp() {
    const sigoBin = resolveSigoBin();
    test.skip(!hc, "Requires SIGO_TEST_HC for a real isolated herdr-core.");
    test.skip(!sigoBin, "Requires compiled Rust sigo binary.");
    test.setTimeout(120_000);

    root = realpathSync(mkdtempSync("/tmp/sigo-n1197-"));
    const betaFolder = join(root, "beta");
    mkdirSync(betaFolder);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const socket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "palette-front", socket, {
      extraTerminals: ["palette-beside", { name: "palette-beta", cwd: betaFolder }],
    });
    const [beside, beta] = core.extraAddresses;
    const tab = (id: string, children: unknown[]) => ({
      id,
      name: "Main",
      root: { type: "row", id, children },
    });
    const written = await layoutRpc(socket, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: "sp-alpha",
            name: "alpha",
            folder: root,
            tabs: [
              tab("tb-alpha", [
                block("p-front", "t7", "Front shell"),
                block("p-beside", beside!, "Beside shell"),
              ]),
            ],
          },
          {
            id: "sp-beta",
            name: "beta",
            folder: betaFolder,
            tabs: [tab("tb-beta", [block("p-beta", beta!, "Beta shell")])],
          },
        ],
      },
    });
    expect(written.result).toEqual({ version: 1 });

    session = await launchNativeDesktop(join(root, "desktop"), {
      coreSocket: socket,
      daemon: true,
    });
    const { client } = session;
    await expect
      .poll(async () => (await client.layoutSnapshot()).activeSpaceId, { timeout: 20_000 })
      .toBe("sp-alpha");
    await client.layoutDispatchIntent({ type: "focusPane", paneId: "p-front" });
    const environmentId = (await client.daemonHello()).daemon!.environmentId;
    return { client, socket, beside: beside!, betaFolder, environmentId };
  }

  /** Opens the palette and searches for the row `id`. The first result is the chosen one. */
  async function choosePaletteRow(query: string, id: string) {
    const { client } = session!;
    await client.call("shortcuts.openPalette", { scope: "" });
    await typeInto(client, "command-palette-input", query);
    await expect.poll(async () => (await getShortcutsSnapshot(session!)).paletteQuery).toBe(query);
    await expectViewVisible(client, `palette-row-${id}`);
  }

  /** Sends a real key to the palette's search field, which has the keyboard. */
  async function pressInPalette(key: { text: string; keyCode: number; command?: boolean }) {
    await expect
      .poll(() =>
        session!.client.call("test.window.keyDown", {
          windowPaneId: "p-front",
          expectedPaneId: "textInput",
          throughApplication: true,
          ...key,
        }),
      )
      .toEqual({ firstResponderPaneId: "textInput" });
  }

  async function runPaletteAction(actionId: string) {
    await pressInPalette({ text: "k", keyCode: 40, command: true });
    await expectViewVisible(session!.client, `palette-action-${actionId}`);
    await clickView(session!.client, `palette-action-${actionId}`);
    await expect.poll(async () => (await getShortcutsSnapshot(session!)).palette.open).toBe(false);
  }

  test("Close pane in Actions closes the pane of the chosen terminal and keeps the terminal", async () => {
    const { client, socket, beside, environmentId } = await startActionsApp();
    const { coreId } = await client.layoutSnapshot();
    const panes = async () => {
      const { stagePanes, focusedPaneId } = await client.layoutSnapshot();
      return { panes: stagePanes?.map(({ paneId }) => paneId), focusedPaneId };
    };
    await expect
      .poll(panes, { timeout: 15_000 })
      .toEqual({ panes: ["p-front", "p-beside"], focusedPaneId: "p-front" });

    await choosePaletteRow("Beside shell", `terminal:${environmentId}:${coreId}:${beside}`);
    await runPaletteAction("terminal.close");

    await expect.poll(panes).toEqual({ panes: ["p-front"], focusedPaneId: "p-front" });
    const kept = await coreRpc(socket, "terminal.get", { terminal: beside });
    expect(kept.result).toBeTruthy();
  });

  test("Enter on a Computer unfolds its Spaces in the sidebar", async () => {
    const { client, environmentId } = await startActionsApp();
    const row = `sidebar-row-computer:${environmentId}`;
    const { coreId } = await client.layoutSnapshot();
    const space = `sidebar-row-space:${environmentId}:${coreId}:sp-beta`;
    const visible = async () =>
      z.object({ ids: z.array(z.string()) }).parse(await client.call("test.ui.visibleIds")).ids;
    await expectViewVisible(client, space);
    await clickView(client, row);
    await expect.poll(visible).not.toContain(space);

    // The sidebar calls it `This computer`; the palette finds it by its name.
    const { computers } = z
      .object({ computers: z.array(z.object({ name: z.string() })) })
      .parse(await client.call("computers.snapshot"));
    await choosePaletteRow(computers[0]!.name, `computer:${environmentId}`);
    await pressInPalette({ text: "\r", keyCode: 36 });
    await expectViewVisible(client, space);
    expect((await getShortcutsSnapshot(session!)).palette.open).toBe(false);
  });

  test("the Space someone came from is first in Recent, and the one in front is not listed", async () => {
    const { client, environmentId } = await startActionsApp();
    const { coreId } = await client.layoutSnapshot();
    const alpha = `space:${environmentId}:${coreId}:sp-alpha`;
    const beta = `space:${environmentId}:${coreId}:sp-beta`;
    await clickView(client, `sidebar-row-${beta}`);
    await expect
      .poll(async () => (await client.layoutSnapshot()).activeSpaceId, { timeout: 15_000 })
      .toBe("sp-beta");
    await client.call("shortcuts.openPalette", { scope: "" });
    await expectViewVisible(client, `palette-row-${alpha}`);
    const visible = async () =>
      z.object({ ids: z.array(z.string()) }).parse(await client.call("test.ui.visibleIds")).ids;
    expect(await visible()).not.toContain(`palette-row-${beta}`);

    // Going back swaps the two and adds no second row.
    await client.call("shortcuts.closePalette");
    await clickView(client, `sidebar-row-${alpha}`);
    await expect
      .poll(async () => (await client.layoutSnapshot()).activeSpaceId, { timeout: 15_000 })
      .toBe("sp-alpha");
    await client.call("shortcuts.openPalette", { scope: "" });
    await expectViewVisible(client, `palette-row-${beta}`);
    const ids = await visible();
    expect(ids.filter((id) => id === `palette-row-${beta}`).length).toBe(1);
    expect(ids).not.toContain(`palette-row-${alpha}`);
  });

  test("Copy path in Actions puts the folder of the chosen Space on the clipboard", async () => {
    const { client, betaFolder, environmentId } = await startActionsApp();
    const { coreId } = await client.layoutSnapshot();
    await choosePaletteRow("beta", `space:${environmentId}:${coreId}:sp-beta`);
    await expectCopied(() => runPaletteAction("space.copy-path"), betaFolder);
    expect((await client.layoutSnapshot()).activeSpaceId).toBe("sp-alpha");
  });
});
