import { type Accessor, computed, nativeComponent, Text, View } from "nsh";
import {
  type LayoutShellSnapshot,
  type ShellSnapshot,
  SigoLayout,
  type StageDividerRectVm,
  type StagePaneRectVm,
} from "sigo-native";

import { PaneChrome } from "../chrome/PaneChrome.tsx";
import { workbenchTokens } from "../tokens.ts";

const SplitDivider = nativeComponent<{
  readonly splitId: string;
  readonly axis: "row" | "column";
  readonly dividerIndex: number;
}>("sigo.divider", {
  props: ["splitId", "axis", "dividerIndex"],
});

export interface SplitTreeProps {
  readonly layout: Accessor<LayoutShellSnapshot>;
  readonly snapshot?: Accessor<ShellSnapshot>;
  readonly stageHidden?: Accessor<boolean>;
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

function PaneStageSlot(props: {
  readonly paneId: string;
  readonly layout: Accessor<LayoutShellSnapshot>;
  readonly snapshot?: Accessor<ShellSnapshot>;
  readonly stageHidden?: Accessor<boolean>;
}) {
  const rect = computed<StagePaneRectVm | undefined>(() =>
    props.layout().stagePanes?.find((entry) => entry.paneId === props.paneId),
  );
  const fillsStage = computed(() => {
    const current = rect();
    if (!current || !current.visible) return false;
    return current.zoomed || (props.layout().stagePanes?.length ?? 0) === 1;
  });
  const slotVisible = computed(() => (rect()?.visible ?? true) && !props.stageHidden?.());
  const slotHidden = computed(() => !slotVisible());

  return (
    <View
      testID={`pane-stage-slot-${props.paneId}`}
      class="overflow-hidden"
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
      <PaneChrome
        paneId={props.paneId}
        layout={props.layout}
        stageHidden={slotHidden}
        {...(props.snapshot ? { snapshot: props.snapshot } : {})}
      />
    </View>
  );
}

function DividerStageSlot(props: {
  readonly entryKey: string;
  readonly layout: Accessor<LayoutShellSnapshot>;
  readonly stageHidden?: Accessor<boolean>;
}) {
  const tokens = computed(() => workbenchTokens(props.layout().theme));
  const divider = computed<StageDividerRectVm | undefined>(() =>
    props.layout().stageDividers?.find((entry) => dividerKey(entry) === props.entryKey),
  );
  const splitId = computed(() => divider()?.splitId ?? "");
  const axis = computed<"row" | "column">(() => (divider()?.axis === "column" ? "column" : "row"));
  const dividerIndex = computed(() => divider()?.dividerIndex ?? 0);
  const visible = computed(() => Boolean(divider()) && !props.stageHidden?.());

  return (
    <SplitDivider
      testID={`split-divider-${splitId()}-${dividerIndex()}`}
      splitId={splitId()}
      axis={axis()}
      dividerIndex={dividerIndex()}
      style={{
        position: "absolute",
        left: divider()?.x ?? 0,
        top: divider()?.y ?? 0,
        width: divider()?.width ?? 0,
        height: divider()?.height ?? 0,
        backgroundColor: tokens().lineHair,
        visibility: visible() ? "visible" : "hidden",
        pointerEvents: visible() ? "auto" : "none",
      }}
    />
  );
}

function createStageSizeReporter(): (event: {
  readonly bounds: { readonly size: { readonly width: number; readonly height: number } };
}) => void {
  let lastWidth = 0;
  let lastHeight = 0;
  return (event) => {
    const { width, height } = event.bounds.size;
    if (width <= 0 || height <= 0) return;
    if (Math.abs(width - lastWidth) < 0.5 && Math.abs(height - lastHeight) < 0.5) {
      return;
    }
    lastWidth = width;
    lastHeight = height;
    void SigoLayout.dispatch(JSON.stringify({ type: "setStageSize", width, height }));
  };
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

/**
 * Flat absolutely-positioned pane stage driven by Rust-solved geometry from `sigo-layout-machine`
 * (ADR-0087 section 4, SIGO-1117, `DP-052`, `DP-073`, `DP-074`, `DP-076`).
 *
 * - Panes are keyed by stable `paneId` via `<Each>` in insertion-stable order so split (including
 *   left/up), close-sibling, Zoom/unzoom, and Web-tab switches never unmount, reorder, or recreate
 *   `sigo.pane` instances or render threads.
 * - TSX never parses `activeTreeJson`; Rust solves all pane and divider rectangles.
 * - Live `sigo.divider` drags update AppKit `NSView` frames and present inside a main-thread
 *   `CATransaction` with 0 QuickJS commits per frame.
 */
export function SplitTree(props: SplitTreeProps) {
  const tokens = computed(() => workbenchTokens(props.layout().theme));
  const handleStageLayout = createStageSizeReporter();
  const paneIds = createStableKeySelector(
    () => props.layout().stagePanes ?? [],
    (entry) => entry.paneId,
    true,
  );
  const dividerKeys = createStableKeySelector(
    () => props.layout().stageDividers ?? [],
    (entry) => dividerKey(entry),
  );
  const isEmpty = computed(() => paneIds().length === 0);

  return (
    <View
      testID="workbench-split-tree"
      class="relative flex-1 overflow-hidden"
      onLayout={handleStageLayout}
    >
      <Each of={paneIds()} key={(id) => id}>
        {(paneId) => (
          <PaneStageSlot
            paneId={paneId()}
            layout={props.layout}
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
            {...(props.stageHidden ? { stageHidden: props.stageHidden } : {})}
          />
        )}
      </Each>
      {() =>
        isEmpty() ? (
          <View
            testID="workbench-empty-state"
            class="absolute inset-0 flex-1 items-center justify-center gap-2"
          >
            <Text style={{ color: tokens().fg }}>No open terminals</Text>
            <Text style={{ color: tokens().fgMuted }}>
              Create a terminal or Space from the header menu.
            </Text>
          </View>
        ) : null
      }
    </View>
  );
}
