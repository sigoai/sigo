// A Task that the Bot proposes because somebody asked for it in an Outside conversation (decision 0219): what it is, and
// what makes it done, and what its agent gets with `Start` (decision 0237). Its words come from other people, so they are plain text and whole.
import { attachmentFact, type ApprovalReview, type BotAttachment } from "@sigo/bots/contract";
import { Text, View } from "react-native";

export function TaskProposal({
  review: { fields },
  files,
}: {
  readonly review: ApprovalReview;
  readonly files?: readonly BotAttachment[] | undefined;
}) {
  const [description, ...checks] = fields;
  return (
    <View accessibilityLabel="Proposed Task" className="gap-2">
      {description && <Words>{description.text}</Words>}
      <Text className="text-body font-medium text-fg-muted">It is done when</Text>
      {checks.map((field) => (
        <View key={field.label} className="flex-row gap-2">
          <Text className="text-title text-fg-muted">{"\u2022"}</Text>
          <Words>{field.text}</Words>
        </View>
      ))}
      {files && files.length > 0 && (
        <Text className="text-body font-medium text-fg-muted">Files for the agent</Text>
      )}
      {files?.map((file) => (
        // The whole name: it is decided on it.
        <View key={file.id} className="flex-row gap-2">
          <Text className="text-title text-fg-muted">{"\u2022"}</Text>
          <Text selectable className="shrink text-title text-fg">
            {`\u2068${file.name}\u2069 `}
            <Text className="text-fg-muted">{attachmentFact(file)}</Text>
          </Text>
        </View>
      ))}
    </View>
  );
}

function Words({ children }: { readonly children: string }) {
  return (
    <Text selectable className="shrink text-title text-fg">
      {children}
    </Text>
  );
}
