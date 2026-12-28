// Every value that an approval uses, word for word (guardrail Bot DecisionCard). A long one ends with a
// mark of the cut, and one button shows all of them.
import { formatApprovalCut, type ApprovalReview } from "@sigo/bots/contract";
import { ScrollView, Text, View } from "react-native";

import { CardSmallButton } from "../review-card/cardParts.tsx";

export function ApprovalText({
  review: { fields, state },
  scrolls = true,
  onShowFullText,
}: {
  readonly review: ApprovalReview;
  /** False where the page around the card does. */
  readonly scrolls?: boolean | undefined;
  readonly onShowFullText: () => void;
}) {
  const values = (
    <View accessibilityLabel="What it will do" className="gap-2.5">
      {fields.map(({ label, text, hidden }) => (
        <View key={label} className="gap-1">
          {fields.length > 1 && <Text className="text-body text-fg-muted">{label}</Text>}
          <View className="rounded-[16px] bg-fill-faint px-[14px] py-3">
            <Text
              selectable
              style={{ writingDirection: "ltr" }}
              className="font-mono text-[14px] leading-[21px] text-fg"
            >
              {text}
            </Text>
            {hidden > 0 && (
              <Text testID="approval-text-cut" className="mt-1.5 text-body font-semibold text-fg">
                {formatApprovalCut(hidden)}
              </Text>
            )}
          </View>
        </View>
      ))}
    </View>
  );
  return (
    <View className="mt-2.5">
      {scrolls ? (
        <ScrollView
          nestedScrollEnabled
          alwaysBounceVertical={false}
          className="max-h-[260px] grow-0"
        >
          {values}
        </ScrollView>
      ) : (
        values
      )}
      {state === "closed" && (
        <CardSmallButton testID="approval-show-full-text" onPress={onShowFullText}>
          Show full text
        </CardSmallButton>
      )}
    </View>
  );
}
