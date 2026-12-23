import { Text, View } from "nsh";

import { Button } from "../ui/index.ts";

export interface FileReadErrorProps {
  readonly testID: string;
  readonly detail: string;
  readonly onRetry: () => void;
}

const TITLE = "Could not open this file";

/**
 * Error state of `FilePeek` and file panes (`FilePeek.dc.html` `peek=error|paneError`): what
 * failed, the next step, and `Try again` for the same request.
 */
export function FileReadError(props: FileReadErrorProps) {
  return (
    <View
      testID={props.testID}
      role="alert"
      accessibilityLabel={`${TITLE}. ${props.detail}`}
      class="flex-1 flex-col items-center justify-center gap-1 p-6"
    >
      <Text class="text-(--text-body-sm) font-medium text-fg select-none">{TITLE}</Text>
      <Text class="max-w-[360px] text-center text-(--text-label) text-fg-muted">
        {props.detail}
      </Text>
      <View class="pt-3">
        <Button
          testID={`${props.testID}-retry`}
          size="sm"
          variant="secondary"
          accessibilityLabel="Try again"
          onPress={props.onRetry}
        >
          Try again
        </Button>
      </View>
    </View>
  );
}
