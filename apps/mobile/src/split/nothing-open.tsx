// The place of an open page while there is none (board IPadSplit, state calm).
import { useStore } from "@sigo/state/react";
import { Text, View } from "react-native";

import { accountInboxesStore } from "../inbox/account-inboxes-store.ts";
import { EmptyArt } from "../ui/index.ts";
import { firstWaiting } from "./first-waiting.ts";

export function NothingOpen() {
  const calm = useStore(accountInboxesStore, (inboxes) => firstWaiting(inboxes) === null);
  return (
    <View
      className="flex-1 items-center justify-center px-[20px] pb-[60px]"
      testID="split-detail-empty"
    >
      {/* The picture has empty ground around its dots. */}
      <View className="mb-[-52px] mt-[-40px]">
        <EmptyArt shape="mark" size={330} />
      </View>
      {calm && (
        <Text accessibilityRole="header" className="text-title font-semibold text-fg">
          Nothing needs you
        </Text>
      )}
      <Text className="mt-[4px] text-center text-body text-fg-muted">
        Open a terminal to see how it goes.
      </Text>
    </View>
  );
}
