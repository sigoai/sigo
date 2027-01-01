import { Pressable, Text, View } from "react-native";

/**
 * One line under what a Bot said: what happened, and the one thing to do about it right after the last word (BotReply
 * board, design decision 0272).
 */
export function BotReplyNote({
  text,
  action,
  testID,
}: {
  readonly text: string;
  readonly action?:
    | { readonly label: string; readonly pending?: boolean; readonly run: () => void }
    | undefined;
  readonly testID: string;
}) {
  const off = action?.pending === true;
  return (
    <View testID={testID} className="px-[16px]">
      <Text accessibilityLiveRegion="polite" className="text-body text-fg-muted">
        {text}
        {action && (
          // It stands in the line, and the button over the whole note gives it room to press.
          <Text
            accessible={false}
            className={`font-semibold ${off ? "text-fg-muted" : "text-fg"}`}
          >{`\u00a0\u00a0 ${action.label}`}</Text>
        )}
      </Text>
      {action && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={action.label}
          accessibilityState={{ disabled: off, busy: off }}
          disabled={off}
          onPress={action.run}
          testID={`${testID}-action`}
          className="absolute inset-x-0 -bottom-3 -top-3"
        />
      )}
    </View>
  );
}
