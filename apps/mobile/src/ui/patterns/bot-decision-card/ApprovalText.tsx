// Every value that an approval uses, word for word (guardrail Bot DecisionCard). A long one ends with a
// mark of the cut, and one button shows all of them.
import { formatApprovalCut, type ApprovalReview } from "@sigo/bots/contract";
import { Text, View } from "react-native";

import { Button } from "../../primitives/button/Button.tsx";

export function ApprovalText({
  review,
  stale,
  onShowFullText,
  testID,
}: {
  readonly review: ApprovalReview;
  readonly stale: boolean;
  readonly onShowFullText: () => void;
  readonly testID: string;
}) {
  const tone = stale ? "text-fg-terminal-dim" : "text-fg-terminal";
  return (
    <View className="gap-2.5">
      {review.fields.map((field) => (
        <View key={field.label} className="gap-1">
          <Text className="text-label text-fg-subtle">{field.label}</Text>
          <View className="rounded-xl bg-surface-terminal px-3 py-2.5">
            <Text
              selectable
              style={{ writingDirection: "ltr" }}
              className={`font-mono text-label ${tone}`}
            >
              {field.text}
            </Text>
            {field.hidden > 0 && (
              <Text className={`pt-1 text-label font-semibold ${tone}`}>
                {formatApprovalCut(field.hidden)}
              </Text>
            )}
          </View>
        </View>
      ))}
      {review.state === "closed" && (
        <Button
          variant="secondary"
          full
          testID={`${testID}-show-full-text`}
          onPress={onShowFullText}
        >
          Show full text
        </Button>
      )}
    </View>
  );
}
