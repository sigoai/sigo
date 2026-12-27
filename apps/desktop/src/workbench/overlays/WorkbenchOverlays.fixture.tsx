import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type {
  LayoutShellSnapshot,
  ScratchSnapshot,
  ShellSnapshot,
  SidebarInboxSliceVm,
  WebSurfaceSnapshot,
} from "sigo-native";

import {
  fixtureShellSignals,
  makeFixtureApproval,
  makeFixtureLayoutSnapshot,
  makeFixtureScratchSnapshot,
  makeFixtureShellSnapshot,
  makeFixtureSidebarInbox,
  makeFixtureWebSurface,
} from "../../shell/fixture-snapshots.ts";
import { ExplainerPeek } from "../../web-surface/ExplainerPeek.tsx";
import { UndoCloseToast } from "../chrome/UndoCloseToast.tsx";
import { DeskNewTerminalDialog } from "../new-terminal/index.ts";
import { TerminalPeekOverlay } from "../peek/TerminalPeekOverlay.tsx";
import { ScratchSheet } from "../scratch/ScratchSheet.tsx";
import { WorktreePickerOverlay } from "../worktree/WorktreePickerOverlay.tsx";
import { PendingInputRecovery } from "./PendingInputRecovery.tsx";

const shellSnap = signal<ShellSnapshot>(makeFixtureShellSnapshot(true));
const layoutSnap = signal<LayoutShellSnapshot>(makeFixtureLayoutSnapshot("dark", false, true));
const webSnap = signal<WebSurfaceSnapshot>(makeFixtureWebSurface("dark"));
const scratchSnap = signal<ScratchSnapshot>(
  makeFixtureScratchSnapshot({
    paneId: "p1",
    terminalId: "t1",
    root: "~/repos/sigo",
    name: "sigo",
    heading: "Scratch · sigo",
    focusTarget: "scratch-input",
    stageWidthPx: 960,
    stageHeightPx: 760,
    sheetWidthPx: 960,
  }),
);
const inbox: SidebarInboxSliceVm = {
  ...makeFixtureSidebarInbox(),
  // The agent of the Peek asks for approval.
  approvals: [
    makeFixtureApproval({
      environmentId: layoutSnap().environmentId,
      coreId: layoutSnap().coreId,
      terminalId: "t2k",
    }),
  ],
  entries: [
    {
      target: { kind: "terminal", environmentId: "local", coreId: "c1", terminalId: "t3m" },
      botAvatar: null,
      computerName: "MacBook Pro",
      computerOffline: false,
      spaceName: "sigo",
      group: "in-progress",
      state: "In progress",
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
      attention: {
        muted: false,
        snoozed: false,
        pinned: false,
      },
      since: 0,
      turn: 1,
      request: null,
      permission: null,
      loan: null,
    },
  ],
};
const newTerminalOpen = signal(false);
const lastIntent = signal("");
let clipboardBusy = true;

function setPaneSearchOpen(searchOpen: boolean) {
  const current = shellSnap();
  shellSnap.set({
    ...current,
    panes: current.panes.map((pane) =>
      Object.assign({}, pane, { search: { ...pane.search, open: searchOpen } }),
    ),
  });
}

function handleLayoutIntent(intent: Record<string, unknown>) {
  lastIntent.set(JSON.stringify(intent));
  const current = layoutSnap();
  if (intent["type"] === "closePeek") {
    layoutSnap.set({ ...current, peek: { ...current.peek, open: false } });
    return;
  }
  if (intent["type"] === "setWorktreePickerMode") {
    layoutSnap.set({
      ...current,
      worktreePicker: {
        ...current.worktreePicker,
        mode: intent["mode"] === "new" ? "new" : "open",
      },
    });
    return;
  }
  if (intent["type"] === "closeWorktreePicker") {
    layoutSnap.set({
      ...current,
      worktreePicker: { ...current.worktreePicker, open: false },
    });
  }
}

function OverlayTestHarness() {
  const stageRect = () => layoutSnap().stagePanes?.[0];
  const primaryPane = () => shellSnap().panes[0];

  return (
    <Window id="fixture" title="Workbench Overlays Test" defaultSize={{ width: 1440, height: 900 }}>
      <View class="relative flex-1 flex-col bg-surface-ground">
        {/* Where the sidebar is, so no overlay covers it. */}
        <View class="w-[256px] flex-col gap-1 p-2 bg-surface-ground">
          <Text testID="overlay-harness-stage-size">
            {`stage:${stageRect()?.width ?? 0}x${stageRect()?.height ?? 0}`}
          </Text>
          <Text testID="overlay-harness-pty-size">
            {`pty:${primaryPane()?.cols ?? 0}x${primaryPane()?.rows ?? 0}`}
          </Text>
          <Text testID="overlay-harness-last-intent">{`intent:${lastIntent()}`}</Text>

          <View
            testID="harness-open-new-terminal"
            role="button"
            onPress={() => newTerminalOpen.set(true)}
          >
            <Text>Open New Terminal</Text>
          </View>
          <View
            testID="harness-open-peek-observing"
            role="button"
            onPress={() => {
              const cur = layoutSnap();
              layoutSnap.set({
                ...cur,
                peek: {
                  ...cur.peek,
                  open: true,
                  paneId: "p1",
                  terminalId: "t2k",
                  title: "Run e2e regression",
                  parentTitle: "Review MR 769",
                  agentState: "In progress",
                  controlMode: "Observing",
                  cols: 175,
                  rows: 54,
                },
              });
            }}
          >
            <Text>Open Peek</Text>
          </View>
          <View
            testID="harness-peek-take-control"
            role="button"
            onPress={() => {
              const cur = layoutSnap();
              layoutSnap.set({
                ...cur,
                peek: { ...cur.peek, controlMode: "Controlled" },
              });
            }}
          >
            <Text>Take Control</Text>
          </View>
          <View testID="harness-open-search" role="button" onPress={() => setPaneSearchOpen(true)}>
            <Text>Open Search</Text>
          </View>
          <View
            testID="harness-close-search"
            role="button"
            onPress={() => setPaneSearchOpen(false)}
          >
            <Text>Close Search</Text>
          </View>
          <View
            testID="harness-open-explainer"
            role="button"
            onPress={() => {
              webSnap.set({
                ...webSnap(),
                presentation: { kind: "peek" },
                peekTitle: "Order lifecycle",
                peekRoute: "/explainers/order-lifecycle",
              });
            }}
          >
            <Text>Open Explainer</Text>
          </View>
          <View
            testID="harness-open-scratch"
            role="button"
            onPress={() => scratchSnap.set({ ...scratchSnap(), open: true, phase: "ready" })}
          >
            <Text>Open Scratch</Text>
          </View>
          <View
            testID="harness-close-scratch"
            role="button"
            onPress={() => scratchSnap.set({ ...scratchSnap(), open: false, phase: "hidden" })}
          >
            <Text>Close Scratch</Text>
          </View>
          <View
            testID="harness-open-worktree"
            role="button"
            onPress={() => {
              const cur = layoutSnap();
              layoutSnap.set({
                ...cur,
                worktreePicker: {
                  ...cur.worktreePicker,
                  open: true,
                  mode: "open",
                  sourceCheckout: "/Users/dev/Code/sigo",
                  entries: [
                    {
                      path: "/Users/dev/Code/sigo",
                      branch: "main",
                      head: "abc1234",
                      spaceId: "sp-1",
                      spaceName: "sigo",
                      isMain: true,
                    },
                  ],
                },
              });
            }}
          >
            <Text>Open Worktree</Text>
          </View>
          <View
            testID="harness-retain-input"
            role="button"
            onPress={() =>
              layoutSnap.set({
                ...layoutSnap(),
                pendingInputRecoveryIds: ["a", "b"],
              })
            }
          >
            <Text>Retain input</Text>
          </View>
          <View
            testID="harness-open-undo-toast"
            role="button"
            onPress={() => {
              const cur = layoutSnap();
              layoutSnap.set({
                ...cur,
                undoToast: {
                  visible: true,
                  seq: cur.undoToast.seq + 1,
                  variant: "offer",
                  text: "Closed zsh",
                  detail: "",
                  canUndo: true,
                },
              });
            }}
          >
            <Text>Open Undo Toast</Text>
          </View>
        </View>

        {/* Floating overlay root */}
        <View
          testID="desk-overlay-root"
          class="absolute inset-0 z-40"
          style={{ pointerEvents: "box-none" }}
        >
          <DeskNewTerminalDialog
            open={newTerminalOpen}
            onOpenChange={(next) => newTerminalOpen.set(next)}
            onDispatch={async (intent) => {
              lastIntent.set(JSON.stringify(intent));
            }}
          />
          <TerminalPeekOverlay
            layout={layoutSnap}
            snapshot={fixtureShellSignals(shellSnap)}
            sidebarInbox={() => inbox}
            sidebarCollapsed={() => false}
            onBrowseInbox={() => lastIntent.set("browseInbox")}
            onDispatchIntent={handleLayoutIntent}
          />
          <ExplainerPeek
            webSurface={webSnap}
            onClose={() => webSnap.set({ ...webSnap(), presentation: { kind: "workbench" } })}
          />
          <ScratchSheet scratch={scratchSnap} snapshot={fixtureShellSignals(shellSnap)} />
          <WorktreePickerOverlay layout={layoutSnap} onDispatchIntent={handleLayoutIntent} />
          <View
            class="absolute inset-x-0 top-12 items-center"
            style={{ pointerEvents: "box-none" }}
          >
            <PendingInputRecovery
              layout={layoutSnap}
              onResolve={async (type, recoveryId) => {
                lastIntent.set(JSON.stringify({ type, recoveryId }));
                if (type === "copyPendingInput" && clipboardBusy) {
                  clipboardBusy = false;
                  throw new Error("Clipboard unavailable");
                }
                const current = layoutSnap();
                layoutSnap.set({
                  ...current,
                  pendingInputRecoveryIds:
                    current.pendingInputRecoveryIds?.filter((id) => id !== recoveryId) ?? [],
                });
              }}
            />
          </View>
          <UndoCloseToast
            layout={layoutSnap}
            onExpire={(seq) => {
              const cur = layoutSnap();
              lastIntent.set(JSON.stringify({ type: "dismissUndoToast", seq }));
              if (cur.undoToast.seq !== seq) return;
              layoutSnap.set({ ...cur, undoToast: { ...cur.undoToast, visible: false } });
            }}
          />
        </View>
      </View>
    </Window>
  );
}

mount(OverlayTestHarness);
