import { type Accessor, Text, View } from "nsh";

import { chatTokens } from "./tokens.ts";
import type { PaneViewMode } from "./types.ts";

export interface PaneViewToggleProps {
  readonly paneId: string;
  readonly mode: Accessor<PaneViewMode>;
  readonly theme: Accessor<string>;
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
      class="flex-row items-center rounded p-0.5"
      style={{
        backgroundColor: chatTokens(props.theme()).fillFaint,
        borderWidth: 1,
        borderColor: chatTokens(props.theme()).lineHair,
        borderRadius: chatTokens(props.theme()).radiusRow,
      }}
    >
      {() => {
        const current = props.mode();
        const t = chatTokens(props.theme());
        return (
          <View class="flex-row items-center gap-0.5">
            <View
              testID={`pane-view-terminal-${props.paneId}`}
              role="button"
              class="rounded px-2 py-0.5"
              style={{
                backgroundColor: current === "terminal" ? t.fillSelected : t.fillFaint,
                borderRadius: t.radiusRow,
              }}
              onPress={() => props.onChange("terminal")}
            >
              <Text style={{ color: current === "terminal" ? t.fg : t.fgMuted }}>Terminal</Text>
            </View>
            <View
              testID={`pane-view-chat-${props.paneId}`}
              role="button"
              class="rounded px-2 py-0.5"
              style={{
                backgroundColor: current === "chat" ? t.fillSelected : t.fillFaint,
                borderRadius: t.radiusRow,
              }}
              onPress={() => props.onChange("chat")}
            >
              <Text style={{ color: current === "chat" ? t.fg : t.fgMuted }}>Chat</Text>
            </View>
          </View>
        );
      }}
    </View>
  );
}
