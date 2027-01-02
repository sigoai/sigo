// What the owner wrote to a Bot, and what became of it (BotMessage board, design decision 0277). A filled bubble is with
// the Bot and an outlined one is not yet. One line under it says what is in the way, and nothing while all goes well.
import { MESSAGE_ACTIONS, type MessageAction, type MessageLook } from "@sigo/bots/contract";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";

import { useMobilePlatform } from "../../../platform/theme/themeState.ts";
import { useColumnWidth } from "../../foundation/columnWidth.ts";
import { useCopy } from "../../infra/use-copy/useCopy.ts";
import { ActionMenu } from "../action-menu/ActionMenu.tsx";
import { useLanding } from "../chat-thread/BubbleFlight.tsx";
import { useChatLook } from "../chat-thread/useChatLook.ts";

/** The words have a full target to press, and the room around them is not seen. */
const TARGET = {
  ios: { height: "h-[44px]", pull: "-my-[11px]" },
  android: { height: "h-[48px]", pull: "-my-[13px]" },
} as const;

/** What a tap on a message that waits offers: `Copy`, and what can still be done with it. */
const MENU = [
  { key: "edit", label: "Edit", systemImage: "pencil" },
  { key: "copy", label: "Copy", systemImage: "doc.on.doc" },
  { key: "cancel", label: "Cancel message", systemImage: "xmark" },
] as const;

const NO_ACTIONS: readonly MessageAction[] = [];

export function BotMessage({
  id,
  look: { filled, line, change = NO_ACTIONS, editing, canceled },
  onAction,
  testID,
  children,
}: {
  /** The flight that ends here (decision 0279). */
  readonly id?: string | undefined;
  readonly look: MessageLook;
  /** Left out where the look has nothing to press. */
  readonly onAction?: ((action: MessageAction) => void) | undefined;
  /** Of the bubble. */
  readonly testID?: string | undefined;
  /** The words. Without any, only the line stands here. */
  readonly children: string;
}) {
  const { reading, strong } = useChatLook();
  const { height, pull } = TARGET[useMobilePlatform()];
  const { copy } = useCopy();
  const maxWidth = Math.round((useColumnWidth() - 40) * 0.8);
  const inMenu = change.length > 0;
  const [size, setSize] = useState({ width: 0, height: 0 });
  const { place, inTheAir } = useLanding(id, filled);
  const bubble = (
    <View
      ref={place}
      testID={testID}
      onLayout={inMenu ? ({ nativeEvent: { layout } }) => setSize(layout) : undefined}
      // The menu over it has its words.
      accessibilityElementsHidden={inMenu}
      importantForAccessibility={inMenu ? "no-hide-descendants" : "auto"}
      style={{ maxWidth, ...(inTheAir && { opacity: 0 }) }}
      className={`rounded-[22px] border px-[15px] py-[9px] ${
        filled ? "border-transparent bg-fill-primary" : "border-line-control"
      } ${editing ? "opacity-45" : ""}`}
    >
      {/* A tap opens the menu, which has Copy, so the text of such a message is not selected by itself. */}
      <Text
        selectable={!inMenu}
        className={`${filled ? "text-fg-on-primary" : "text-fg"} ${reading}`}
      >
        {children}
      </Text>
    </View>
  );
  return (
    <View className="items-end gap-[6px]">
      {children !== "" &&
        !canceled &&
        (inMenu ? (
          <View>
            {bubble}
            {/* A native menu lays out its own content, so the words stay outside of it and it takes their size. The list
                closes the keyboard for a tap that no view takes, and the menu would stay where the message was. */}
            <View className="absolute left-0 top-0" onStartShouldSetResponder={() => true}>
              <ActionMenu
                title={children}
                actions={MENU.filter(({ key }) => key === "copy" || change.includes(key))}
                onAction={(key) => (key === "copy" ? copy(children) : onAction?.(key))}
                testID="bot-message-menu"
                accessibilityLabel={line ? children : `Waits. ${children}`}
              >
                <View style={{ width: size.width, height: size.height }} />
              </ActionMenu>
            </View>
          </View>
        ) : (
          bubble
        ))}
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
                  onPress={() => onAction?.(action)}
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
