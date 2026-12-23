// Reply previews: quoted excerpt above a bubble (ReplyQuote) and dismissible "Replying to" bar above the composer.
import { Pressable, Text, View } from "react-native";

import type { ChatReplyRef } from "./chatTypes.ts";

/** Quoted excerpt above a bubble; falls back to placeholder copy when removed or unavailable. */
export function ReplyQuote({
  reply,
  mine,
  unavailableLabel,
}: {
  readonly reply: ChatReplyRef;
  readonly mine: boolean;
  readonly unavailableLabel?: string;
}) {
  return (
    <View
      testID="chat-reply-quote"
      className={`max-w-[80%] border-l-2 border-line-hair py-0.5 pl-2 ${mine ? "items-end" : ""}`}
    >
      {reply.removed || reply.excerpt === null ? (
        <Text className="text-caption italic text-fg-subtle">
          {unavailableLabel ?? "Message unavailable"}
        </Text>
      ) : (
        <Text numberOfLines={2} className="text-caption text-fg-subtle">
          {reply.excerpt}
        </Text>
      )}
    </View>
  );
}

/** Dismissible "Replying to" banner above the composer. */
export function ReplyPreview({
  authorName,
  excerpt,
  label,
  onCancel,
}: {
  readonly authorName: string;
  readonly excerpt: string | null;
  /** Fixed label (e.g., "Editing" for inline edits); overrides the default "Reply to ..." copy when provided. */
  readonly label?: string;
  readonly onCancel: () => void;
}) {
  const preview =
    label ??
    (excerpt === null
      ? "Message unavailable"
      : authorName === ""
        ? excerpt
        : `Reply to ${authorName}: ${excerpt}`);
  return (
    <View
      testID="chat-reply-preview"
      className="mx-gutter mb-2 flex-row items-center gap-2 rounded-lg border-l-2 border-line-hair bg-fill-regular px-3 py-2"
    >
      <Text numberOfLines={2} className="min-w-0 flex-1 text-caption text-fg-muted">
        {preview}
      </Text>
      <Pressable
        testID="chat-reply-cancel"
        accessibilityRole="button"
        accessibilityLabel="Cancel reply"
        onPress={onCancel}
        className="px-1"
      >
        <Text className="text-label text-accent underline">Cancel</Text>
      </Pressable>
    </View>
  );
}
