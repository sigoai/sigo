import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import {
  type LayoutShellSnapshot,
  type PaneChromeSliceVm,
  type PaneSummarySnapshot,
  type ShellSnapshot,
  SigoShell,
} from "sigo-native";

import {
  fixtureShellSignals,
  makeFixtureApproval,
  makeFixtureLayoutSnapshot,
  makeFixtureLentEntry,
  makeFixtureShellSnapshot,
  makeFixtureSidebarInbox,
} from "../../shell/fixture-snapshots.ts";
import {
  Button,
  getLastPopupMenuSnapshot,
  selectLastPopupMenuItem,
  ToastViewport,
} from "../../ui/index.ts";
import {
  makeFixtureLivePane,
  makeFixturePaneSlice,
  mapBootToFixtureSlice,
  readPaneFixtureBoot,
} from "./pane-chrome-fixture-data.ts";
import { type PaneTransferNotice } from "./pane-chrome-model.ts";
import { NO_PANE_SPACE } from "./pane-space.ts";
import { PaneChrome } from "./PaneChrome.tsx";
import type { PaneSurroundings } from "./PaneTitleRow.tsx";

/**
 * Screenshot & interactive test fixture for `PaneCard` (`docs/design/PaneCard.dc.html`, SIGO-1118).
 */
export const FIXTURE_BOARD = "PaneCard";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 720, height: 240 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  {
    status: "attention",
    focused: "true",
    view: "terminal",
    chatAvailable: "false",
    agent: "claude",
  },
  {
    status: "attention",
    focused: "false",
    view: "terminal",
    chatAvailable: "false",
    agent: "claude",
  },
  { status: "active", focused: "true", view: "terminal", chatAvailable: "false", agent: "codex" },
  { status: "active", focused: "false", view: "terminal", chatAvailable: "false", agent: "codex" },
  { status: "idle", focused: "true", view: "terminal", chatAvailable: "false", agent: "agy" },
  { status: "idle", focused: "false", view: "terminal", chatAvailable: "false", agent: "agy" },
  { status: "exited", focused: "true", view: "terminal", chatAvailable: "false", agent: "shell" },
  { status: "exited", focused: "false", view: "terminal", chatAvailable: "false", agent: "shell" },
] as const;

const boot = await readPaneFixtureBoot();
const around: PaneSurroundings = {
  space: () => ({
    ...NO_PANE_SPACE,
    name: "sigo",
    branch: "main",
    worktrees: [{ spaceId: "space-1", label: "main", current: true }],
  }),
  split: () => boot.interactive,
  tucked: () => [],
  files: {
    showChanges: () => undefined,
    changes: () => ({ added: 12, removed: 3 }),
  },
};
const layoutSnap = signal<LayoutShellSnapshot>(makeFixtureLayoutSnapshot(boot.theme, false, true));
const sliceP1 = signal<PaneChromeSliceVm>(
  boot.interactive
    ? makeFixturePaneSlice({
        paneId: "p1",
        title: "Claude refactor",
        program: {
          programKey: "claude",
          programName: "Claude Code",
          isAgent: true,
          agentState: "Idle",
          chatAvailable: true,
        },
      })
    : mapBootToFixtureSlice(boot),
);
const sliceP2 = signal<PaneChromeSliceVm>(
  makeFixturePaneSlice({
    paneId: "p2",
    terminalId: "t3",
    title: "Database migration",
    program: {
      programKey: null,
      programName: "zsh",
      isAgent: false,
      agentState: "Needs you",
      chatAvailable: false,
    },
    focused: false,
    location: { isRemoteMachine: true, machineName: "vps-tokyo" },
  }),
);
const livePanes = signal<PaneSummarySnapshot[]>([
  makeFixtureLivePane({ paneId: "p1", terminalId: "t1" }),
  makeFixtureLivePane({ paneId: "p2", terminalId: "t3", focused: false, isRemoteMachine: true }),
]);
const shellSnap = signal<ShellSnapshot>({
  ...makeFixtureShellSnapshot(true),
  panes: livePanes(),
});
const offlineP1 = signal(false);
const transferP1 = signal<PaneTransferNotice | null>(null);
const inboxP1 = signal(makeFixtureSidebarInbox());
const menuIdLabel = signal("menu:none");
const menuCopyLabel = signal("copy:none");

function patchLivePane(paneId: string, patch: Partial<PaneSummarySnapshot>) {
  const next: PaneSummarySnapshot[] = [];
  for (const entry of livePanes()) {
    next.push(entry.paneId === paneId ? { ...entry, ...patch } : entry);
  }
  livePanes.set(next);
  shellSnap.set({ ...shellSnap(), panes: next });
}

mount(() => (
  <Window
    id={FIXTURE_WINDOW_ID}
    title="PaneCard Fixture"
    defaultSize={boot.interactive ? { width: 1120, height: 560 } : FIXTURE_SIZE}
  >
    {() =>
      boot.interactive ? (
        <View class="flex-1 flex-col gap-2 p-2 bg-surface-ground">
          <View testID="pane-fixture-controls" class="flex-row flex-wrap items-center gap-1">
            <Button
              testID="btn-focus-p2"
              size="sm"
              label="Focus P2"
              onPress={() => {
                sliceP1.set({ ...sliceP1(), focused: false });
                sliceP2.set({ ...sliceP2(), focused: true });
              }}
            />
            <Button
              testID="btn-p1-needs-you"
              size="sm"
              label="P1 Needs you"
              onPress={() =>
                sliceP1.set({
                  ...sliceP1(),
                  program: { ...sliceP1().program, agentState: "Needs you" },
                  exited: false,
                })
              }
            />
            <Button
              testID="btn-p1-in-progress"
              size="sm"
              label="P1 In progress"
              onPress={() =>
                sliceP1.set({
                  ...sliceP1(),
                  program: { ...sliceP1().program, agentState: "In progress" },
                  exited: false,
                })
              }
            />
            <Button
              testID="btn-p1-exited"
              size="sm"
              label="P1 Exited"
              onPress={() => sliceP1.set({ ...sliceP1(), exited: true, exitCode: 137 })}
            />
            <Button
              testID="btn-p1-lent"
              size="sm"
              label="P1 Lent"
              onPress={() =>
                inboxP1.set(makeFixtureSidebarInbox({ entries: [makeFixtureLentEntry(sliceP1())] }))
              }
            />
            <Button
              testID="btn-p1-offline"
              size="sm"
              label="Toggle Offline"
              onPress={() => offlineP1.set(!offlineP1())}
            />
            <Button
              testID="btn-p1-observing"
              size="sm"
              label="Toggle Observing"
              onPress={() => {
                const cur = sliceP1();
                const obs = cur.controlState === "Observing";
                sliceP1.set({
                  ...cur,
                  controlState: obs ? "Controlled" : "Observing",
                  otherHolder: obs ? "" : "iPhone",
                });
              }}
            />
            <Button
              testID="btn-p1-vacant"
              size="sm"
              label="Nobody Controls"
              onPress={() =>
                sliceP1.set({ ...sliceP1(), controlState: "Observing", otherHolder: "" })
              }
            />
            <Button
              testID="btn-p1-keyboard-status"
              size="sm"
              label="Advance Keyboard Status"
              onPress={() => {
                const pane = livePanes().find((entry) => entry.paneId === "p1");
                if (!pane) return;
                if (pane.controlState === "Mounting") {
                  patchLivePane("p1", { controlState: "Taking" });
                } else if (pane.controlState === "Taking") {
                  patchLivePane("p1", {
                    controlState: "Controlled",
                    input: { ...pane.input, inputGated: true },
                  });
                } else if (pane.input.inputGated) {
                  patchLivePane("p1", {
                    input: { ...pane.input, inputGated: false, keyboardAccess: "output" },
                  });
                } else if (pane.input.keyboardAccess === "output") {
                  patchLivePane("p1", { input: { ...pane.input, keyboardAccess: "input" } });
                } else {
                  patchLivePane("p1", { controlState: "Mounting" });
                }
              }}
            />
            <Button
              testID="btn-p1-other-typed"
              size="sm"
              label="Other Typed"
              onPress={() =>
                sliceP1.set({ ...sliceP1(), controlState: "Controlled", otherHolder: "iPad Pro" })
              }
            />
            <Button
              testID="btn-p1-upload"
              size="sm"
              label="Show Upload"
              onPress={() =>
                transferP1.set({
                  kind: "uploading",
                  title: "screenshot.png",
                  meta: "2.4 MB",
                  progressPercent: 60,
                  onCancel: () => transferP1.set(null),
                })
              }
            />
            <Button
              testID="btn-p1-approval"
              size="sm"
              label="Ask Approval"
              onPress={() => {
                const { environmentId, coreId, terminalId } = sliceP1();
                inboxP1.set(
                  makeFixtureSidebarInbox({
                    approvals: [makeFixtureApproval({ environmentId, coreId, terminalId })],
                  }),
                );
              }}
            />
            <Button
              testID="btn-p1-search"
              size="sm"
              label="Toggle Search"
              onPress={() => {
                const cur = livePanes().find((p) => p.paneId === "p1");
                if (!cur) return;
                patchLivePane("p1", {
                  search: {
                    ...cur.search,
                    open: !cur.search.open,
                    query: "error",
                    matchTotal: 4,
                    activeIndex: 1,
                  },
                });
              }}
            />
            <Button
              testID="btn-p1-scrollback"
              size="sm"
              label="Scroll Up"
              onPress={() =>
                patchLivePane("p1", {
                  viewport: { atBottom: false, scrollbackRowsFromBottom: 42, historyBoundary: "" },
                })
              }
            />
            <Button
              testID="btn-p1-history-earliest"
              size="sm"
              label="History Top"
              onPress={() =>
                patchLivePane("p1", {
                  viewport: {
                    atBottom: false,
                    scrollbackRowsFromBottom: 0,
                    historyBoundary: "earliest",
                  },
                })
              }
            />
            <Button
              testID="btn-p1-history-trimmed"
              size="sm"
              label="History Trimmed"
              onPress={() =>
                patchLivePane("p1", {
                  viewport: {
                    atBottom: false,
                    scrollbackRowsFromBottom: 0,
                    historyBoundary: "trimmed",
                  },
                })
              }
            />
            <Button
              testID="btn-p1-alternate-screen"
              size="sm"
              label="Alternate Screen"
              onPress={() =>
                patchLivePane("p1", {
                  viewport: { atBottom: true, scrollbackRowsFromBottom: 0, historyBoundary: "" },
                })
              }
            />
            <Button
              testID="btn-p1-replace-terminal"
              size="sm"
              label="Replace Terminal"
              onPress={() => patchLivePane("p1", { mountKey: 2 })}
            />
            <Button
              testID="btn-p1-solo"
              size="sm"
              label="Toggle Solo"
              onPress={() =>
                sliceP1.set({
                  ...sliceP1(),
                  split: { ...sliceP1().split, solo: !sliceP1().split.solo },
                })
              }
            />
            <Button
              testID="btn-p1-resizing"
              size="sm"
              label="Advance Resize"
              onPress={() => {
                const current = layoutSnap();
                const [rect] = current.stagePanes ?? [];
                if (!rect) return;
                const resizing = current.paneResize?.paneId === "p1";
                const tight = resizing && rect.width === 140;
                layoutSnap.set({
                  ...current,
                  stagePanes: [{ ...rect, width: resizing && !tight ? 140 : 960 }],
                  paneResize: {
                    paneId: tight ? "" : "p1",
                    dividers: [],
                    stoppedId: 0,
                    stoppedPaneId: "",
                  },
                });
              }}
            />
            <Button
              testID="btn-contrast-colors"
              size="sm"
              label="Contrast Colors"
              onPress={() =>
                void SigoShell.dispatch({ type: "setTerminalColorScheme", scheme: "contrast" })
              }
            />
            <Button
              testID="btn-inspect-menu"
              size="sm"
              label="Inspect Menu"
              onPress={() => {
                const snap = getLastPopupMenuSnapshot();
                const copyItem = snap.items.find((i) => i.id === "copy-terminal-id");
                menuIdLabel.set(`menu:${snap.menuId ?? "none"}`);
                menuCopyLabel.set(copyItem?.label ?? "copy:none");
              }}
            />
            {["rename-pane", "new-worktree"].map((id) => (
              <Button
                testID={`btn-select-${id}`}
                label={`Select ${id}`}
                onPress={() => selectLastPopupMenuItem(id)}
              />
            ))}
          </View>
          <View class="flex-row items-center gap-3 px-1">
            <Text testID="pane-menu-id" class="text-(--text-caption) text-fg-muted">
              {menuIdLabel()}
            </Text>
            <Text testID="pane-menu-copy" class="text-(--text-caption) text-fg-muted">
              {menuCopyLabel()}
            </Text>
          </View>
          <View class="flex-1 flex-row gap-1.5">
            <PaneChrome
              paneId="p1"
              layout={layoutSnap}
              snapshot={fixtureShellSignals(shellSnap)}
              paneSlice={sliceP1}
              around={around}
              offline={offlineP1}
              transfer={transferP1}
              inbox={inboxP1}
              skipNativeMenuPopup={true}
            />
            <PaneChrome
              paneId="p2"
              layout={layoutSnap}
              snapshot={fixtureShellSignals(shellSnap)}
              paneSlice={sliceP2}
              around={around}
              skipNativeMenuPopup={true}
            />
          </View>
          <ToastViewport />
        </View>
      ) : (
        <View class="flex-1 p-1.5 bg-surface-ground">
          <PaneChrome
            paneId="p1"
            layout={layoutSnap}
            snapshot={fixtureShellSignals(shellSnap)}
            paneSlice={sliceP1}
            around={around}
            skipNativeMenuPopup={true}
          />
        </View>
      )
    }
  </Window>
));
