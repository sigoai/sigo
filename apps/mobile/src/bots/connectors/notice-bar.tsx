import { Text, View } from "react-native";

import { useMobilePlatform } from "../../platform/theme/themeState.ts";
import { RowButton } from "./sheet-parts.tsx";
import type { ConnectorsNotice } from "./use-connectors-flow.ts";

/** Lies over the end of the sheet, so that nothing in the list moves for it. */
export function ConnectorsNoticeBar({
  notice,
  onUndo,
}: {
  readonly notice: ConnectorsNotice;
  readonly onUndo: () => void;
}) {
  const android = useMobilePlatform() === "android";
  return (
    <View className="px-3 pb-3.5">
      <View
        testID="connectors-notice"
        className={`min-h-[64px] flex-row items-center gap-3 border-[0.5px] border-line-hair bg-surface-card py-2.5 pl-5 pr-3 ${android ? "rounded-[24px]" : "rounded-[26px]"}`}
      >
        <Text className="min-w-0 flex-1 text-body font-semibold text-fg">{notice.text}</Text>
        {notice.undo && <RowButton label="Undo" testID="connectors-undo" onPress={onUndo} />}
      </View>
    </View>
  );
}
