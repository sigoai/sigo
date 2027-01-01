// What the owner wrote to a Bot, and what became of it (BotMessage board, design decision 0272). A filled bubble is with
// the Bot and an outlined one is not yet. One line under it says what is in the way, and nothing while all goes well.
import { MESSAGE_ACTIONS, type MessageAction, type MessageLook } from "@sigo/bots/contract";
import { Pressable, Text, View } from "react-native";

import { useMobilePlatform } from "../../../platform/theme/themeState.ts";
import { useChatLook } from "../chat-thread/useChatLook.ts";

/** The words have a full target to press, and the room around them is not seen. */
const TARGET = {
  ios: { height: "h-[44px]", pull: "-my-[11px]" },
  android: { height: "h-[48px]", pull: "-my-[13px]" },
} as const;

export function BotMessage({
  look: { filled, line },
  onAction,
  testID,
  children,
}: {
  readonly look: MessageLook;
  readonly onAction: (action: MessageAction) => void;
  /** Of the bubble. */
  readonly testID?: string | undefined;
  /** The words. Without any, only the line stands here. */
  readonly children: string;
}) {
  const { reading, strong } = useChatLook();
  const { height, pull } = TARGET[useMobilePlatform()];
  return (
    <View className="items-end gap-[6px]">
      {children !== "" && (
        <View
          testID={testID}
          className={`max-w-[80%] rounded-[22px] border px-[15px] py-[9px] ${
            filled ? "border-transparent bg-fill-primary" : "border-line-control"
          }`}
        >
          <Text selectable className={`${filled ? "text-fg-on-primary" : "text-fg"} ${reading}`}>
            {children}
          </Text>
        </View>
      )}
      {line && (
        <View className="max-w-full flex-row flex-wrap items-center justify-end gap-x-[4px] pl-[24px] pr-[4px]">
          <Text
            testID="bot-message-line"
            accessibilityLiveRegion="polite"
            className="shrink text-right text-label text-fg-muted"
          >
            {line.problem && <Text className="text-danger">{`${line.problem} `}</Text>}
            {line.text}
          </Text>
          {line.actions.length > 0 && (
            <View className={`-mr-[8px] flex-row items-center ${pull}`}>
              {line.actions.map((action) => (
                <Pressable
                  key={action}
                  testID={`bot-message-${action}`}
                  accessibilityRole="button"
                  onPress={() => onAction(action)}
                  className={`min-w-[44px] items-center justify-center px-[8px] active:opacity-70 ${height}`}
                >
                  <Text
                    className={`text-body ${strong} ${
                      action === "edit" || action === "cancel" ? "text-fg-muted" : "text-fg"
                    }`}
                  >
                    {MESSAGE_ACTIONS[action]}
                  </Text>
                </Pressable>
              ))}
            </View>
          )}
        </View>
      )}
    </View>
  );
}
