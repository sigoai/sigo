// Single message row: mine right-aligned, theirs left-aligned; reply quote, ordered content blocks (card -> `CardSlot`,
// attachments -> shell-injected, text -> `RichText`), swipe-right reply / long-press actions, reaction bar, and status line
// (edited / failed retry / not delivered + shell-appended meta). Depends only on `ChatMessageView`,
// imports no contexts; source-specific copy is passed by the shell via `labels`.
import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";

import { SwipeActions } from "../../infra/swipe-actions/SwipeActions.tsx";
import { Button } from "../../primitives/button/Button.tsx";
import { Bubble } from "./Bubble.tsx";
import { CardSlot } from "./CardSlot.tsx";
import { hasMenuActions } from "./chatActions.ts";
import type { ChatAction, ChatAttachment, ChatMessageView, Entity } from "./chatTypes.ts";
import { ReactionBar } from "./ReactionBar.tsx";
import { ReplyQuote } from "./ReplyPreview.tsx";
import { RichText } from "./RichText.tsx";

/**
 * Content block key: message content only appends and never reorders, so we key by block signature;
 * duplicate signatures append an occurrence index to avoid using array indices as keys.
 */
function contentBlockKeys(content: ChatMessageView["content"]): readonly string[] {
  const counts = new Map<string, number>();
  return content.map((block) => {
    const signature =
      block.type === "card"
        ? `card:${block.kind}`
        : block.type === "attachments"
          ? `attachments:${block.items.map((item) => item.position).join(",")}`
          : `text:${block.text
              .map((rich) =>
                rich.kind === "list"
                  ? `list:${rich.items.length}`
                  : rich.kind === "table"
                    ? `table:${rich.rows.length}`
                    : `${rich.kind}:${rich.inlines.length}`,
              )
              .join(",")}`;
    const occurrence = counts.get(signature) ?? 0;
    counts.set(signature, occurrence + 1);
    return `${signature}#${occurrence}`;
  });
}

export interface MessageRowLabels {
  /** Tombstone copy; defaults to "Message removed". */
  readonly removed?: string;
  /** Placeholder for another user's message under review; defaults to "This message is under review.". */
  readonly hidden?: string;
  /** Undelivered (`rejected`) notice; defaults to "Not delivered. This message could not be sent."; `null` = shell renders its own. */
  readonly rejected?: string | null;
  /** Unavailable reply target copy; defaults to "Message unavailable". */
  readonly replyUnavailable?: string;
}

export interface MessageRowProps {
  readonly message: ChatMessageView;
  readonly mine: boolean;
  /** Allowed actions computed by the source (`actionsOf`). */
  readonly actions: readonly ChatAction[];
  readonly onAction: (action: ChatAction) => void;
  readonly onReact: (emoji: string) => void;
  /** Long-press to open action menu; omitted = no menu trigger. */
  readonly onOpenActions?: (message: ChatMessageView) => void;
  /** Open an entity in message body; omitted = read-only. */
  readonly onOpenEntity?: (entity: Entity) => void;
  /** Whether this entity can currently be tapped; omitted = tappable. */
  readonly isEntityOpenable?: (entity: Entity) => boolean;
  /** How to render an attachments block (shell-injected because fetching images uses the source's media port). */
  readonly renderAttachments?: (items: readonly ChatAttachment[]) => ReactNode;
  /** Active inline edit: replaces the message content (shell supplies the editor). */
  readonly editor?: ReactNode;
  readonly labels?: MessageRowLabels;
  /** Items appended by the shell at the end of the status line (read receipt / sent request). */
  readonly meta?: ReactNode;
  /** Block appended by the shell below the message (action failure notice, review note, send rejection row, etc.). */
  readonly footer?: ReactNode;
}

export function MessageRow({
  message,
  mine,
  actions,
  onAction,
  onReact,
  onOpenActions,
  onOpenEntity,
  isEntityOpenable,
  renderAttachments,
  editor,
  labels,
  meta,
  footer,
}: MessageRowProps) {
  const align = mine ? "items-end" : "items-start";
  const testID = `chat-message-${message.id}`;

  if (message.removed !== null)
    return (
      <View testID={testID} className={`gap-1.5 ${align}`}>
        <View
          testID="chat-message-removed"
          className="max-w-[80%] rounded-card border border-dashed border-line-hair px-3 py-2"
        >
          <Text className="text-body italic text-fg-subtle">
            {labels?.removed ?? "Message removed"}
          </Text>
        </View>
        {footer}
      </View>
    );

  if (editor !== undefined)
    return (
      <View testID={testID} className={`gap-1.5 ${align}`}>
        {editor}
      </View>
    );

  const hidden = message.underReview === "hidden";
  // `fg-subtle` has no contrast on my primary-filled bubble, so the placeholder dims the on-primary color instead.
  const hiddenTextClass = mine ? "text-fg-on-primary opacity-70" : "text-fg-subtle";
  const canRetry = actions.includes("retry");
  const menu = hasMenuActions(actions) && onOpenActions !== undefined;
  const lastTextIndex = message.content.findLastIndex((block) => block.type === "text");
  const blockKeys = contentBlockKeys(message.content);
  // Render ordered content blocks in original order so interleaved text, cards, and attachments keep their sequence.
  const content = (
    <>
      {message.replyTo !== null && (
        <ReplyQuote
          reply={message.replyTo}
          mine={mine}
          {...(labels?.replyUnavailable === undefined
            ? {}
            : { unavailableLabel: labels.replyUnavailable })}
        />
      )}
      {message.content.map((block, index) => {
        if (block.type === "card")
          return <CardSlot key={blockKeys[index]} kind={block.kind} payload={block.payload} />;
        if (block.type === "attachments") {
          if (renderAttachments === undefined) return null;
          const attachments = (
            <View key={blockKeys[index]} className="max-w-full">
              {renderAttachments(block.items)}
            </View>
          );
          if (!menu) return attachments;
          return (
            <Pressable
              key={blockKeys[index]}
              accessibilityRole="button"
              accessibilityLabel="Message actions"
              delayLongPress={350}
              onLongPress={() => onOpenActions(message)}
            >
              <View className="max-w-full">{renderAttachments(block.items)}</View>
            </Pressable>
          );
        }
        if (hidden) {
          if (index !== lastTextIndex) return null;
          return (
            <Bubble key={blockKeys[index]} mine={mine}>
              <Text className={`text-title italic ${hiddenTextClass}`}>
                {labels?.hidden ?? "This message is under review."}
              </Text>
            </Bubble>
          );
        }
        const bubble = (
          <Bubble
            key={blockKeys[index]}
            mine={mine}
            dimmed={message.status === "sending"}
            testID="chat-bubble"
          >
            <RichText
              text={block.text}
              tone={mine ? "mine" : "theirs"}
              {...(onOpenEntity === undefined ? {} : { onOpenEntity })}
              {...(isEntityOpenable === undefined ? {} : { isEntityOpenable })}
            />
          </Bubble>
        );
        if (!menu) return bubble;
        return (
          // Attach long-press only to text bubbles: cards have their own tap targets and must not be swallowed by the message action menu.
          <Pressable
            key={blockKeys[index]}
            accessibilityRole="button"
            accessibilityLabel="Message actions"
            delayLongPress={350}
            onLongPress={() => onOpenActions(message)}
          >
            {bubble}
          </Pressable>
        );
      })}
      {hidden && lastTextIndex < 0 && (
        <Bubble mine={mine}>
          <Text className={`text-title italic ${hiddenTextClass}`}>
            {labels?.hidden ?? "This message is under review."}
          </Text>
        </Bubble>
      )}
    </>
  );

  return (
    <View testID={testID} className={`gap-1.5 ${align}`}>
      <View className="w-full">
        <SwipeActions
          testID={`${testID}-swipe`}
          actions={[]}
          leadingActions={
            actions.includes("reply")
              ? [
                  {
                    key: "reply",
                    label: "Reply",
                    icon: "arrow-undo-outline",
                    tone: "accent",
                    onPress: () => onAction("reply"),
                  },
                ]
              : []
          }
        >
          <View className={mine ? "w-full items-end" : "w-full items-start"}>{content}</View>
        </SwipeActions>
      </View>
      {!hidden && (
        <ReactionBar
          reactions={message.reactions}
          readOnly={!actions.includes("react")}
          onReact={onReact}
        />
      )}
      <View className={`flex-row items-center gap-2 ${mine ? "flex-row-reverse" : ""}`}>
        {message.edited && (
          <Text testID="chat-message-edited" className="text-caption text-fg-subtle">
            Edited
          </Text>
        )}
        {canRetry && (
          <Button
            testID="chat-message-retry"
            variant="ghost"
            size="small"
            onPress={() => onAction("retry")}
          >
            Not sent, tap to retry
          </Button>
        )}
        {message.status === "rejected" && labels?.rejected !== null && (
          <Text testID="chat-message-rejected" className="text-caption text-danger">
            {labels?.rejected ?? "Not delivered. This message could not be sent."}
          </Text>
        )}
        {meta}
      </View>
      {footer}
    </View>
  );
}
