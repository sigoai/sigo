import { type Accessor, View } from "nsh";

import { CARD_CLASS } from "../ui/index.ts";
import {
  CARD_GAP,
  PANES_TOP,
  type RightRailPresentation,
  RIGHT_RAIL_WIDTH,
} from "./narrow-window.ts";
import { PageVeil } from "./PageVeil.tsx";
import type { DeskShellRightRailSlot } from "./slots.ts";

export interface DeskRightRailHostProps {
  readonly mode: Accessor<RightRailPresentation>;
  /** Left edge of the page, for the veil over it. */
  readonly pageLeft: Accessor<number>;
  readonly onClose: () => void;
  readonly slot?: DeskShellRightRailSlot;
}

/**
 * The Files card beside the panes, below the tabs, so the button that opened it also closes it. In
 * a narrow window it lies over the panes (decisions 0159 and 0179, rule M15).
 */
export function DeskRightRailHost(props: DeskRightRailHostProps) {
  const card = (mode: "inline" | "overlay") => (
    <View
      role="region"
      accessibilityLabel="Files"
      class={`h-full bg-surface-pane ${CARD_CLASS} ${mode === "overlay" ? "shadow-lg" : ""}`}
      style={{ width: RIGHT_RAIL_WIDTH - CARD_GAP }}
    >
      {props.slot?.content?.({ mode: () => mode, onClose: props.onClose })}
    </View>
  );
  return (
    <>
      {() => {
        const mode = props.mode();
        if (mode === "closed") return null;
        if (mode === "inline") {
          return (
            <View
              testID="desk-right-rail-inline"
              class="h-full shrink-0 pr-2 pb-2"
              style={{ width: RIGHT_RAIL_WIDTH, paddingTop: PANES_TOP }}
            >
              {card("inline")}
            </View>
          );
        }
        return (
          <View
            testID="desk-right-rail-overlay"
            class="absolute right-0 bottom-0 z-30 pr-2 pb-2 flex-row justify-end"
            style={{ top: PANES_TOP, left: props.pageLeft() }}
            onKeyDown={(event) => {
              if (event.key === "Escape") props.onClose();
            }}
          >
            <PageVeil
              testID="desk-right-rail-veil"
              label="Close Files"
              class="top-0 left-0 right-2 bottom-2"
              onPress={props.onClose}
            />
            {card("overlay")}
          </View>
        );
      }}
    </>
  );
}
