import { type Accessor, Text, View } from "nsh";

import type { PaneViewMode } from "./types.ts";

export interface PaneViewToggleProps {
  readonly paneId: string;
  readonly mode: Accessor<PaneViewMode>;
  readonly theme?: Accessor<string>;
  readonly onChange: (mode: PaneViewMode) => void;
}

/**
 * Segmented `Terminal | Chat` view toggle placed in the pane header (`MainChat.dc.html`).
 * Swaps same-pane visibility without unmounting the terminal surface (< 100 ms; ADR-0086, ADR-0087).
 */
export function PaneViewToggle(props: PaneViewToggleProps) {
  return (
    <View
      testID={`pane-view-toggle-${props.paneId}`}
      class="flex-row items-center rounded-(--radius-row) border border-line-hair bg-fill-faint p-0.5"
    >
      {() => {
        const current = props.mode();
        return (
          <View class="flex-row items-center gap-0.5">
            <View
              testID={`pane-view-terminal-${props.paneId}`}
              role="button"
              class={`rounded-(--radius-row) px-2 py-0.5 ${current === "terminal" ? "bg-fill-selected" : "bg-fill-faint"}`}
              onPress={() => props.onChange("terminal")}
            >
              <Text class={current === "terminal" ? "text-fg" : "text-fg-muted"}>Terminal</Text>
            </View>
            <View
              testID={`pane-view-chat-${props.paneId}`}
              role="button"
              class={`rounded-(--radius-row) px-2 py-0.5 ${current === "chat" ? "bg-fill-selected" : "bg-fill-faint"}`}
              onPress={() => props.onChange("chat")}
            >
              <Text class={current === "chat" ? "text-fg" : "text-fg-muted"}>Chat</Text>
            </View>
          </View>
        );
      }}
    </View>
  );
}
