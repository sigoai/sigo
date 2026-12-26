import type { AttemptWait } from "@sigo/bots/contract";
import { Text, View } from "react-native";

/** The Tasks whose agent waits without needing anybody: for a place on the computer, or for its limit. */
export function BotAttemptWaits({ waits }: { readonly waits: readonly AttemptWait[] }) {
  return waits.map(({ key, taskTitle, state, until }) => (
    <View key={key} testID={`bot-attempt-wait-${key}`} className="px-3.5">
      <Text className="text-body text-fg">{taskTitle}</Text>
      <Text className="text-label text-fg-muted">{`${state} \u00b7 ${until}`}</Text>
    </View>
  ));
}
