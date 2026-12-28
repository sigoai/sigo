import { type Accessor, View } from "nsh";
import { ResizablePanel, ResizablePanelGroup } from "nsh/base";

import { CARD_CLASS } from "../ui/index.ts";
import {
  CARD_GAP,
  FILES_MIN_WIDTH,
  PANES_TOP,
  type RightRailPresentation,
} from "./narrow-window.ts";
import { PageVeil } from "./PageVeil.tsx";
import type { DeskShellRightRailSlot } from "./slots.ts";

export interface DeskRightRailHostProps {
  readonly mode: Accessor<RightRailPresentation>;
  readonly width: Accessor<number>;
  readonly maxWidth: Accessor<number>;
  /** The edge was let go at `width`. */
  readonly onResize: (width: number) => void;
  /** Left edge of the page, for the veil over it. */
  readonly pageLeft: Accessor<number>;
  readonly onClose: () => void;
  readonly slot?: DeskShellRightRailSlot;
}

/**
 * The Files card beside the panes, below the tabs, so the button that opened it also closes it. In
 * a narrow window it lies over the panes (decisions 0159 and 0179, rule M15).
 *
 * Its left edge can be dragged. Meanwhile only the card moves, over the room that is kept for it,
 * so a program in a pane hears of one new size, when the edge is let go.
 */
export function DeskRightRailHost(props: DeskRightRailHostProps) {
  const card = (mode: "inline" | "overlay") => (
    <View
      testID="desk-right-rail-card"
      role="region"
      accessibilityLabel="Files"
      class={`h-full w-full bg-surface-pane ${CARD_CLASS} ${mode === "overlay" ? "shadow-lg" : ""}`}
    >
      {props.slot?.content?.({ mode: () => mode, onClose: props.onClose })}
    </View>
  );
  const resizable = (mode: "inline" | "overlay") => (
    <ResizablePanelGroup
      handleAccessibilityLabel="Resize Files"
      handleClass="w-[2px] my-3 rounded-(--radius-capsule) group-hover:bg-line-control group-active:bg-accent group-focus-visible:bg-accent"
      style={{ pointerEvents: "box-none" }}
    >
      <ResizablePanel style={{ pointerEvents: "none" }} />
      {/* The edge that is dragged is in the middle of the gap. */}
      <ResizablePanel
        fixed
        size={props.width() + CARD_GAP / 2}
        minSize={FILES_MIN_WIDTH + CARD_GAP / 2}
        maxSize={props.maxWidth() + CARD_GAP / 2}
        style={{ paddingLeft: CARD_GAP / 2 }}
        onResize={({ size }) => props.onResize(Math.round(size - CARD_GAP / 2))}
      >
        {card(mode)}
      </ResizablePanel>
    </ResizablePanelGroup>
  );
  return (
    <>
      {() => {
        const mode = props.mode();
        if (mode === "closed") return null;
        return (
          <>
            <If when={mode === "inline"}>
              <View class="shrink-0" style={{ width: props.width() + CARD_GAP }} />
            </If>
            <View
              testID={`desk-right-rail-${mode}`}
              class="absolute right-0 bottom-0 z-30 pr-2 pb-2"
              style={{ top: PANES_TOP, left: props.pageLeft(), pointerEvents: "box-none" }}
              onKeyDown={(event) => {
                if (mode === "overlay" && event.key === "Escape") props.onClose();
              }}
            >
              <If when={mode === "overlay"}>
                <PageVeil
                  testID="desk-right-rail-veil"
                  label="Close Files"
                  class="top-0 left-0 right-2 bottom-2"
                  onPress={props.onClose}
                />
              </If>
              {resizable(mode)}
            </View>
          </>
        );
      }}
    </>
  );
}
