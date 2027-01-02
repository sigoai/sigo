import { type Accessor, type JSX, View } from "nsh";
import { ResizablePanel, ResizablePanelGroup } from "nsh/base";

import { CARD_CLASS } from "../ui/index.ts";
import {
  CARD_GAP,
  FILES_MIN_WIDTH,
  MIN_STAGE_WIDTH_FOR_PUSH,
  PANES_TOP,
  type RightRailPresentation,
} from "./narrow-window.ts";
import { PageVeil } from "./PageVeil.tsx";
import type { DeskShellRightRailSlot } from "./slots.ts";

/** Width of `ResizablePanelGroup`'s own 1pt boundary slot between two visible panels. */
const HANDLE_WIDTH = 1;
/** Leading space inside the Files panel so the 1pt handle sits in the middle of `CARD_GAP`. */
const HANDLE_TRAILING_GAP = CARD_GAP / 2 - HANDLE_WIDTH;
/** Total non-card width inside the inline Files panel: leading half-gap plus outer right margin. */
const INLINE_RAIL_CHROME = HANDLE_TRAILING_GAP + CARD_GAP;
/** Minimum width of the main stage panel so panes never shrink below `MIN_STAGE_WIDTH_FOR_PUSH`. */
const STAGE_MIN_WIDTH = MIN_STAGE_WIDTH_FOR_PUSH + CARD_GAP + CARD_GAP / 2;
/** Resize indicator matching Bot home (`.bot-page-resize`): 2px pill visible on hover, focus, or drag. */
const HANDLE_CLASS =
  "w-[2px] rounded-(--radius-capsule) bg-line-focus opacity-0 group-hover:opacity-70 group-active:opacity-70 group-focus-visible:opacity-70";
const HANDLE_INSET = 12;

export interface DeskRightRailHostProps {
  readonly mode: Accessor<RightRailPresentation>;
  readonly width: Accessor<number>;
  readonly maxWidth: Accessor<number>;
  /** The edge was let go at `width`. */
  readonly onResize: (width: number) => void;
  /** The sidebar is open beside the stage, so the stage reaches over its trailing gap. */
  readonly besideSidebar?: Accessor<boolean>;
  /** Left edge of the page, for the veil over it. */
  readonly pageLeft: Accessor<number>;
  readonly onClose: () => void;
  readonly slot?: DeskShellRightRailSlot;
  /** Main stage rendered beside the inline Files card inside one `ResizablePanelGroup`. */
  readonly children: JSX.Element;
}

/**
 * The Files card beside the panes, below the tabs, so the button that opened it also closes it. In
 * a narrow window it lies over the panes (decisions 0159, 0179 and 0222, rule M15).
 *
 * Inline, the main stage and the Files card share one `ResizablePanelGroup` so dragging the divider
 * resizes both sides frame-by-frame in native layout (matching Bot home), then commits the final
 * width on release.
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

  return (
    <>
      <View
        class="relative flex-1 overflow-hidden"
        style={{ marginLeft: props.besideSidebar?.() ? -CARD_GAP : 0 }}
      >
        <ResizablePanelGroup
          handleAccessibilityLabel="Resize Files"
          handleClass={HANDLE_CLASS}
          handleStyle={{
            marginTop: PANES_TOP + HANDLE_INSET,
            marginBottom: CARD_GAP + HANDLE_INSET,
          }}
        >
          <ResizablePanel minSize={STAGE_MIN_WIDTH}>{props.children}</ResizablePanel>
          <ResizablePanel
            visible={props.mode() === "inline"}
            fixed
            size={props.width() + INLINE_RAIL_CHROME}
            minSize={FILES_MIN_WIDTH + INLINE_RAIL_CHROME}
            maxSize={props.maxWidth() + INLINE_RAIL_CHROME}
            onResize={({ size }) => props.onResize(Math.round(size - INLINE_RAIL_CHROME))}
          >
            {() =>
              props.mode() === "inline" ? (
                <View
                  testID="desk-right-rail-inline"
                  class="size-full"
                  style={{
                    paddingTop: PANES_TOP,
                    paddingLeft: HANDLE_TRAILING_GAP,
                    paddingRight: CARD_GAP,
                    paddingBottom: CARD_GAP,
                  }}
                >
                  {card("inline")}
                </View>
              ) : null
            }
          </ResizablePanel>
        </ResizablePanelGroup>
      </View>

      {() =>
        props.mode() === "overlay" ? (
          <View
            testID="desk-right-rail-overlay"
            class="absolute right-0 bottom-0 z-30"
            style={{
              top: PANES_TOP,
              left: props.pageLeft(),
              paddingRight: CARD_GAP,
              paddingBottom: CARD_GAP,
              pointerEvents: "box-none",
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") props.onClose();
            }}
          >
            <PageVeil
              testID="desk-right-rail-veil"
              label="Close Files"
              class="top-0 left-0 right-1 bottom-1"
              onPress={props.onClose}
            />
            <ResizablePanelGroup
              handleAccessibilityLabel="Resize Files"
              handleClass={HANDLE_CLASS}
              handleStyle={{ marginTop: HANDLE_INSET, marginBottom: HANDLE_INSET }}
              style={{ pointerEvents: "box-none" }}
            >
              <ResizablePanel style={{ pointerEvents: "none" }} />
              <ResizablePanel
                fixed
                size={props.width() + HANDLE_TRAILING_GAP}
                minSize={FILES_MIN_WIDTH + HANDLE_TRAILING_GAP}
                maxSize={props.maxWidth() + HANDLE_TRAILING_GAP}
                style={{ paddingLeft: HANDLE_TRAILING_GAP }}
                onResize={({ size }) => props.onResize(Math.round(size - HANDLE_TRAILING_GAP))}
              >
                {card("overlay")}
              </ResizablePanel>
            </ResizablePanelGroup>
          </View>
        ) : null
      }
    </>
  );
}
