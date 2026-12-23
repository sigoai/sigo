import { type Accessor, View } from "nsh";

import { CARD_CLASS } from "../ui/index.ts";
import { CARD_GAP, type RightRailPresentation, RIGHT_RAIL_WIDTH } from "./narrow-window.ts";
import type { DeskShellRightRailSlot } from "./slots.ts";

export interface DeskRightRailHostProps {
  readonly mode: Accessor<RightRailPresentation>;
  readonly onClose: () => void;
  readonly slot?: DeskShellRightRailSlot;
}

/** The Files card beside the panes, or over them in a narrow window (decisions 0159 and 0168). */
export function DeskRightRailHost(props: DeskRightRailHostProps) {
  const card = (mode: "inline" | "overlay") => (
    <View
      role="region"
      accessibilityLabel="Files sidebar"
      class={`h-full bg-surface-pane ${CARD_CLASS}`}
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
              class="h-full shrink-0 py-2 pr-2"
              style={{ width: RIGHT_RAIL_WIDTH }}
            >
              {card("inline")}
            </View>
          );
        }
        return (
          <View
            testID="desk-right-rail-overlay"
            class="absolute inset-0 z-30 p-2 flex-row justify-end"
            onKeyDown={(event) => {
              if (event.key === "Escape") props.onClose();
            }}
          >
            <View
              testID="desk-right-rail-scrim"
              role="button"
              accessibilityLabel="Close Files sidebar"
              class="absolute inset-0 bg-fill-scrim"
              onPress={props.onClose}
            />
            {card("overlay")}
          </View>
        );
      }}
    </>
  );
}
