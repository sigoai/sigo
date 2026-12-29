import { Text, View } from "react-native";

import { Button } from "../ui/index.ts";

/** A computer that this phone cannot open: why, and the way to its own page. */
export function ComputerUnreachable({
  name,
  reason,
  onOpen,
  testID,
}: {
  name: string;
  reason: string;
  onOpen: () => void;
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
        <Text className="text-body font-semibold text-fg">{name}</Text>
        <Text className="text-label text-fg-muted">{reason}</Text>
      </View>
      <Button size="small" variant="secondary" onPress={onOpen}>
        Open
      </Button>
    </View>
  );
}
