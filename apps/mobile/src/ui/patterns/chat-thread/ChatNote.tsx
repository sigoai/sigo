// What happened to this terminal, its computer or a Bot: one sentence, one line for the person, then the buttons
// (IOSChat `unsent`, `loadingLong`, `error`, `offline`; IOSBotChat). It is the upper part of the bottom card.
import type { ReactNode } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";

import { useChatLook } from "./useChatLook.ts";

export interface ChatNoteButton {
  readonly label: string;
  readonly onPress: () => void;
  readonly disabled?: boolean | undefined;
  readonly testID?: string | undefined;
  /** At most one: the way on. */
  readonly primary?: boolean | undefined;
}

const NO_BUTTONS: readonly ChatNoteButton[] = [];

export function ChatNote({
  note,
  title,
  text,
  buttons = NO_BUTTONS,
  onOpenTerminal,
  children,
  testID = "chat-note",
}: {
  /** A small line above it: what it is about. */
  readonly note?: string | undefined;
  readonly title: string;
  readonly text: string;
  readonly buttons?: readonly ChatNoteButton[] | undefined;
  readonly onOpenTerminal?: (() => void) | undefined;
  /** What was said, word for word. */
  readonly children?: ReactNode;
  readonly testID?: string | undefined;
}) {
  const { strong } = useChatLook();
  return (
    <View testID={testID} accessibilityLiveRegion="polite" className="p-[18px]">
      {note !== undefined && note !== "" && <SmallLine>{note}</SmallLine>}
      <Text accessibilityRole="header" className={`text-title text-fg ${strong}`}>
        {title}
      </Text>
      {text !== "" && <Text className="mt-[4px] text-callout text-fg-muted">{text}</Text>}
      {children}
      {buttons.length > 0 && (
        <View className="mt-[16px] gap-[8px]">
          {buttons.map((button) => (
            <ChatCapsule
              key={button.label}
              label={button.label}
              tone={button.primary ? "primary" : "regular"}
              disabled={button.disabled}
              testID={button.testID}
              onPress={button.onPress}
            />
          ))}
        </View>
      )}
      {onOpenTerminal && <OpenTerminal onPress={onOpenTerminal} />}
    </View>
  );
}

/** What the card is about, above its title. */
export function SmallLine({ children }: { readonly children: string }) {
  return <Text className="mb-[6px] text-body text-fg-muted">{children}</Text>;
}

/** Words of an agent, exactly as they are. */
export function ChatQuote({ label, text }: { readonly label: string; readonly text: string }) {
  return (
    <ScrollView
      accessibilityLabel={label}
      nestedScrollEnabled
      className="mt-[12px] max-h-[160px] grow-0 rounded-[16px] bg-fill-faint"
      contentContainerClassName="px-[14px] py-[12px]"
      alwaysBounceVertical={false}
    >
      <Text selectable className="font-mono text-[14px] leading-[21px] text-fg">
        {text}
      </Text>
    </ScrollView>
  );
}

/** The way to the terminal behind a card, plain under its buttons. */
export function OpenTerminal({
  onPress,
  testID = "open-terminal",
}: {
  readonly onPress: () => void;
  readonly testID?: string | undefined;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      onPress={onPress}
      className="-mb-[8px] mt-[4px] min-h-[48px] items-center justify-center active:opacity-70"
    >
      <Text className="text-title font-medium text-fg">Open terminal</Text>
    </Pressable>
  );
}

const TONES = {
  primary: { fill: "bg-fill-primary", text: "text-fg-on-primary" },
  strong: { fill: "bg-fill-strong", text: "text-fg" },
  regular: { fill: "bg-fill-regular", text: "text-fg" },
  danger: { fill: "bg-danger", text: "text-fg-on-danger" },
  /** Only words, like `Cancel`. */
  plain: { fill: "", text: "text-fg-muted" },
} as const;

export function ChatCapsule({
  label,
  tone,
  half = false,
  disabled = false,
  testID,
  onPress,
}: {
  readonly label: string;
  readonly tone: keyof typeof TONES;
  /** One of two beside each other; large text puts them under each other. */
  readonly half?: boolean;
  readonly disabled?: boolean | undefined;
  readonly testID?: string | undefined;
  readonly onPress: () => void;
}) {
  const { strong, tap } = useChatLook();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      testID={testID}
      disabled={disabled}
      onPress={onPress}
      className={`items-center justify-center rounded-full py-[8px] active:opacity-70 ${half ? "min-h-[48px] grow px-[10px]" : `px-[20px] ${tap}`} ${disabled && tone !== "plain" ? TONES.regular.fill : TONES[tone].fill}`}
    >
      <Text
        className={`text-center ${half ? "text-callout" : "text-title"} ${strong} ${disabled ? "text-fg-disabled" : TONES[tone].text}`}
      >
        {label}
      </Text>
    </Pressable>
  );
}
