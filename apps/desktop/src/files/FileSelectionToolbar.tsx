import { type Accessor, computed, View } from "nsh";

import { Button, glassClass, glassStyle } from "../ui/index.ts";
import { NO_TERMINAL_REASON } from "./terminal-actions.ts";

export interface LineRange {
  readonly start: number;
  readonly end: number;
}

export interface FileSelectionToolbarProps {
  /** Terminal the lines go to, `null` when there is none. */
  readonly target: Accessor<string | null>;
  readonly onSend: () => void;
  readonly onCopy: () => void;
}

/** Actions for the selected lines of `FilePeek` (`FilePeek.dc.html` `peek=selection`). */
export function FileSelectionToolbar(props: FileSelectionToolbarProps) {
  const sendLabel = computed(() => {
    const name = props.target();
    return name === null ? NO_TERMINAL_REASON : `Send to ${name}`;
  });
  return (
    <View
      testID="file-peek-selection-toolbar"
      role="toolbar"
      accessibilityLabel="Selection actions"
      class={`absolute right-4 bottom-4 p-1 flex-row items-center gap-1 rounded-(--radius-capsule) ${glassClass("bg-surface-popover border border-line-overlay")}`}
      style={glassStyle()}
    >
      <Button
        testID="file-peek-send-selection"
        size="sm"
        variant="primary"
        disabled={props.target() === null}
        accessibilityLabel={sendLabel()}
        onPress={props.onSend}
      >
        {sendLabel()}
      </Button>
      <Button
        testID="file-peek-copy-selection"
        size="sm"
        variant="ghost"
        accessibilityLabel="Copy selection"
        onPress={props.onCopy}
      >
        Copy
      </Button>
    </View>
  );
}
