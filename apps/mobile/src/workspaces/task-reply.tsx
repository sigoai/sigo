import { useStore } from "@sigo/state/react";
import { Text, View } from "react-native";

import { Button, Input } from "../ui/index.ts";
import { threadKey, type TaskOutbox } from "./task-outbox.ts";
import { emptyReply, restore, type Thread } from "./task-storage.ts";

export function Reply({
  outbox,
  thread,
  members,
  updateRequired,
}: {
  outbox: TaskOutbox;
  thread: Thread;
  members: readonly { accountId: string; name: string; email?: string | undefined }[];
  updateRequired: boolean;
}) {
  const { ready, failed, entries } = useStore(outbox.store, (value) => value);
  const entry = entries.get(threadKey(thread));
  const current = entry?.reply ?? emptyReply;
  const reply = updateRequired ? restore(current, "") : current;
  const { text: draft, mentions } = reply.draft;
  function changeDraft(next: string) {
    let start = 0;
    while (start < draft.length && draft[start] === next[start]) start++;
    let end = draft.length;
    while (end > start && draft[end - 1] === next[end + next.length - draft.length - 1]) end--;
    outbox.change(thread, {
      text: next,
      mentions: mentions.flatMap((mention) => {
        if (mention.start + mention.label.length <= start) return [mention];
        if (mention.start < end) return [];
        return [{ ...mention, start: mention.start + next.length - draft.length }];
      }),
    });
  }
  const term = /(?:^|\s)@([^\s@]*)$/.exec(draft)?.[1];
  const options =
    term === undefined
      ? []
      : members.filter(({ name }) => name.toLowerCase().startsWith(term.toLowerCase())).slice(0, 5);
  return (
    <View className="gap-2 border-t border-line px-4 py-3">
      {!updateRequired &&
        options.map((member) => (
          <Button
            key={member.accountId}
            variant="secondary"
            onPress={() => {
              const start = draft.lastIndexOf("@");
              const label = "@" + member.name;
              outbox.change(thread, {
                text: draft.slice(0, start) + label + " ",
                mentions: [...mentions, { start, label, accountId: member.accountId }],
              });
            }}
          >
            {member.name}
            {members.some(
              ({ accountId, name }) => accountId !== member.accountId && name === member.name,
            )
              ? " · " + (member.email ?? member.accountId)
              : ""}
          </Button>
        ))}
      <View className="flex-row items-end gap-3">
        <Input
          testID="reply-input"
          accessibilityLabel="Leave a reply"
          placeholder="Leave a reply..."
          className="max-h-32 min-h-11 flex-1 rounded-full bg-fill-strong px-4 text-body text-fg"
          multiline
          submitBehavior="newline"
          editable={ready && !updateRequired}
          value={draft}
          onChangeText={changeDraft}
        />
        <Button
          testID="reply-send"
          variant="secondary"
          disabled={updateRequired || !draft.trim() || !!reply.pending || failed || !ready}
          onPress={() => outbox.send(thread)}
        >
          Reply
        </Button>
      </View>
      {(failed || reply.reason) && !updateRequired && (
        <Text accessibilityRole="alert" className="text-callout text-fg-muted">
          {failed ? "Could not save this reply. Copy your text before closing." : reply.reason}
        </Text>
      )}
      {reply.pending && !updateRequired && (
        <Text className="text-body text-fg">
          {reply.pending.draft.text} {entry?.sending ? "Sending" : "Sends when you are online"}
        </Text>
      )}
    </View>
  );
}
