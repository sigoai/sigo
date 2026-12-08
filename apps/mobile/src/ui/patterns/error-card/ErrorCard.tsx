// Terminal failure card: offline icon + danger message + optional hint + retry row (with in-flight state).
import { Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { Card } from "../../primitives/card/Card.tsx";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { RetryRow } from "../retry-row/RetryRow.tsx";

type ErrorCardVariant = "plain" | "card";

interface ErrorCardProps {
  readonly testID: string;
  readonly message: string;
  readonly hint?: string | undefined;
  readonly onRetry: () => void;
  readonly isRetrying?: boolean | undefined;
  readonly retryLabel?: string | undefined;
  readonly variant?: ErrorCardVariant;
  readonly className?: string | undefined;
}

export function ErrorCard({
  testID,
  message,
  hint,
  onRetry,
  isRetrying,
  retryLabel,
  variant = "plain",
  className,
}: ErrorCardProps) {
  const colors = useThemeColors();
  const body = (
    <>
      <Icon name="cloud-offline-outline" size={22} color={colors.fgSubtle} />
      <Text
        accessibilityRole="alert"
        accessibilityLiveRegion="assertive"
        className="text-center text-body font-normal text-danger"
      >
        {message}
      </Text>
      {hint === undefined ? null : (
        <Text className="text-center text-label font-normal text-fg-subtle">{hint}</Text>
      )}
      <RetryRow
        testID={`${testID}-retry`}
        onRetry={onRetry}
        isRetrying={isRetrying}
        accessibilityLabel={retryLabel}
      />
    </>
  );

  if (variant === "card") {
    return (
      <Card testID={testID} className={className ?? ""}>
        <View className="items-center gap-2 py-2">{body}</View>
      </Card>
    );
  }
  return (
    <View testID={testID} className={`items-center gap-2 py-10 ${className ?? ""}`}>
      {body}
    </View>
  );
}
