// Retry row: "Retry" button + in-flight announcement. Shared by StatePanel, ErrorCard, and DegradedNotice.
// Uses a separate live-region text while retrying instead of changing the button label, because the button's accessibilityLabel overrides child text.
import { Text, View } from "react-native";

import { Button } from "../../primitives/button/Button.tsx";

export interface RetryRowProps {
  readonly onRetry: () => void;
  readonly isRetrying?: boolean | undefined;
  /** Specific accessibility label (to disambiguate multiple retries on one screen); defaults to the button label if omitted. */
  readonly accessibilityLabel?: string | undefined;
  readonly testID?: string | undefined;
}

export function RetryRow({
  onRetry,
  isRetrying = false,
  accessibilityLabel,
  testID,
}: RetryRowProps) {
  return (
    <View className="flex-row items-center gap-2">
      {isRetrying ? (
        <Text
          testID={testID === undefined ? undefined : `${testID}-status`}
          accessibilityLiveRegion="polite"
          className="text-label text-fg-subtle"
        >
          Retrying…
        </Text>
      ) : null}
      <Button
        testID={testID}
        accessibilityLabel={accessibilityLabel}
        onPress={onRetry}
        disabled={isRetrying}
        variant="secondary"
        size="regular"
      >
        Retry
      </Button>
    </View>
  );
}
