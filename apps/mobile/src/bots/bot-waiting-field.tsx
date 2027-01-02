// What stands above the message field while old messages are asked about, or one that waits is changed (decision 0277).
import type { WaitingQuestion } from "@sigo/bots/headless";
import { Pressable, Text, View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Icon } from "../ui/index.ts";
import { FoldedQuestion } from "../ui/patterns/chat-thread/ChatBottomCard.tsx";
import { ChatCapsule } from "../ui/patterns/chat-thread/ChatNote.tsx";
import { useChatLook } from "../ui/patterns/chat-thread/useChatLook.ts";

/** In the message field while it asks whether old messages are still wanted: new words take their place. */
export const INSTEAD_OF_OLD = "Or write what you need now";

/** `typing`: the keyboard is up, so the question is one line until it is down again. */
export function StillWantedNote({
  question: { title, text, cancel, answer, onCancel, onAnswer },
  typing,
}: {
  readonly question: WaitingQuestion;
  readonly typing: boolean;
}) {
  const { strong } = useChatLook();
  if (typing) return <FoldedQuestion text={title} />;
  return (
    <View testID="bot-still-wanted" accessibilityLiveRegion="polite" className="p-[18px]">
      <Text accessibilityRole="header" className={`text-title text-fg ${strong}`}>
        {title}
      </Text>
      <Text className="mt-[4px] text-callout text-fg-muted">{text}</Text>
      <View className="mt-[16px] flex-row flex-wrap gap-[8px]">
        <ChatCapsule
          half
          tone="primary"
          label={answer}
          testID="bot-still-wanted-answer"
          onPress={onAnswer}
        />
        <ChatCapsule
          half
          tone="regular"
          label={cancel}
          testID="bot-still-wanted-cancel"
          onPress={onCancel}
        />
      </View>
    </View>
  );
}

/** What the words in the field are for, with a cross that gives the field back. */
export function FieldAbout({
  text,
  clear,
  testID,
  onClear,
}: {
  readonly text: string;
  readonly clear: string;
  readonly testID: string;
  readonly onClear: () => void;
}) {
  const colors = useThemeColors();
  return (
    <View testID={testID} className="min-h-[50px] flex-row items-center pl-[18px]">
      <Text numberOfLines={1} className="min-w-0 flex-1 text-body text-fg-muted">
        {text}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={clear}
        testID={`${testID}-clear`}
        onPress={onClear}
        className="size-[50px] items-center justify-center active:opacity-70"
      >
        <Icon accessible={false} name="close" size={16} color={colors.fgMuted} />
      </Pressable>
    </View>
  );
}

export function EditingMessage({ onClear }: { readonly onClear: () => void }) {
  return (
    <FieldAbout
      text="Editing your message"
      clear="Keep the message as it was"
      testID="bot-chat-editing"
      onClear={onClear}
    />
  );
}
