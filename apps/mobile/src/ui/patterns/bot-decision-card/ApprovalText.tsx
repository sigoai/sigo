// Every value that an approval uses, word for word and whole (guardrail BotDecisionCard).
import type { ApprovalReview } from "@sigo/bots/contract";
import { Text, View } from "react-native";

export function ApprovalText({ review: { fields } }: { readonly review: ApprovalReview }) {
  return (
    <View accessibilityLabel="What it will do" className="gap-2.5">
      {fields.map(({ label, text }) => (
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
          </View>
        </View>
      ))}
    </View>
  );
}
