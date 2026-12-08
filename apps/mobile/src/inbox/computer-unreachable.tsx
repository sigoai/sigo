import { Text, View } from "react-native";

import { Button } from "../ui/index.ts";

/**
 * Unreachable computer banner (IOSStateOffline): top card in Inbox with hollow dot + "<computer> unreachable" + reason, and "Retry" on the right.
 * Uses the card-plain surface token (gray card on white background in light mode, matching dark tier in dark mode) with status-idle stroke for the dot.
 */
export function ComputerUnreachable({
  name,
  reason,
  onRetry,
  testID,
}: {
  name: string;
  reason: string;
  onRetry: () => void;
  testID?: string;
}) {
  return (
    <View
      accessibilityRole="summary"
      testID={testID}
      className="flex-row items-start gap-3 rounded-grouped bg-surface-card-plain px-4 py-banner-pad"
    >
      <View className="mt-dot-offset h-2.5 w-2.5 rounded-full border-2 border-status-idle" />
      <View className="flex-1 gap-line-gap">
        <Text className="text-body font-semibold text-fg">{`${name} unreachable`}</Text>
        <Text className="text-label text-fg-muted">{reason}</Text>
      </View>
      <Button size="small" variant="secondary" onPress={onRetry}>
        Retry
      </Button>
    </View>
  );
}
