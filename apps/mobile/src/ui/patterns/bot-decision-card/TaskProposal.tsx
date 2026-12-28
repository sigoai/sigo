// A Task that the Bot proposes because somebody asked for it in an Outside conversation (decision 0219): what it is, and
// what makes it done. Its words come from other people, so they are plain text and a cut is marked.
import {
  formatApprovalCut,
  type ApprovalReview,
  type ApprovalReviewField,
} from "@sigo/bots/contract";
import { ScrollView, Text, View } from "react-native";

import { CardSmallButton } from "../review-card/cardParts.tsx";

export function TaskProposal({
  review: { fields, state },
  scrolls,
  onShowFullText,
}: {
  readonly review: ApprovalReview;
  /** False where the page around the card does. */
  readonly scrolls: boolean;
  readonly onShowFullText: () => void;
}) {
  const [description, ...checks] = fields;
  const words = (
    <View accessibilityLabel="Proposed Task" className="gap-2">
      {description && <Words field={description} />}
      <Text className="text-body font-medium text-fg-muted">It is done when</Text>
      {checks.map((field) => (
        <View key={field.label} className="flex-row gap-2">
          <Text className="text-title text-fg-muted">{"\u2022"}</Text>
          <Words field={field} />
        </View>
      ))}
    </View>
  );
  return (
    <View className="mt-2">
      {scrolls ? (
        <ScrollView
          nestedScrollEnabled
          alwaysBounceVertical={false}
          className="max-h-[260px] grow-0"
        >
          {words}
        </ScrollView>
      ) : (
        words
      )}
      {state === "closed" && (
        <CardSmallButton testID="approval-show-full-text" onPress={onShowFullText}>
          Show full text
        </CardSmallButton>
      )}
    </View>
  );
}

function Words({ field: { text, hidden } }: { readonly field: ApprovalReviewField }) {
  return (
    <View className="shrink">
      <Text selectable className="text-title text-fg">
        {text}
      </Text>
      {hidden > 0 && (
        <Text testID="approval-text-cut" className="mt-1 text-body font-semibold text-fg">
          {formatApprovalCut(hidden)}
        </Text>
      )}
    </View>
  );
}
