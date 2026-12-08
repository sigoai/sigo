// List section header (group label + count): iOS follows the IOSInbox board (600 weight fg label alongside subtle count),
// Android follows the AndroidInbox board (Material 3 list subheader: "<label> - <count>" single line, 500 weight, accent color).
import { Text, View } from "react-native";

import { useMobilePlatform } from "../../../platform/theme/themeState.ts";

export function ListSectionHeader({ label, count }: { label: string; count: number }) {
  if (useMobilePlatform() === "android")
    return (
      <Text
        accessibilityRole="header"
        className="px-4 pb-1 pt-4 text-body font-medium text-fill-primary"
      >
        {`${label} · ${count}`}
      </Text>
    );
  return (
    <View className="flex-row items-baseline gap-1.5 px-5 pb-1 pt-3.5">
      <Text accessibilityRole="header" className="text-body font-semibold text-fg">
        {label}
      </Text>
      <Text className="text-body text-fg-subtle">{count}</Text>
    </View>
  );
}
