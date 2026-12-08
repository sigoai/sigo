// Degraded notice: a single row with icon, message, and retry action when content is still present but partially stale or unavailable.
import { Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { RetryRow } from "../retry-row/RetryRow.tsx";

interface DegradedNoticeProps {
  readonly testID: string;
  readonly message: string;
  readonly onRetry?: (() => void) | undefined;
  readonly isRetrying?: boolean | undefined;
  readonly retryLabel?: string | undefined;
  readonly className?: string | undefined;
}

export function DegradedNotice({
  testID,
  message,
  onRetry,
  isRetrying,
  retryLabel,
  className,
}: DegradedNoticeProps) {
  const colors = useThemeColors();
  return (
    <View
      testID={testID}
      className={`flex-row items-center gap-2.5 rounded-card bg-fill-regular px-3 py-2.5 ${className ?? ""}`}
    >
      <Icon name="alert-circle-outline" size={18} color={colors.fgSubtle} />
      <Text
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
        className="min-w-0 flex-1 text-label font-normal text-fg-muted"
      >
        {message}
      </Text>
      {onRetry === undefined ? null : (
        <RetryRow
          testID={`${testID}-retry`}
          onRetry={onRetry}
          isRetrying={isRetrying}
          accessibilityLabel={retryLabel}
        />
      )}
    </View>
  );
}
