import { type Accessor, View } from "nsh";

import { Button } from "../ui/index.ts";

export interface LineRange {
  readonly start: number;
  readonly end: number;
}

export interface FileSelectionToolbarProps {
  readonly targetTerminalName: Accessor<string>;
  readonly onSend: () => void;
  readonly onCopy: () => void;
}

/** Actions for the selected lines of `FilePeek` (`FilePeek.dc.html` `peek=selection`). */
export function FileSelectionToolbar(props: FileSelectionToolbarProps) {
  return (
    <View
      testID="file-peek-selection-toolbar"
      role="toolbar"
      accessibilityLabel="Selection actions"
      class="absolute right-4 bottom-4 p-1 flex-row items-center gap-1 rounded-(--radius-capsule) bg-surface-popover border border-line-overlay"
    >
      <Button
        testID="file-peek-send-selection"
        size="sm"
        variant="primary"
        accessibilityLabel={`Send to ${props.targetTerminalName()}`}
        onPress={props.onSend}
      >
        {`Send to ${props.targetTerminalName()}`}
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
