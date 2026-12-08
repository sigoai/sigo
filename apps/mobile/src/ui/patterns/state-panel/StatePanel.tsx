// State panel: centered placeholder message when a list or section has no rows to render.
// Shared by empty states, text loading states, and read failure + retry; `fill` expands to fill the parent for full-screen use.
import { Text, View } from "react-native";

import { RetryRow } from "../retry-row/RetryRow.tsx";

type StatePanelSize = "md" | "sm";
type StatePanelTone = "neutral" | "destructive";

interface StatePanelProps {
  readonly testID: string;
  readonly message: string;
  readonly title?: string | undefined;
  readonly tone?: StatePanelTone;
  readonly size?: StatePanelSize;
  readonly fill?: boolean;
  readonly onRetry?: (() => void) | undefined;
  readonly isRetrying?: boolean | undefined;
  readonly retryLabel?: string | undefined;
}

const SIZE_FRAME: Record<StatePanelSize, string> = {
  md: "gap-3 px-4 py-10",
  sm: "gap-2 px-4 py-6",
};
const SIZE_MESSAGE: Record<StatePanelSize, string> = {
  md: "text-body",
  sm: "text-label",
};
const TONE_MESSAGE: Record<StatePanelTone, string> = {
  neutral: "text-fg-muted",
  destructive: "text-danger",
};

export function StatePanel({
  testID,
  message,
  title,
  tone = "neutral",
  size = "md",
  fill = false,
  onRetry,
  isRetrying,
  retryLabel,
}: StatePanelProps) {
  const alerting = onRetry !== undefined || tone === "destructive";
  return (
    <View
      testID={testID}
      className={`items-center ${fill ? "flex-1 justify-center gap-3 px-8 py-16" : SIZE_FRAME[size]}`}
    >
      {title === undefined ? null : (
        <Text
          accessibilityRole={alerting ? "alert" : undefined}
          accessibilityLiveRegion={alerting ? "assertive" : undefined}
          className="text-center text-title font-bold text-fg"
        >
          {title}
        </Text>
      )}
      <Text
        accessibilityRole={alerting && title === undefined ? "alert" : undefined}
        accessibilityLiveRegion={alerting && title === undefined ? "assertive" : undefined}
        className={`text-center font-normal ${SIZE_MESSAGE[size]} ${TONE_MESSAGE[tone]}`}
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
