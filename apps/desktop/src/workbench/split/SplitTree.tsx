import { type Accessor, computed, effect, nativeComponent, signal, Text, View } from "nsh";
import {
  type LayoutShellSnapshot,
  type SidebarSpacesSliceVm,
  SigoLayout,
  type StageDividerRectVm,
  type StagePaneRectVm,
} from "sigo-native";

import { reuse } from "../../shell/reuse.ts";
import type { ShellSignals } from "../../shell/shell-signals.ts";
import { Button, CARD_CLASS, toast } from "../../ui/index.ts";
import { resolvePaneSpace, type PaneSpace } from "../chrome/pane-space.ts";
import { PaneChrome } from "../chrome/PaneChrome.tsx";
import type { PaneSurroundings, TuckedPane } from "../chrome/PaneTitleRow.tsx";
import {
  activeStageDropZone,
  beginPaneDragSession,
  cancelPaneDragIfVersionChanged,
  clearPaneDragSession,
  estimateRootChildCount,
  isPaneDragPayload,
  isRemoteVersionConflictError,
  PaneDragHighlightOverlay,
  resolveStageDropZone,
} from "../drag/index.ts";
import { createOnePane } from "./one-pane.ts";
import { PaneResizeOverlay } from "./PaneResizeOverlay.tsx";

const StageMarker = nativeComponent<{
  readonly frame: { readonly revision: number; readonly visiblePaneIds: readonly string[] };
}>("sigo.stage-marker", { props: ["frame"] });

const SplitDivider = nativeComponent<{
  readonly splitId: string;
  readonly axis: "row" | "column";
  readonly dividerIndex: number;
}>("sigo.divider", {
  props: ["splitId", "axis", "dividerIndex"],
});

export interface SplitTreeProps {
  readonly layout: Accessor<LayoutShellSnapshot>;
  readonly snapshot?: ShellSignals;
  readonly stageHidden?: Accessor<boolean>;
  readonly spaces?: Accessor<SidebarSpacesSliceVm>;
  /** The window is too narrow for a split: only the pane with focus shows (rule M15). */
  readonly onePane?: Accessor<boolean>;
  /** Shows the changed files from the menu of a name. */
  readonly files?: PaneSurroundings["files"];
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function dividerKey(div: StageDividerRectVm): string {
  return `${div.splitId}\0${div.dividerIndex}`;
}

/** Mirrors `sigo_layout_machine::DIVIDER_HIT_SLOP`: a divider reaches over the panes beside it. */
const DIVIDER_HIT_SLOP = 2;

function PaneStageSlot(props: {
  readonly paneId: string;
  readonly layout: Accessor<LayoutShellSnapshot>;
  readonly snapshot?: ShellSignals;
  readonly stageHidden?: Accessor<boolean>;
  readonly space: Accessor<PaneSpace>;
  readonly tucked: Accessor<readonly TuckedPane[]>;
  /** The one pane that shows, or empty while the split shows. */
  readonly onlyPaneId: Accessor<string>;
  readonly files?: PaneSurroundings["files"];
}) {
  const rect = computed<StagePaneRectVm | undefined>((previous) => {
    const isThis = (entry: StagePaneRectVm) => entry.paneId === props.paneId;
    const { stagePanes, keptPanes } = props.layout();
    return reuse(previous, stagePanes.find(isThis) ?? keptPanes.find(isThis));
  });
  const fillsStage = computed(() => {
    const current = rect();
    if (!current) return false;
    // A tab that is kept waits as it comes back: showing it lays nothing out.
    if (current.alone) return true;
    // The hidden ones keep the same size, so a change of focus does not resize their programs.
    return current.visible && (props.onlyPaneId() !== "" || current.zoomed);
  });
  const slotVisible = computed(
    () =>
      (rect()?.visible ?? false) &&
      ["", props.paneId].includes(props.onlyPaneId()) &&
      !props.stageHidden?.(),
  );
  const slotHidden = computed(() => !slotVisible());
  const waiting = computed(() => props.layout().waitingPaneIds?.includes(props.paneId));
  const around = {
    space: props.space,
    tucked: props.tucked,
    split: () => !fillsStage(),
    files: props.files ?? null,
  };

  return (
    <View
      testID={`pane-stage-slot-${props.paneId}`}
      style={
        fillsStage()
          ? {
              position: "absolute",
              left: 0,
              top: 0,
              right: 0,
              bottom: 0,
              visibility: slotVisible() ? "visible" : "hidden",
              pointerEvents: slotVisible() ? "auto" : "none",
            }
          : {
              position: "absolute",
              left: rect()?.x ?? 0,
              top: rect()?.y ?? 0,
              width: rect()?.width ?? 0,
              height: rect()?.height ?? 0,
              visibility: slotVisible() ? "visible" : "hidden",
              pointerEvents: slotVisible() ? "auto" : "none",
            }
      }
    >
      {() =>
        waiting() ? (
          <Button
            testID={`waiting-pane-${props.paneId}`}
            class={`flex-1 items-center justify-center bg-surface-pane ${CARD_CLASS}`}
            onPress={() => void SigoLayout.dispatch({ type: "focusPane", paneId: props.paneId })}
          >
            <Text class="text-fg-muted">Waiting for terminal...</Text>
          </Button>
        ) : (
          <PaneChrome
            paneId={props.paneId}
            layout={props.layout}
            stageHidden={slotHidden}
            around={around}
            {...(props.snapshot ? { snapshot: props.snapshot } : {})}
          />
        )
      }
    </View>
  );
}

function DividerStageSlot(props: {
  readonly entryKey: string;
  readonly layout: Accessor<LayoutShellSnapshot>;
  readonly stageHidden?: Accessor<boolean>;
}) {
  const divider = computed<StageDividerRectVm | undefined>(() =>
    props.layout().stageDividers?.find((entry) => dividerKey(entry) === props.entryKey),
  );
  const splitId = computed(() => divider()?.splitId ?? "");
  const axis = computed<"row" | "column">(() => (divider()?.axis === "column" ? "column" : "row"));
  const dividerIndex = computed(() => divider()?.dividerIndex ?? 0);
  const slopX = () => (axis() === "row" ? DIVIDER_HIT_SLOP : 0);
  const slopY = () => (axis() === "column" ? DIVIDER_HIT_SLOP : 0);
  const visible = computed(() => Boolean(divider()) && !props.stageHidden?.());

  return (
    <SplitDivider
      testID={`split-divider-${splitId()}-${dividerIndex()}`}
      splitId={splitId()}
      axis={axis()}
      dividerIndex={dividerIndex()}
      style={{
        position: "absolute",
        left: (divider()?.x ?? 0) - slopX(),
        top: (divider()?.y ?? 0) - slopY(),
        width: (divider()?.width ?? 0) + 2 * slopX(),
        height: (divider()?.height ?? 0) + 2 * slopY(),
        visibility: visible() ? "visible" : "hidden",
        pointerEvents: visible() ? "auto" : "none",
      }}
    />
  );
}

function createStableKeySelector<T>(
  readItems: () => readonly T[],
  keyOf: (item: T) => string,
  preserveOrder = false,
): Accessor<readonly string[]> {
  let prev: readonly string[] = [];
  return computed<readonly string[]>(() => {
    const rawNext = readItems().map(keyOf);
    let next: readonly string[];
    if (preserveOrder && prev.length > 0) {
      const present = new Set(rawNext);
      const kept = prev.filter((id) => present.has(id));
      const keptSet = new Set(kept);
      const added = rawNext.filter((id) => !keptSet.has(id));
      next = added.length > 0 || kept.length !== prev.length ? [...kept, ...added] : prev;
    } else {
      next = rawNext;
    }
    if (sameStringArray(prev, next)) {
      return prev;
    }
    prev = next;
    return next;
  });
}

function handleStageDragEnter(event: { readonly value: unknown }): void {
  if (!isPaneDragPayload(event.value)) return;
  beginPaneDragSession(event.value);
}

function handleStageDragLeave(): void {
  activeStageDropZone.set(null);
}

/**
 * Flat absolutely-positioned pane stage driven by Rust-solved geometry from `sigo-layout-machine`
 * (ADR-0087 section 4, SIGO-1117, `DP-052`, `DP-073`, `DP-074`, `DP-076`).
 *
 * - Panes are keyed by stable `paneId` via `<Each>` in insertion-stable order so split (including
 *   left/up), close-sibling, Zoom/unzoom, and Web-tab switches never unmount, reorder, or recreate
 *   `sigo.pane` instances or render threads.
 * - Panes of tabs that were in front before (`keptPanes`) stay mounted and hidden, so going back to
 *   one only shows it.
 * - Rust solves all pane and divider rectangles before publishing the layout.
 * - Live `sigo.divider` drags update AppKit `NSView` frames and present inside a main-thread
 *   `CATransaction` with 0 QuickJS commits per frame.
 */
export function SplitTree(props: SplitTreeProps) {
  const stageSize = signal({ width: 0, height: 0 });
  let reportedWidth = 0;
  let reportedHeight = 0;
  effect(() => {
    if (props.stageHidden?.()) return;
    const { width, height } = stageSize();
    if (
      width <= 0 ||
      height <= 0 ||
      (Math.abs(width - reportedWidth) < 0.5 && Math.abs(height - reportedHeight) < 0.5)
    )
      return;
    reportedWidth = width;
    reportedHeight = height;
    void SigoLayout.dispatch({ type: "setStageSize", width, height });
  });
  const paneIds = createStableKeySelector(
    () => {
      const layout = props.layout();
      const paneIds = [...layout.stagePanes, ...layout.keptPanes].map((entry) => entry.paneId);
      return [...new Set([...paneIds, ...layout.closingPaneIds])];
    },
    (paneId) => paneId,
    true,
  );
  const dividerKeys = createStableKeySelector(
    () => props.layout().stageDividers ?? [],
    (entry) => dividerKey(entry),
  );
  const reducedMotion = computed(() => Boolean(props.snapshot?.window().reducedMotion));
  const space = computed(() => resolvePaneSpace(props.spaces?.()));
  const { onlyPaneId, tucked } = createOnePane(props.layout, props.onePane);

  // Cancel any active pane drag immediately if a remote edit changes layout version mid-drag.
  effect(() => {
    cancelPaneDragIfVersionChanged(props.layout().version);
  });

  const handleDragOver = (event: {
    readonly value: unknown;
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  }) => {
    if (!isPaneDragPayload(event.value)) return;
    beginPaneDragSession(event.value);
    const currentLayout = props.layout();
    if (cancelPaneDragIfVersionChanged(currentLayout.version)) return;

    const width = event.width > 0 ? event.width : stageSize().width;
    const height = event.height > 0 ? event.height : stageSize().height;
    const resolved = resolveStageDropZone({
      stageWidth: width,
      stageHeight: height,
      stagePanes: currentLayout.stagePanes ?? [],
      sourcePaneId: event.value.paneId,
      rootChildCount: estimateRootChildCount(currentLayout),
      x: event.x,
      y: event.y,
      previous: activeStageDropZone()?.target ?? null,
    });
    activeStageDropZone.set(resolved);
  };

  const handleDrop = (event: {
    readonly value: unknown;
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  }) => {
    if (!isPaneDragPayload(event.value)) {
      clearPaneDragSession();
      return;
    }
    const payload = event.value;
    const currentLayout = props.layout();
    if (cancelPaneDragIfVersionChanged(currentLayout.version)) {
      return;
    }
    if (payload.layoutVersion !== currentLayout.version) {
      clearPaneDragSession();
      toast({
        tone: "attention",
        title: "Pane move cancelled",
        description: "The layout changed remotely while dragging. Try again.",
      });
      return;
    }

    const width = event.width > 0 ? event.width : stageSize().width;
    const height = event.height > 0 ? event.height : stageSize().height;
    const resolved =
      activeStageDropZone() ??
      resolveStageDropZone({
        stageWidth: width,
        stageHeight: height,
        stagePanes: currentLayout.stagePanes ?? [],
        sourcePaneId: payload.paneId,
        rootChildCount: estimateRootChildCount(currentLayout),
        x: event.x,
        y: event.y,
        previous: null,
      });

    clearPaneDragSession();
    if (!resolved) return;

    if (resolved.target.kind === "outer" || resolved.target.kind === "pane") {
      const targetPaneId = resolved.target.kind === "outer" ? "root" : resolved.target.paneId;
      void SigoLayout.dispatch({
        type: "movePane",
        spaceId: payload.spaceId || null,
        tabId: payload.tabId || null,
        paneId: payload.paneId,
        targetPaneId,
        zone: resolved.target.zone,
        expectedVersion: payload.layoutVersion,
      }).catch((error: unknown) => {
        if (isRemoteVersionConflictError(error)) {
          toast({
            tone: "attention",
            title: "Pane move cancelled",
            description: "The layout changed remotely while dragging. Try again.",
          });
        }
      });
    }
  };

  return (
    <View
      testID="workbench-split-tree"
      class="relative flex-1 overflow-hidden"
      onLayout={(event) => stageSize.set(event.bounds.size)}
      canDrop={isPaneDragPayload}
      onDragEnter={handleStageDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleStageDragLeave}
      onDrop={handleDrop}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          clearPaneDragSession();
        }
      }}
      onBlur={() => {
        clearPaneDragSession();
      }}
    >
      {() =>
        props.stageHidden?.() ? null : (
          <StageMarker
            frame={{
              revision: props.layout().paneEditFrame,
              visiblePaneIds: (props.layout().stagePanes ?? [])
                .filter((pane) => pane.visible && ["", pane.paneId].includes(onlyPaneId()))
                .map((pane) => pane.paneId),
            }}
            class="absolute size-0"
          />
        )
      }
      <Each of={paneIds()} key={(id) => id}>
        {(paneId) => (
          <PaneStageSlot
            paneId={paneId()}
            layout={props.layout}
            space={space}
            tucked={tucked}
            onlyPaneId={onlyPaneId}
            {...(props.files ? { files: props.files } : {})}
            {...(props.snapshot ? { snapshot: props.snapshot } : {})}
            {...(props.stageHidden ? { stageHidden: props.stageHidden } : {})}
          />
        )}
      </Each>
      <Each of={dividerKeys()} key={(entryKey) => entryKey}>
        {(entryKey) => (
          <DividerStageSlot
            entryKey={entryKey()}
            layout={props.layout}
            stageHidden={() => onlyPaneId() !== "" || Boolean(props.stageHidden?.())}
          />
        )}
      </Each>
      {() => (props.stageHidden?.() ? null : <PaneResizeOverlay layout={props.layout} />)}
      <PaneDragHighlightOverlay dropZone={activeStageDropZone} reducedMotion={reducedMotion} />
    </View>
  );
}
