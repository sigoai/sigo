// What stands in the way in a terminal, over its last lines and above the keys (IOSTerminal `otherDevice`,
// `reconnecting`, `noConnection`, `offline`, `opening`): one sentence, one line for the person, at most one button.
import { Text, View } from "react-native";

import { Spinner } from "../../primitives/spinner/Spinner.tsx";
import { useFloatingCard } from "../chat-thread/ChatBottomCard.tsx";
import { ChatCapsule } from "../chat-thread/ChatNote.tsx";
import { useChatLook } from "../chat-thread/useChatLook.ts";

export function TerminalNote({
  title,
  text,
  busy = false,
  action,
  testID,
}: {
  readonly title: string;
  readonly text: string;
  /** Sigo is at it: nothing to do but wait. */
  readonly busy?: boolean | undefined;
  readonly action?: { readonly label: string; readonly onPress: () => void } | undefined;
  /** The button has it with `-button` behind it, the line with `-text`. */
  readonly testID: string;
}) {
  const { radius, strong } = useChatLook();
  const { edge, shadow } = useFloatingCard();
  return (
    <View
      testID={testID}
      accessibilityRole={busy ? "text" : "alert"}
      accessibilityLiveRegion="polite"
      accessibilityState={{ busy }}
      className={`bg-surface-card px-[18px] pb-[18px] pt-[16px] ${radius} ${edge}`}
      style={shadow}
    >
      <View className="flex-row items-center gap-[10px]">
        <Text className={`flex-1 text-title text-fg ${strong}`}>{title}</Text>
        {busy && <Spinner tone="neutral" />}
      </View>
      <Text testID={`${testID}-text`} className="mt-[4px] text-callout text-fg-muted">
        {text}
      </Text>
      {action && (
        <View className="mt-[16px]">
          <ChatCapsule
            testID={`${testID}-button`}
            label={action.label}
            tone="regular"
            onPress={action.onPress}
          />
        </View>
      )}
    </View>
  );
}
