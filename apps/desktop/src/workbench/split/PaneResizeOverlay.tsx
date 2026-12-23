import { type Accessor, computed, Text, View } from "nsh";
import type {
  LayoutShellSnapshot,
  PaneResizeDividerVm,
  StageDividerRectVm,
  StagePaneRectVm,
} from "sigo-native";

import { Icon, type IconName } from "../../ui/index.ts";

export interface PaneResizeOverlayProps {
  readonly layout: Accessor<LayoutShellSnapshot>;
}

const LABEL_WIDTH = 140;
const LABEL_HEIGHT = 28;
/** The line keeps this far from the rounded corners at both ends of its divider. */
const LINE_INSET = 12;

interface ResizeHandle {
  readonly key: string;
  readonly divider: PaneResizeDividerVm;
  readonly rect: StageDividerRectVm;
  readonly pane: StagePaneRectVm;
}

/** What screen readers say about a divider, also after each key press. */
function handleLabel({ divider, rect }: ResizeHandle): string {
  const [first, second] = rect.axis === "column" ? ["Top", "bottom"] : ["Left", "right"];
  const smallest = divider.firstSmallest || divider.secondSmallest ? ", smallest size" : "";
  return `${first} ${divider.firstPercent}%, ${second} ${divider.secondPercent}%${smallest}`;
}

/** The arrows of a divider; at the smallest size the arrow runs into a bar. */
function handleIcons({
  divider,
  rect,
}: ResizeHandle): readonly [before: IconName, after: IconName] {
  return rect.axis === "column"
    ? [
        divider.firstSmallest ? "arrow-up-to-line" : "arrow-up",
        divider.secondSmallest ? "arrow-down-to-line" : "arrow-down",
      ]
    : [
        divider.firstSmallest ? "arrow-left-to-line" : "arrow-left",
        divider.secondSmallest ? "arrow-right-to-line" : "arrow-right",
      ];
}

function lineRect({ divider, rect }: ResizeHandle) {
  const thickness = divider.active ? 3 : 2;
  return rect.axis === "column"
    ? {
        left: rect.x + LINE_INSET,
        top: rect.y + (rect.height - thickness) / 2,
        width: Math.max(0, rect.width - 2 * LINE_INSET),
        height: thickness,
      }
    : {
        left: rect.x + (rect.width - thickness) / 2,
        top: rect.y + LINE_INSET,
        width: thickness,
        height: Math.max(0, rect.height - 2 * LINE_INSET),
      };
}

/** At the middle of the edge the pane has there, so the shares stay next to the pane. */
function labelRect({ rect, pane }: ResizeHandle) {
  const [x, y] =
    rect.axis === "column"
      ? [pane.x + pane.width / 2, rect.y + rect.height / 2]
      : [rect.x + rect.width / 2, pane.y + pane.height / 2];
  return {
    left: Math.max(4, x - LABEL_WIDTH / 2),
    top: Math.max(4, y - LABEL_HEIGHT / 2),
    width: LABEL_WIDTH,
    height: LABEL_HEIGHT,
  };
}

function DividerHandle(props: { readonly handle: ResizeHandle }) {
  const active = () => props.handle.divider.active;
  const text = () => (active() ? "font-semibold text-fg" : "text-fg-muted");
  const tone = (smallest: boolean) => (active() && !smallest ? "default" : "muted");

  return (
    <>
      <View
        class={`rounded-(--radius-capsule) pointer-events-none ${
          active() ? "bg-accent" : "bg-line-control"
        }`}
        style={{ position: "absolute", pointerEvents: "none", ...lineRect(props.handle) }}
      />
      <View
        class="items-center justify-center pointer-events-none"
        style={{ position: "absolute", pointerEvents: "none", ...labelRect(props.handle) }}
      >
        <View
          testID={`pane-resize-handle-${props.handle.rect.axis}`}
          role="status"
          accessible={true}
          accessibilityLiveRegion="polite"
          accessibilityLabel={handleLabel(props.handle)}
          class={`h-[28px] flex-row items-center gap-2 px-2.5 rounded-(--radius-capsule) bg-surface-popover border shadow-md select-none ${
            active() ? "border-accent" : "border-line-overlay"
          }`}
        >
          <Icon
            name={handleIcons(props.handle)[0]}
            size="xs"
            tone={tone(props.handle.divider.firstSmallest)}
          />
          <Text class={`text-(--text-label) ${text()}`}>
            {`${props.handle.divider.firstPercent}%`}
          </Text>
          <View class="w-px h-3 bg-line-overlay-divider" />
          <Text class={`text-(--text-label) ${text()}`}>
            {`${props.handle.divider.secondPercent}%`}
          </Text>
          <Icon
            name={handleIcons(props.handle)[1]}
            size="xs"
            tone={tone(props.handle.divider.secondSmallest)}
          />
        </View>
      </View>
    </>
  );
}

/**
 * The dividers the arrow keys move in Resize mode, each with its two arrows and both shares
 * (`DeskPaneResize.dc.html`, Decision 0179). It never takes the pointer: `sigo-native` reads the
 * keys and clicks of the mode.
 */
export function PaneResizeOverlay(props: PaneResizeOverlayProps) {
  const handles = computed<readonly ResizeHandle[]>(() => {
    const { paneResize, stageDividers, stagePanes } = props.layout();
    const pane = stagePanes?.find((entry) => entry.paneId === paneResize?.paneId);
    if (!paneResize?.paneId || !pane) return [];
    return paneResize.dividers.flatMap((divider) => {
      const rect = stageDividers?.find(
        (entry) => entry.splitId === divider.splitId && entry.dividerIndex === divider.dividerIndex,
      );
      return rect
        ? [{ key: `${divider.splitId}:${divider.dividerIndex}`, divider, rect, pane }]
        : [];
    });
  });
  return (
    <Each of={handles()} key={(handle) => handle.key}>
      {(handle) => <DividerHandle handle={handle()} />}
    </Each>
  );
}
