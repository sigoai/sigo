import { expect, open, test } from "nsh/test";
import type { InboxEntrySliceVm, SidebarInboxSliceVm } from "sigo-native";

import {
  buildCreateTerminalIntent,
  buildProgramOptions,
  buildWhereOptions,
  defaultCommandForProgram,
} from "../new-terminal/index.ts";
import {
  resolveAdjacentInboxTarget,
  resolveOutsideClickOutcome,
  resolvePeekFooterHints,
  resolvePeekStrip,
} from "../peek/peek-model.ts";
import { previewWorktreeBranchPath } from "../worktree/WorktreePickerOverlay.tsx";

test("new-terminal model builds program cards, where options, and placement intents", () => {
  const programs = buildProgramOptions("claude", {
    claude: "available",
    codex: "available",
    opencode: "missing",
    antigravity: "available",
  });
  expect(programs.length).toBe(4);
  expect(programs[0]?.subLabel).toBe("Last used");
  expect(programs[2]?.available).toBe(false);
  expect(programs[2]?.subLabel).toBe("Not installed");
  expect(programs[3]?.subLabel).toBe("zsh");
  expect(defaultCommandForProgram("codex")).toBe("codex");

  const where = buildWhereOptions(
    {
      signedIn: true,
      activeEnvironmentId: "local",
      activeCoreId: "core",
      activeSpaceId: "sp-1",
      computers: [
        {
          environmentId: "local",
          name: "MacBook Pro",
          isSelf: true,
          status: "online",
          online: true,
          serviceOnline: true,
          lastSeenAtMs: null,
          latencyMs: null,
          statusMessage: "",
          canCreate: true,
          canRemove: false,
          freshness: "fresh",
          spaces: [
            {
              environmentId: "local",
              coreId: "core",
              spaceId: "sp-1",
              displayName: "sigo",
              nested: false,
              parentSpaceId: null,
              branch: "main",
              isDefaultBranch: true,
              behind: 0,
              linked: false,
              highestAgentState: "In progress",
              tabCount: 1,
              terminals: [],
              active: true,
              folder: "/Users/dev/sigo",
              checkoutPath: "/Users/dev/sigo",
              isRemoteMachine: false,
              machineName: null,
              online: true,
            },
            {
              environmentId: "local",
              coreId: "core",
              spaceId: "sp-wt-1",
              displayName: "sigo-13",
              nested: true,
              parentSpaceId: "sp-1",
              branch: "feat/sigo-13",
              isDefaultBranch: false,
              behind: 2,
              linked: true,
              highestAgentState: "In progress",
              tabCount: 1,
              terminals: [],
              active: false,
              folder: "/Users/dev/sigo.worktrees/feat+sigo-13",
              checkoutPath: "/Users/dev/sigo.worktrees/feat+sigo-13",
              isRemoteMachine: false,
              machineName: null,
              online: true,
            },
          ],
          remoteMachines: [],
        },
      ],
    },
    null,
  );
  expect(where.length).toBe(2);
  expect(where[0]?.spaceId).toBe("sp-1");
  expect(where[1]?.worktreeName).toBe("sigo-13");
  expect(where[1]?.branch).toBe("feat/sigo-13");

  expect(
    buildCreateTerminalIntent({
      spaceId: "sp-1",
      space: { environmentId: "local", coreId: "core", spaceId: "sp-1" },
      program: "claude",
      command: "claude --model opus",
      taskName: "SIGO-1111",
      placement: "newTab",
    }),
  ).toEqual({
    type: "createTab",
    target: { environmentId: "local", coreId: "core" },
    spaceId: "sp-1",
    command: "claude --model opus",
    name: "SIGO-1111",
  });

  expect(
    buildCreateTerminalIntent({
      spaceId: "sp-1",
      space: { environmentId: "local", coreId: "core", spaceId: "sp-1" },
      program: "shell",
      command: "",
      taskName: "",
      placement: "splitRight",
    }),
  ).toEqual({
    type: "createSplit",
    direction: "right",
  });

  expect(
    buildCreateTerminalIntent({
      spaceId: "sp-1",
      space: { environmentId: "local", coreId: "core", spaceId: "sp-1" },
      program: "codex",
      command: "",
      taskName: "Review",
      placement: "splitBelow",
    }),
  ).toEqual({
    type: "createSplit",
    direction: "down",
    command: "codex",
    name: "Review",
  });
});

test("TerminalPeek model enforces Decision 0083 strip, footer hints, Inbox browsing, and outside click", () => {
  const basePeek = {
    open: true,
    paneId: "__sigo_peek__",
    terminalId: "t2k",
    title: "Run e2e regression",
    parentTerminalId: "t1",
    parentTitle: "Review MR 769",
    agentState: "In progress",
    controlMode: "Observing",
    fitMode: "auto",
    boardState: "observing",
    loading: false,
    exited: false,
    exitCode: 0,
    hasExitCode: false,
    cols: 175,
    rows: 54,
    menuOpen: false,
    depth: 0,
    helpers: [],
  };

  // Observing: shows Observing strip and Esc / Cmd+Enter / Up/Down hints.
  expect(resolvePeekStrip(basePeek)).toEqual({
    visible: true,
    text: "Observing · type to take control",
    right: "Size kept at 175x54",
  });
  expect(resolvePeekFooterHints(basePeek).map((h) => h.key)).toEqual([
    "Esc",
    "Cmd+Enter",
    "Up/Down",
  ]);

  // Controlled: hides strip, hides Esc & Up/Down, switches to Click outside to close.
  const controlledPeek = { ...basePeek, controlMode: "Controlled" };
  expect(resolvePeekStrip(controlledPeek).visible).toBe(false);
  expect(resolvePeekFooterHints(controlledPeek)).toEqual([
    { key: "Cmd+Enter", label: "Open as pane" },
    { key: "Click outside", label: "Close" },
  ]);

  // Exited: retains last screen with exit code.
  const exitedPeek = { ...basePeek, exited: true, hasExitCode: true, exitCode: 0 };
  expect(resolvePeekStrip(exitedPeek)).toEqual({
    visible: true,
    text: "Finished · exit code 0",
    right: "Last screen",
  });

  // Loading: no strip.
  expect(resolvePeekStrip({ ...basePeek, loading: true }).visible).toBe(false);

  // Outside click outcome depends on whether clicked target takes focus.
  expect(resolveOutsideClickOutcome(false)).toEqual({ closePeek: true, restoreFocus: true });
  expect(resolveOutsideClickOutcome(true)).toEqual({ closePeek: true, restoreFocus: false });

  // Inbox up/down wrap-around browsing.
  const inbox: SidebarInboxSliceVm = {
    connected: true,
    inboxCollapsed: false,
    needsYouCount: 1,
    hasFallback: false,
    fallback: [],
    groups: [
      {
        label: "In progress",
        count: 2,
        collapsed: false,
      },
    ],
    entries: [
      {
        target: {
          kind: "terminal",
          environmentId: "local",
          coreId: "c1",
          terminalId: "t2k",
        },
        botAvatar: null,
        computerName: "MacBook Pro",
        computerOffline: false,
        spaceName: "sigo",
        group: "in-progress",
        state: "In progress",
        title: "Run e2e regression",
        agent: "codex",
        kind: "agent",
        message: null,
        progress: null,
        cwd: "/Users/dev/sigo",
        parentCoreId: null,
        parentTerminalId: null,
        depth: 0,
        unread: false,
        muted: false,
        snoozed: false,
        pinned: false,
        since: 0,
        turn: 1,
        request: null,
        permission: null,
      },
      {
        target: {
          kind: "terminal",
          environmentId: "local",
          coreId: "c1",
          terminalId: "t3m",
        },
        botAvatar: null,
        computerName: "MacBook Pro",
        computerOffline: false,
        spaceName: "sigo",
        group: "done",
        state: "Done",
        title: "Compare API docs",
        agent: "codex",
        kind: "agent",
        message: null,
        progress: null,
        cwd: "/Users/dev/sigo",
        parentCoreId: null,
        parentTerminalId: null,
        depth: 0,
        unread: false,
        muted: false,
        snoozed: false,
        pinned: false,
        since: 0,
        turn: 1,
        request: null,
        permission: null,
      },
    ],
    approvals: [],
    handoff: null,
  };
  // A Bot task between two terminals is skipped, and alone it leaves nothing to browse.
  const [first, second] = inbox.entries;
  const botRow: InboxEntrySliceVm = {
    ...first!,
    target: { kind: "botTask", environmentId: "local", botId: "iris", taskId: "task" },
  };
  const peeked = { environmentId: "local", coreId: "c1", terminalId: "t2k" };
  const withBot = { ...inbox, entries: [first!, botRow, second!] };
  expect(resolveAdjacentInboxTarget(withBot, peeked, 1)?.terminalId).toBe("t3m");
  expect(resolveAdjacentInboxTarget({ ...inbox, entries: [botRow] }, peeked, 1)).toBe(null);
  expect(resolveAdjacentInboxTarget(inbox, peeked, 1)?.terminalId).toBe("t3m");
  expect(resolveAdjacentInboxTarget(inbox, peeked, -1)?.terminalId).toBe("t3m");

  // Worktree branch path preview helper.
  expect(previewWorktreeBranchPath("/Users/dev/Code/sigo", "feature/worktree-menu")).toBe(
    "/Users/dev/Code/sigo.worktrees/feature+worktree-menu",
  );
});

test("Terminal Peek shows the pane search bar, and Escape closes the search before the Peek", async () => {
  const dispatched: string[] = [];
  const app = await open("./WorkbenchOverlays.fixture.tsx", {
    platform: "macos",
    width: 1440,
    height: 900,
    modules: {
      "sigo-native": {
        "SigoShell.dispatch": (intent: string) => {
          dispatched.push(intent);
          return null;
        },
      },
    },
  });
  await app.press("id:harness-open-peek-observing");
  await app.waitFor("id:terminal-peek-dialog");
  expect(app.shows("id:terminal-search-p1")).toBe(false);

  await app.press("id:harness-open-search");
  await app.waitFor("id:terminal-search-p1");
  // The search field has the keyboard: arrows stay in it, and Escape reaches only the search.
  await app.keyboard.press("ArrowDown");
  expect(app.shows("text:intent:browseInbox")).toBe(false);
  await app.keyboard.press("Escape");
  const closeSearch = '{"type":"setPaneSearchOpen","open":false,"paneId":"p1"}';
  expect(dispatched).toEqual([closeSearch]);
  expect(app.shows("id:terminal-peek-dialog")).toBe(true);

  await app.press("id:harness-close-search");
  expect(app.shows("id:terminal-search-p1")).toBe(false);
  expect(app.shows("id:terminal-peek-dialog")).toBe(true);
  await app.keyboard.press("ArrowDown");
  await app.waitFor("text:intent:browseInbox");
  await app.keyboard.press("Escape");
  await app.waitFor('text:intent:{"type":"closePeek"}');
  expect(app.shows("id:terminal-peek-dialog")).toBe(false);
  expect(dispatched).toEqual([closeSearch]);
});

test("floating workbench overlays open and close without changing pane stage or PTY dimensions", async () => {
  const app = await open("./WorkbenchOverlays.fixture.tsx", {
    platform: "macos",
    width: 1440,
    height: 900,
  });
  await app.waitFor("id:overlay-harness-stage-size");

  expect(app.shows("text:stage:960x760")).toBe(true);
  expect(app.shows("text:pty:120x36")).toBe(true);

  // 1. DeskNewTerminal: open, switch program & placement, submit, verify stage & PTY unchanged.
  await app.press("id:harness-open-new-terminal");
  await app.waitFor("id:desk-new-terminal-dialog");
  expect(app.shows("New terminal")).toBe(true);
  await app.press("id:desk-new-terminal-program-codex");
  await app.press("id:desk-new-terminal-place-splitRight");
  await app.press("id:desk-new-terminal-submit");
  await app.waitFor('text:intent:{"type":"createSplit","direction":"right","command":"codex"}');
  expect(app.shows("text:stage:960x760")).toBe(true);
  expect(app.shows("text:pty:120x36")).toBe(true);

  // 2. TerminalPeek: open observing -> control -> close, verifying Decision 0083 footer switch.
  await app.press("id:harness-open-peek-observing");
  await app.waitFor("id:terminal-peek-dialog");
  expect(app.shows("Observing · type to take control")).toBe(true);
  expect(app.shows("Browse Inbox")).toBe(true);

  await app.press("id:harness-peek-take-control");
  await app.waitFor("id:terminal-peek-viewer-label");
  expect(app.shows("You took control")).toBe(true);
  expect(app.shows("Click outside")).toBe(true);
  expect(app.shows("Browse Inbox")).toBe(false);
  await app.press("id:terminal-peek-close");
  expect(app.shows("text:stage:960x760")).toBe(true);
  expect(app.shows("text:pty:120x36")).toBe(true);

  // 3. ExplainerPeek: open & close.
  await app.press("id:harness-open-explainer");
  await app.waitFor("id:explainer-peek-dialog");
  expect(app.shows("Order lifecycle")).toBe(true);
  await app.press("id:explainer-peek-close");
  expect(app.shows("text:stage:960x760")).toBe(true);
  expect(app.shows("text:pty:120x36")).toBe(true);

  // 4. ScratchSheet: open & close.
  await app.press("id:harness-open-scratch");
  await app.waitFor("id:scratch-sheet");
  expect(app.shows("Scratch")).toBe(true);
  await app.press("id:harness-close-scratch");
  expect(app.shows("text:stage:960x760")).toBe(true);
  expect(app.shows("text:pty:120x36")).toBe(true);

  // 5. WorktreePicker: open -> switch to new branch mode -> close.
  await app.press("id:harness-open-worktree");
  await app.waitFor("id:worktree-picker-dialog");
  expect(app.shows("Open worktree")).toBe(true);
  await app.press("id:worktree-picker-mode-toggle");
  expect(app.shows("New worktree")).toBe(true);
  await app.press("id:worktree-picker-close");
  expect(app.shows("text:stage:960x760")).toBe(true);
  expect(app.shows("text:pty:120x36")).toBe(true);

  // 6. UndoCloseToast: show -> verify shortcut pill -> dismiss.
  await app.press("id:harness-open-undo-toast");
  await app.waitFor("id:workbench-undo-toast");
  expect(app.shows("Shift+Cmd+T")).toBe(true);
  await app.press("id:workbench-undo-dismiss");
  expect(app.shows("text:stage:960x760")).toBe(true);
  expect(app.shows("text:pty:120x36")).toBe(true);
});

test("unsent terminal input stays recoverable after a failed copy and until copied or discarded", async () => {
  const app = await open("./WorkbenchOverlays.fixture.tsx", { platform: "macos" });
  const recovery = "id:workbench-pending-input-recovery";
  expect(app.shows(recovery)).toBe(false);

  await app.press("id:harness-retain-input");
  expect(app.shows("Terminal input was not sent (2 items)")).toBe(true);
  await app.keyboard.press("Escape");
  expect(app.shows(recovery)).toBe(true);

  await app.press("id:workbench-copy-pending-input");
  await app.waitFor("text:Could not copy. Try copying again.");
  expect(app.shows("Terminal input was not sent (2 items)")).toBe(true);
  expect(app.shows('text:intent:{"type":"copyPendingInput","recoveryId":"a"}')).toBe(true);

  await app.press("id:workbench-copy-pending-input");
  expect(app.shows("Terminal input was not sent (2 items)")).toBe(false);
  expect(app.shows(recovery)).toBe(true);
  expect(app.shows("Could not copy. Try copying again.")).toBe(false);

  await app.press("id:workbench-discard-pending-input");
  expect(app.shows('text:intent:{"type":"discardPendingInput","recoveryId":"b"}')).toBe(true);
  expect(app.shows(recovery)).toBe(false);
  expect(app.shows("text:stage:960x760")).toBe(true);
  expect(app.shows("text:pty:120x36")).toBe(true);
});

test("undo-close notice hides itself after 5 seconds, paused while hovered", async () => {
  const app = await open("./WorkbenchOverlays.fixture.tsx", { platform: "macos", clock: {} });
  const toast = "id:workbench-undo-toast";

  await app.press("id:harness-open-undo-toast");
  await app.waitFor(toast);
  await app.wait(4_900);
  expect(app.shows(toast)).toBe(true);
  await app.wait(200);
  expect(app.shows(toast)).toBe(false);
  expect(app.shows('text:intent:{"type":"dismissUndoToast","seq":1}')).toBe(true);

  // Hovering holds the notice; leaving starts its full time again.
  await app.press("id:harness-open-undo-toast");
  await app.waitFor(toast);
  await app.hover(toast);
  await app.wait(10_000);
  expect(app.shows(toast)).toBe(true);
  await app.hover("id:overlay-harness-last-intent");
  await app.wait(4_900);
  expect(app.shows(toast)).toBe(true);
  await app.wait(200);
  expect(app.shows(toast)).toBe(false);
});
