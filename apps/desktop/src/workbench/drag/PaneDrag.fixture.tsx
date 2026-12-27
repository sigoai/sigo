import { mount, setColorScheme, signal, Storage, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type { LayoutShellSnapshot, PaneChromeSliceVm, ShellSnapshot } from "sigo-native";

import {
  fixtureShellSignals,
  makeFixtureLayoutSnapshot,
  makeFixtureShellSnapshot,
} from "../../shell/fixture-snapshots.ts";
import { Button } from "../../ui/index.ts";
import { makeFixturePaneSlice } from "../chrome/pane-chrome-fixture-data.ts";
import { NO_PANE_SPACE } from "../chrome/pane-space.ts";
import { PaneChrome } from "../chrome/PaneChrome.tsx";
import {
  activePaneDrag,
  activeStageDropZone,
  beginPaneDragSession,
  cancelPaneDragIfVersionChanged,
  clearPaneDragSession,
  PaneDragGhost,
  PaneDragHighlightOverlay,
  type PaneDragPayload,
  type ResolvedDropZone,
  resolveStageDropZone,
} from "./index.ts";

export type PaneDragBoardState =
  | "none"
  | "dragSource"
  | "ghost"
  | "dropLeft"
  | "dropRight"
  | "dropTop"
  | "dropBottom"
  | "dropSwap"
  | "dropOuter";

/**
 * Screenshot & interactive test fixture for `PaneCard` `drag` axis
 * (`docs/design/PaneCard.dc.html`, Decision 0082, `DU-011`, `SIGO-1110`).
 */
export const FIXTURE_BOARD = "PaneCard";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 720, height: 240 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { drag: "none" },
  { drag: "dragSource" },
  { drag: "ghost" },
  { drag: "dropLeft" },
  { drag: "dropRight" },
  { drag: "dropTop" },
  { drag: "dropBottom" },
  { drag: "dropSwap" },
  { drag: "dropOuter" },
] as const;

interface DragFixtureBoot {
  readonly interactive: boolean;
  readonly theme: "dark" | "light";
  readonly drag: PaneDragBoardState;
}

const VALID_DRAG_STATES = new Set<PaneDragBoardState>([
  "none",
  "dragSource",
  "ghost",
  "dropLeft",
  "dropRight",
  "dropTop",
  "dropBottom",
  "dropSwap",
  "dropOuter",
]);

function dropZoneForState(
  drag: PaneDragBoardState,
  width: number,
  height: number,
): ResolvedDropZone | null {
  const inset = 6;
  const innerW = Math.max(0, width - inset * 2);
  const innerH = Math.max(0, height - inset * 2);
  const halfW = Math.max(0, width * 0.5 - inset * 1.5);
  const halfH = Math.max(0, height * 0.5 - inset * 1.5);

  switch (drag) {
    case "dropLeft":
      return {
        target: { kind: "pane", paneId: "p1", zone: "left" },
        highlightRect: { x: inset, y: inset, width: halfW, height: innerH },
        isSwap: false,
        isOuter: false,
      };
    case "dropRight":
      return {
        target: { kind: "pane", paneId: "p1", zone: "right" },
        highlightRect: { x: width - inset - halfW, y: inset, width: halfW, height: innerH },
        isSwap: false,
        isOuter: false,
      };
    case "dropTop":
      return {
        target: { kind: "pane", paneId: "p1", zone: "top" },
        highlightRect: { x: inset, y: inset, width: innerW, height: halfH },
        isSwap: false,
        isOuter: false,
      };
    case "dropBottom":
      return {
        target: { kind: "pane", paneId: "p1", zone: "bottom" },
        highlightRect: { x: inset, y: height - inset - halfH, width: innerW, height: halfH },
        isSwap: false,
        isOuter: false,
      };
    case "dropSwap":
      return {
        target: { kind: "pane", paneId: "p1", zone: "center" },
        highlightRect: { x: inset, y: inset, width: innerW, height: innerH },
        isSwap: true,
        isOuter: false,
      };
    case "dropOuter":
      return {
        target: { kind: "outer", zone: "top" },
        highlightRect: { x: 0, y: 0, width, height: Math.round(height / 3) },
        isSwap: false,
        isOuter: true,
      };
    default:
      return null;
  }
}

async function readBoot(): Promise<DragFixtureBoot> {
  try {
    const rawState = await Storage.getItem("sigo_fixture_state");
    const rawTheme = await Storage.getItem("sigo_fixture_theme");
    const theme = rawTheme === "light" ? "light" : "dark";
    if (!rawState) {
      return { interactive: true, theme, drag: "none" };
    }
    const parsed = JSON.parse(rawState) as Record<string, unknown>;
    const rawDrag = typeof parsed["drag"] === "string" ? parsed["drag"] : "none";
    const drag = VALID_DRAG_STATES.has(rawDrag as PaneDragBoardState)
      ? (rawDrag as PaneDragBoardState)
      : "none";
    return { interactive: false, theme, drag };
  } catch {
    return { interactive: true, theme: "dark", drag: "none" };
  }
}

const boot = await readBoot();
setColorScheme(boot.theme);
const dragState = signal<PaneDragBoardState>(boot.drag);
const soloMode = signal(false);
const zoomedMode = signal(false);
const offlineMode = signal(false);
const layoutVersion = signal(1);
const hitTestSummary = signal("none");
const statusLine = signal("idle");
const highlightMounts = signal(0);

const layoutSnap = signal<LayoutShellSnapshot>({
  ...makeFixtureLayoutSnapshot(boot.theme, false, true),
  version: 1,
  stagePanes: [
    {
      paneId: "p1",
      x: 0,
      y: 0,
      width: 500,
      height: 400,
      visible: true,
      zoomed: false,
      alone: false,
    },
    {
      paneId: "p2",
      x: 506,
      y: 0,
      width: 500,
      height: 400,
      visible: true,
      zoomed: false,
      alone: false,
    },
  ],
});

const shellSnap = signal<ShellSnapshot>(makeFixtureShellSnapshot(true));

const paneSlice = signal<PaneChromeSliceVm>(
  makeFixturePaneSlice({
    paneId: "p1",
    terminalId: "t1",
    title: "Claude refactor",
    program: {
      programKey: "claude",
      programName: "Claude",
      isAgent: true,
      agentState: "Needs you",
      chatAvailable: true,
    },
    focused: true,
    split: { solo: false, zoomed: false, fitLocked: false },
  }),
);

activeStageDropZone.set(dropZoneForState(boot.drag, FIXTURE_SIZE.width, FIXTURE_SIZE.height));

/** Interactive buttons that force each board state: test ID, state, label. */
const BOARD_STATE_BUTTONS: ReadonlyArray<readonly [string, PaneDragBoardState, string]> = [
  ["btn-drag-none", "none", "none"],
  ["btn-drag-source", "dragSource", "source"],
  ["btn-drag-ghost", "ghost", "ghost"],
  ["btn-drop-left", "dropLeft", "left"],
  ["btn-drop-right", "dropRight", "right"],
  ["btn-drop-top", "dropTop", "top"],
  ["btn-drop-bottom", "dropBottom", "bottom"],
  ["btn-drop-swap", "dropSwap", "swap"],
  ["btn-drop-outer", "dropOuter", "outer"],
];

function setBoardDragState(next: PaneDragBoardState): void {
  dragState.set(next);
  activeStageDropZone.set(dropZoneForState(next, FIXTURE_SIZE.width, FIXTURE_SIZE.height));
}

function makeSamplePayload(): PaneDragPayload {
  return {
    kind: "sigo-pane",
    spaceId: "sp-1",
    tabId: "tab-1",
    paneId: "p1",
    terminalId: "t1",
    title: "Codex review",
    agentKey: "codex",
    isAgent: true,
    layoutVersion: layoutVersion(),
  };
}

function runHysteresisProbe(): void {
  const panes = layoutSnap().stagePanes ?? [];
  const first = resolveStageDropZone({
    stageWidth: 1006,
    stageHeight: 400,
    stagePanes: panes,
    sourcePaneId: "p1",
    rootChildCount: 2,
    x: 620,
    y: 200,
    previous: null,
  });
  // p2 left 25% boundary is at x=506+125=631; moving 7px past (638) holds Left.
  const sticky = resolveStageDropZone({
    stageWidth: 1006,
    stageHeight: 400,
    stagePanes: panes,
    sourcePaneId: "p1",
    rootChildCount: 2,
    x: 638,
    y: 200,
    previous: first?.target ?? null,
  });
  // Moving 9px past (640) switches to Center.
  const switched = resolveStageDropZone({
    stageWidth: 1006,
    stageHeight: 400,
    stagePanes: panes,
    sourcePaneId: "p1",
    rootChildCount: 2,
    x: 640,
    y: 200,
    previous: first?.target ?? null,
  });
  const fz = first?.target.kind === "pane" ? first.target.zone : "none";
  const sz = sticky?.target.kind === "pane" ? sticky.target.zone : "none";
  const wz = switched?.target.kind === "pane" ? switched.target.zone : "none";
  hitTestSummary.set(`${fz}->${sz}->${wz}`);
}

mount(() => (
  <Window
    id={FIXTURE_WINDOW_ID}
    title="PaneDrag Fixture"
    defaultSize={boot.interactive ? { width: 960, height: 360 } : FIXTURE_SIZE}
  >
    <View
      testID="pane-drag-fixture-root"
      class="flex-1 flex-col bg-surface-ground"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          clearPaneDragSession();
          statusLine.set("cancelled-esc");
        }
      }}
    >
      {boot.interactive ? (
        <View class="flex-row flex-wrap items-center gap-1 p-1.5 bg-surface-ground border-b border-line-hair">
          {BOARD_STATE_BUTTONS.map(([testID, state, label]) => (
            <Button testID={testID} size="sm" onPress={() => setBoardDragState(state)}>
              {label}
            </Button>
          ))}
          <Button
            testID="btn-start-session"
            size="sm"
            onPress={() => {
              beginPaneDragSession(makeSamplePayload());
              statusLine.set("dragging");
            }}
          >
            start-drag
          </Button>
          <Button
            testID="btn-bump-version"
            size="sm"
            onPress={() => {
              const next = layoutVersion() + 1;
              layoutVersion.set(next);
              const cancelled = cancelPaneDragIfVersionChanged(next);
              statusLine.set(cancelled ? "cancelled-conflict" : "unchanged");
            }}
          >
            bump-version
          </Button>
          <Button
            testID="btn-toggle-solo"
            size="sm"
            onPress={() => {
              const next = !soloMode();
              soloMode.set(next);
              paneSlice.set({ ...paneSlice(), split: { ...paneSlice().split, solo: next } });
            }}
          >
            solo
          </Button>
          <Button
            testID="btn-toggle-zoom"
            size="sm"
            onPress={() => {
              const next = !zoomedMode();
              zoomedMode.set(next);
              paneSlice.set({ ...paneSlice(), split: { ...paneSlice().split, zoomed: next } });
            }}
          >
            zoom
          </Button>
          <Button
            testID="btn-toggle-offline"
            size="sm"
            onPress={() => {
              offlineMode.set(!offlineMode());
            }}
          >
            offline
          </Button>
          <Button testID="btn-hysteresis" size="sm" onPress={runHysteresisProbe}>
            hysteresis
          </Button>
          <Text testID="drag-status-state" class="text-(--text-caption) text-fg-muted ml-1">
            {() => `state:${statusLine()}`}
          </Text>
          <Text testID="drag-current-pane" class="text-(--text-caption) text-fg-muted">
            {() => `active:${activePaneDrag()?.paneId ?? "none"}`}
          </Text>
          <Text testID="drag-status-hyst" class="text-(--text-caption) text-fg-muted">
            {() => `hyst:${hitTestSummary()}`}
          </Text>
          <Text testID="drag-status-mounts" class="text-(--text-caption) text-fg-muted">
            {() => `hlMounts:${highlightMounts()}`}
          </Text>
        </View>
      ) : null}

      <View class="relative flex-1">
        <PaneChrome
          paneId="p1"
          layout={layoutSnap}
          snapshot={fixtureShellSignals(shellSnap)}
          paneSlice={paneSlice}
          offline={offlineMode}
          around={{
            space: () => NO_PANE_SPACE,
            split: () => true,
            // The panes behind a zoomed one are names in its title row.
            tucked: () => (zoomedMode() ? [{ paneId: "p2", title: "Behind" }] : []),
            files: null,
          }}
          skipNativeMenuPopup={true}
          dragSourceOverride={() => dragState() === "dragSource" || dragState() === "ghost"}
        />

        <PaneDragHighlightOverlay
          dropZone={activeStageDropZone}
          onMount={() => highlightMounts.set(highlightMounts() + 1)}
        />

        {() =>
          dragState() === "ghost" ? (
            <View class="absolute pointer-events-none" style={{ left: 416, top: 124 }}>
              <PaneDragGhost
                testID="pane-drag-ghost-preview"
                title="Codex review"
                agentKey="codex"
                isAgent={true}
              />
            </View>
          ) : null
        }
      </View>
    </View>
  </Window>
));
