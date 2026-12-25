// What happened to this terminal or its computer: one sentence, one line for the person, then the buttons (IOSChat
// `unsent`, `loadingLong`, `error`, `offline`). It is the upper part of the bottom card.
import { Pressable, Text, View } from "react-native";

import { useChatLook } from "./useChatLook.ts";

interface ChatNoteButton {
  readonly label: string;
  readonly onPress: () => void;
  /** At most one: the way on. */
  readonly primary?: boolean | undefined;
}

const NO_BUTTONS: readonly ChatNoteButton[] = [];

export function ChatNote({
  title,
  text,
  buttons = NO_BUTTONS,
}: {
  readonly title: string;
  readonly text: string;
  readonly buttons?: readonly ChatNoteButton[] | undefined;
}) {
  const { strong } = useChatLook();
  return (
    <View testID="chat-note" accessibilityLiveRegion="polite" className="p-[18px]">
      <Text accessibilityRole="header" className={`text-title text-fg ${strong}`}>
        {title}
      </Text>
      {text !== "" && <Text className="mt-[4px] text-callout text-fg-muted">{text}</Text>}
      {buttons.length > 0 && (
        <View className="mt-[16px] gap-[8px]">
          {buttons.map((button) => (
            <ChatCapsule
              key={button.label}
              label={button.label}
              tone={button.primary ? "primary" : "regular"}
              onPress={button.onPress}
            />
          ))}
        </View>
      )}
    </View>
  );
}

const TONES = {
  primary: { fill: "bg-fill-primary", text: "text-fg-on-primary" },
  strong: { fill: "bg-fill-strong", text: "text-fg" },
  regular: { fill: "bg-fill-regular", text: "text-fg" },
} as const;

export function ChatCapsule({
  label,
  tone,
  disabled = false,
  onPress,
}: {
  readonly label: string;
  readonly tone: keyof typeof TONES;
  readonly disabled?: boolean | undefined;
  readonly onPress: () => void;
}) {
  const { strong, tap } = useChatLook();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      className={`items-center justify-center rounded-full px-[20px] py-[8px] active:opacity-70 ${tap} ${TONES[tone].fill}`}
    >
      <Text className={`text-center text-title ${strong} ${TONES[tone].text}`}>{label}</Text>
    </Pressable>
  );
}
