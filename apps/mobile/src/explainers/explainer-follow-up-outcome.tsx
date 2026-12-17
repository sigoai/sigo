import type { FollowUp } from "@sigo/explainers/contract";
import type { TerminalReference } from "@sigo/terminals/contract";
import { Text, View } from "react-native";

import { Button } from "../ui/index.ts";
import { responderLabel } from "./explainer-follow-up-label.ts";

export function FollowUpOutcome({
  item,
  retry,
  openTerminal,
  onChoice,
  onReply,
  onPostToComment,
  busy,
}: {
  item: FollowUp;
  retry: () => void;
  openTerminal?: ((reference: TerminalReference) => void) | undefined;
  onChoice: (choice: string) => void;
  onReply: () => void;
  onPostToComment?: ((threadId: string) => void) | undefined;
  busy: boolean;
}) {
  if (item.status === "answered") {
    return (
      <>
        <Text className="text-caption text-fg-muted">{responderLabel(item.responder)}</Text>
        <Text className="text-body text-fg">{item.answer}</Text>
        <View className="flex-row flex-wrap gap-2">
          <Button variant="ghost" onPress={onReply} disabled={busy}>
            Reply
          </Button>
          {item.commentQuotes?.map((quote) => {
            const posted = item.postedCommentThreadIds?.includes(quote.threadId) ?? false;
            return posted ? (
              <Text key={quote.threadId} className="self-center text-caption text-fg-muted">
                {`Posted to ${quote.authorName}'s comment`}
              </Text>
            ) : onPostToComment ? (
              <Button
                key={quote.threadId}
                variant="secondary"
                disabled={busy}
                onPress={() => onPostToComment(quote.threadId)}
              >
                {`Post to ${quote.authorName}'s comment`}
              </Button>
            ) : null;
          })}
        </View>
      </>
    );
  }
  if (item.status === "needs-you") {
    return (
      <>
        <Text className="text-caption text-fg-muted">{responderLabel(item.responder)}</Text>
        <Text className="text-body text-fg">{item.answer}</Text>
        <Text className="text-caption font-semibold text-status-attention">Needs you</Text>
        <View className="flex-row flex-wrap gap-2">
          {item.choices?.map((choice) => (
            <Button
              key={choice}
              variant="secondary"
              disabled={busy}
              onPress={() => onChoice(choice)}
            >
              {choice}
            </Button>
          ))}
          <Button variant="ghost" onPress={onReply} disabled={busy}>
            Reply
          </Button>
        </View>
      </>
    );
  }
  if (item.status === "failed") {
    return (
      <>
        <Text className="text-caption text-fg-muted">
          {item.failure === "repository-unavailable"
            ? "The repository is unavailable on this computer."
            : item.failure === "agent-exited"
              ? "The agent stopped before answering."
              : "The computer couldn't deliver this follow-up."}
        </Text>
        <Button variant="ghost" onPress={retry}>
          Try again
        </Button>
      </>
    );
  }
  const terminal = item.terminal;
  return (
    <View className="flex-row flex-wrap items-center gap-2">
      <Text className="text-caption text-fg-muted">
        {item.status === "active" ? `In progress · ${responderLabel(item.responder)}` : "Withdrawn"}
      </Text>
      {item.status === "active" && terminal && openTerminal && (
        <Button
          variant="ghost"
          onPress={() =>
            openTerminal({
              environmentId: item.environmentId,
              coreId: terminal.coreId,
              terminalId: terminal.address,
            })
          }
        >
          Open
        </Button>
      )}
    </View>
  );
}
