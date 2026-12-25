// What fits the last word, above the message field: files after `@`, the agent's commands after `/` (IOSChat
// `mention` and `commands`). A tap puts it in. Presentation only: the thread finds them.
import { Pressable, Text, View } from "react-native";

import { useChatLook } from "./useChatLook.ts";

export interface ChatPick {
  readonly id: string;
  readonly name: string;
  readonly line: string;
  readonly onPick: () => void;
}

export function ChatPicker({
  label,
  picks,
}: {
  readonly label: "Files" | "Commands";
  readonly picks: readonly ChatPick[];
}) {
  const { radius } = useChatLook();
  return (
    <View
      accessibilityRole="list"
      accessibilityLabel={label}
      testID="chat-picker"
      className={`overflow-hidden bg-surface-card ${radius}`}
    >
      {picks.map(({ id, name, line, onPick }, index) => (
        <Pressable
          key={id}
          accessibilityRole="button"
          accessibilityLabel={[name, line].filter(Boolean).join(", ")}
          onPress={onPick}
          className="active:bg-fill-selected"
        >
          {index > 0 && <View className="mx-[18px] h-[0.5px] bg-line-hair" />}
          <View className="min-h-[56px] justify-center px-[18px] py-[6px]">
            <Text numberOfLines={1} className="text-callout text-fg">
              {name}
            </Text>
            {line !== "" && (
              <Text numberOfLines={1} className="text-label text-fg-muted">
                {line}
              </Text>
            )}
          </View>
        </Pressable>
      ))}
    </View>
  );
}
