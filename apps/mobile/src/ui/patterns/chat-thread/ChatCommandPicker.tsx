// `/` suggestions above the Chat composer (SIGO-512), in the `@` picker's shell: the agent's commands with what to type
// after them and what they do. Presentation only: the thread lists them and puts the pick in the draft.
import type { ConversationCommand } from "@sigo/conversations/contract";
import { Pressable, Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";

export function ChatCommandPicker({
  commands,
  onPick,
}: {
  readonly commands: readonly ConversationCommand[];
  readonly onPick: (command: ConversationCommand) => void;
}) {
  const colors = useThemeColors();
  return (
    <View
      accessibilityRole="list"
      accessibilityLabel="Commands"
      testID="chat-command-picker"
      className="mx-[12px] rounded-[20px] bg-surface-float p-[6px]"
    >
      {commands.map((command) => (
        <Pressable
          key={command.name}
          accessibilityRole="button"
          accessibilityLabel={`/${command.name}${command.terminal ? ", opens in Terminal" : ""}`}
          accessibilityHint={command.description || undefined}
          onPress={() => onPick(command)}
          className="h-[44px] flex-row items-center gap-[10px] rounded-[14px] px-[10px] active:bg-fill-selected"
        >
          <Text className="shrink-0 font-mono text-[14px] text-fg">
            /{command.name}
            {command.hint && <Text className="text-fg-subtle"> {command.hint}</Text>}
          </Text>
          <Text numberOfLines={1} className="min-w-0 flex-1 text-[13px] text-fg-subtle">
            {command.description}
          </Text>
          {command.terminal && <Icon name="terminal-outline" size={15} color={colors.fgMuted} />}
        </Pressable>
      ))}
    </View>
  );
}
