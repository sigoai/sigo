import type { DocumentThread } from "@sigo/comments/contract";
import { Text, View } from "react-native";

export function DocumentHeader({ context }: { context: DocumentThread }) {
  return (
    <View className="gap-3 py-2">
      <Text accessibilityRole="header" className="text-headline font-bold text-fg">
        {context.document.title}
      </Text>
      <Text className="text-callout text-fg-muted">Open the full Document on your computer.</Text>
      {context.anchor && (
        <View className="border-l-2 border-line pl-3">
          {context.anchor.state !== "anchored" && (
            <Text className="text-callout text-fg-muted">
              {context.anchor.state === "text_removed"
                ? "These words are gone:"
                : "Original location unavailable"}
            </Text>
          )}
          <Text className="text-body text-fg">{context.anchor.quote}</Text>
        </View>
      )}
    </View>
  );
}
