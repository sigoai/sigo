// A message of the owner in a Bot's chat: what came with it, its words, and what became of it (decision 0277).
import {
  messageKey,
  messageLook,
  type OwnerMessageItem,
  type BotMessageDelivery,
  type MessageAction,
  type OutgoingMessage,
  type WaitingPlace,
} from "@sigo/bots/contract";
import { useMessageLate } from "@sigo/bots/headless";
import type { ReactNode } from "react";
import { Text, View } from "react-native";

import { BotMessage } from "../ui/index.ts";
import { BotAttachments, BotSkippedAttachments } from "./bot-attachments.tsx";
import { keepingDevice } from "./keeping-device.ts";

/** What the owner wrote, and the chat app if that is where: a message somebody else sent from it is noticed (0219). */
export function BotOwnerMessage({
  item,
  delivery,
  onAction,
  botId,
  botName,
  computerName,
  online,
  answering = false,
  shows,
  sight,
}: {
  /** The same message before and after the computer has it. */
  readonly item: OwnerMessageItem | OutgoingMessage;
  readonly delivery: BotMessageDelivery;
  /** What was pressed in the line under it (`messageAct`). */
  readonly onAction: (action: MessageAction) => void;
  readonly botId: string;
  readonly botName: string;
  readonly computerName: string;
  readonly online: boolean;
  /** A turn runs in this conversation. */
  readonly answering?: boolean;
  /** Where it has its words while it waits. */
  readonly shows?: WaitingPlace | undefined;
  /** That the model cannot see its images, below everything else. */
  readonly sight?: ReactNode;
}) {
  const { text, attachments, conversationId } = item;
  const late = useMessageLate("progress" in item ? item : undefined, online);
  const said = "kind" in item ? item : undefined;
  const chatApp = said?.source.kind === "chat_account" ? said.source.label : undefined;
  return (
    <View className="items-end gap-1.5">
      {delivery.state !== "canceled" && (
        <BotAttachments
          attachments={attachments}
          botId={botId}
          conversationId={conversationId}
          side="end"
        />
      )}
      <View className="w-full">
        <BotMessage
          id={"kind" in item ? messageKey(item) : item.operationId}
          look={messageLook(delivery, {
            botName,
            computerName,
            online,
            answering,
            late,
            shows,
            device: keepingDevice(),
          })}
          onAction={onAction}
          testID={said ? `bot-msg-user-${said.seq}` : "bot-msg-outgoing"}
        >
          {text}
        </BotMessage>
      </View>
      {chatApp !== undefined && (
        <Text className="mx-4 max-w-[82%] text-label text-fg-muted">
          {`via \u2068${chatApp}\u2069`}
        </Text>
      )}
      <BotSkippedAttachments
        skipped={said?.skippedAttachments}
        botName={botName}
        chatApp={chatApp}
        side="end"
      />
      {sight}
    </View>
  );
}
