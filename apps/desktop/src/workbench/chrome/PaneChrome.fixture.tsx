import { mount, signal, Storage, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import {
  type LayoutShellSnapshot,
  type PaneChromeSliceVm,
  type PaneSummarySnapshot,
  type ShellSnapshot,
  SigoShell,
} from "sigo-native";

import {
  makeFixtureLayoutSnapshot,
  makeFixtureShellSnapshot,
} from "../../shell/fixture-snapshots.ts";
import {
  Button,
  getLastPopupMenuSnapshot,
  selectLastPopupMenuItem,
  ToastViewport,
} from "../../ui/index.ts";
import {
  DEFAULT_PANE_FIXTURE_BOOT,
  makeFixtureLivePane,
  makeFixturePaneSlice,
  mapBootToFixtureSlice,
  type PaneFixtureBoot,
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

async function readBoot(): Promise<PaneFixtureBoot> {
  try {
    const rawState = await Storage.getItem("sigo_fixture_state");
    const rawTheme = await Storage.getItem("sigo_fixture_theme");
    const theme = rawTheme === "light" ? "light" : "dark";
    if (!rawState) return { ...DEFAULT_PANE_FIXTURE_BOOT, theme };
    const parsed = JSON.parse(rawState) as Record<string, unknown>;
    const s = typeof parsed["status"] === "string" ? parsed["status"] : "attention";
    const status = s === "active" || s === "idle" || s === "exited" ? s : "attention";
    const a = typeof parsed["agent"] === "string" ? parsed["agent"] : "claude";
    const agent = a === "codex" || a === "agy" || a === "shell" ? a : "claude";
    return {
      interactive: false,
      theme,
      status,
      focused: parsed["focused"] !== "false" && parsed["focused"] !== false,
      chatAvailable: parsed["chatAvailable"] === "true" || parsed["chatAvailable"] === true,
      agent,
    };
  } catch {
    return DEFAULT_PANE_FIXTURE_BOOT;
  }
}

const boot = await readBoot();
const filesOpen = signal(false);
const around: PaneSurroundings = {
  space: () => ({
    ...NO_PANE_SPACE,
    name: "sigo",
    branch: "main",
    worktrees: [{ spaceId: "space-1", label: "main", current: true }],
  }),
  leadInset: () => 0,
  split: () => boot.interactive,
  tucked: () => [],
  files: {
    open: filesOpen,
    toggle: () => filesOpen.set(!filesOpen()),
    showChanges: () => filesOpen.set(true),
    changes: () => ({ added: 12, removed: 3 }),
  },
};
const layoutSnap = signal<LayoutShellSnapshot>(
  makeFixtureLayoutSnapshot(boot.theme, false, false, true),
);
const sliceP1 = signal<PaneChromeSliceVm>(
  boot.interactive
    ? makeFixturePaneSlice({ paneId: "p1", title: "Claude refactor", agentState: "Idle" })
    : mapBootToFixtureSlice(boot),
);
const sliceP2 = signal<PaneChromeSliceVm>(
  makeFixturePaneSlice({
    paneId: "p2",
    terminalId: "t3",
    title: "Database migration",
    programKey: null,
    programName: "zsh",
    isAgent: false,
    agentState: "Needs you",
    chatAvailable: false,
    focused: false,
    isRemoteMachine: true,
    machineName: "vps-tokyo",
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
const menuIdLabel = signal("menu:none");
const menuCopyLabel = signal("copy:none");
const menuEndFlag = signal("end:no");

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
              onPress={() => sliceP1.set({ ...sliceP1(), agentState: "Needs you", exited: false })}
            />
            <Button
              testID="btn-p1-in-progress"
              size="sm"
              label="P1 In progress"
              onPress={() =>
                sliceP1.set({ ...sliceP1(), agentState: "In progress", exited: false })
              }
            />
            <Button
              testID="btn-p1-exited"
              size="sm"
              label="P1 Exited"
              onPress={() => sliceP1.set({ ...sliceP1(), exited: true, exitCode: 137 })}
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
                  controlState: obs ? "Controlling" : "Observing",
                  otherHolder: obs ? "" : "iPhone",
                });
              }}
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
                  patchLivePane("p1", { controlState: "Controlled", inputGated: true });
                } else if (pane.inputGated) {
                  patchLivePane("p1", { inputGated: false, keyboardAccess: "output" });
                } else if (pane.keyboardAccess === "output") {
                  patchLivePane("p1", { keyboardAccess: "input" });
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
                sliceP1.set({ ...sliceP1(), controlState: "Controlling", otherHolder: "iPad Pro" })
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
              testID="btn-p1-search"
              size="sm"
              label="Toggle Search"
              onPress={() => {
                const cur = livePanes().find((p) => p.paneId === "p1");
                patchLivePane("p1", {
                  searchOpen: !cur?.searchOpen,
                  searchQuery: "error",
                  searchMatchTotal: 4,
                  searchActiveIndex: 1,
                });
              }}
            />
            <Button
              testID="btn-p1-scrollback"
              size="sm"
              label="Scroll Up"
              onPress={() =>
                patchLivePane("p1", {
                  atBottom: false,
                  scrollbackRowsFromBottom: 42,
                  historyBoundary: "",
                })
              }
            />
            <Button
              testID="btn-p1-history-earliest"
              size="sm"
              label="History Top"
              onPress={() => patchLivePane("p1", { atBottom: false, historyBoundary: "earliest" })}
            />
            <Button
              testID="btn-p1-history-trimmed"
              size="sm"
              label="History Trimmed"
              onPress={() => patchLivePane("p1", { atBottom: false, historyBoundary: "trimmed" })}
            />
            <Button
              testID="btn-p1-alternate-screen"
              size="sm"
              label="Alternate Screen"
              onPress={() => patchLivePane("p1", { atBottom: true, historyBoundary: "" })}
            />
            <Button
              testID="btn-p1-replace-terminal"
              size="sm"
              label="Replace Terminal"
              onPress={() => patchLivePane("p1", { terminalId: "t9" })}
            />
            <Button
              testID="btn-p1-solo"
              size="sm"
              label="Toggle Solo"
              onPress={() => sliceP1.set({ ...sliceP1(), solo: !sliceP1().solo })}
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
                void SigoShell.dispatch(
                  JSON.stringify({ type: "setTerminalColorScheme", scheme: "contrast" }),
                )
              }
            />
            <Button
              testID="btn-inspect-menu"
              size="sm"
              label="Inspect Menu"
              onPress={() => {
                const snap = getLastPopupMenuSnapshot();
                const ids = new Set(snap.items.filter((i) => i.kind === "item").map((i) => i.id));
                const copyItem = snap.items.find((i) => i.id === "copy-terminal-id");
                menuIdLabel.set(`menu:${snap.menuId ?? "none"}`);
                menuCopyLabel.set(copyItem?.label ?? "copy:none");
                menuEndFlag.set(ids.has("end-terminal") ? "end:yes" : "end:no");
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
            <Text testID="pane-menu-end" class="text-(--text-caption) text-fg-muted">
              {menuEndFlag()}
            </Text>
          </View>
          <View class="flex-1 flex-row gap-1.5">
            <PaneChrome
              paneId="p1"
              layout={layoutSnap}
              snapshot={shellSnap}
              paneSlice={sliceP1}
              around={around}
              offline={offlineP1}
              transfer={transferP1}
              skipNativeMenuPopup={true}
            />
            <PaneChrome
              paneId="p2"
              layout={layoutSnap}
              snapshot={shellSnap}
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
            snapshot={shellSnap}
            paneSlice={sliceP1}
            around={around}
            skipNativeMenuPopup={true}
          />
        </View>
      )
    }
  </Window>
));
