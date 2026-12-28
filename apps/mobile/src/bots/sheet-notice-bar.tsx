import { Text, View } from "react-native";

import { useMobilePlatform } from "../platform/theme/themeState.ts";
import { RowButton } from "./connectors/sheet-parts.tsx";

/** What has just happened. It lies over the end of a sheet, so that nothing in the sheet moves for it. */
export function SheetNoticeBar({
  text,
  action,
  testID,
}: {
  readonly text: string;
  readonly action?:
    | { readonly label: string; readonly testID: string; readonly onPress: () => void }
    | undefined;
  readonly testID: string;
}) {
  const android = useMobilePlatform() === "android";
  return (
    <View className="absolute inset-x-0 bottom-0 px-3 pb-3.5">
      <View
        testID={testID}
        accessibilityLiveRegion="polite"
        className={`min-h-[64px] flex-row items-center gap-3 border-[0.5px] border-line-hair bg-surface-card py-2.5 pl-5 pr-3 ${android ? "rounded-[24px]" : "rounded-[26px]"}`}
      >
        <Text className="min-w-0 flex-1 text-body font-semibold text-fg">{text}</Text>
        {action && (
          <RowButton label={action.label} testID={action.testID} onPress={action.onPress} />
        )}
      </View>
    </View>
  );
}
