import type { AttemptWait, CoreTerminalRef } from "@sigo/bots/contract";
import { Text, View } from "react-native";

import { Button } from "../ui/index.ts";

/** The Tasks whose agent stands still although nobody has to decide anything, and what ends the wait. */
export function BotAttemptWaits({
  waits,
  hasTerminal,
  onOpenTerminal,
}: {
  readonly waits: readonly AttemptWait[];
  readonly hasTerminal: (terminal: CoreTerminalRef) => boolean;
  readonly onOpenTerminal: (terminal: CoreTerminalRef, title: string) => void;
}) {
  return waits.map(({ key, taskTitle, state, until, terminal }) => (
    <View key={key} testID={`bot-attempt-wait-${key}`} className="px-3.5">
      <Text className="text-body text-fg">{taskTitle}</Text>
      <Text className="text-label text-fg-muted">{`${state} \u00b7 ${until}`}</Text>
      {terminal && hasTerminal(terminal) && (
        <View className="mt-2.5">
          <Button
            full
            variant="secondary"
            testID={`bot-attempt-wait-terminal-${key}`}
            onPress={() => onOpenTerminal(terminal, taskTitle)}
          >
            Open terminal
          </Button>
        </View>
      )}
    </View>
  ));
}
