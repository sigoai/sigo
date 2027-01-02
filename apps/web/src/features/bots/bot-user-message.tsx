import {
  messageLook,
  skippedAttachmentLines,
  type OwnerMessageItem,
  type BotMessageDelivery,
  type MessageAction,
  type OutgoingMessage,
  type WaitingPlace,
} from "@sigo/bots/contract";
import { useMessageLate } from "@sigo/bots/headless";
import { Reply } from "lucide-react";
import type { ReactNode } from "react";

import { BotMessage, SkippedAttachmentNotes } from "../../ui/index.ts";
import { MessageAttachments, type AttachmentReach } from "./bot-message-attachments.tsx";
import { useKeepingDevice } from "./keeping-device.ts";

type UserMessage = OwnerMessageItem;

/**
 * What the owner said: what came with it, the words in their bubble, what became of it, and where it came from. The
 * same message before and after the computer has it, so that the bubble stays when it arrives.
 */
export function BotUserMessage({
  item,
  delivery,
  onAction,
  botId,
  botName,
  reach,
  answering = false,
  shows,
  sight,
}: {
  readonly item: UserMessage | OutgoingMessage;
  readonly delivery: BotMessageDelivery;
  /** What was pressed in the line under it (`messageAct`). */
  readonly onAction: (action: MessageAction) => void;
  readonly botId: string;
  readonly botName: string;
  readonly reach: AttachmentReach;
  /** A turn runs in this conversation. */
  readonly answering?: boolean;
  /** Where it has its words while it waits. */
  readonly shows?: WaitingPlace | undefined;
  /** That the model cannot see its images, below everything else. */
  readonly sight?: ReactNode;
}) {
  const { text, attachments, conversationId } = item;
  const { computerName, online } = reach;
  const late = useMessageLate("progress" in item ? item : undefined, online);
  const device = useKeepingDevice();
  const said = "kind" in item ? item : undefined;
  const via = said?.source.kind === "chat_account" ? said.source.label : undefined;
  return (
    <div
      data-message={said?.seq}
      tabIndex={-1}
      className="flex w-full min-w-0 flex-col items-end gap-1.5 outline-none"
    >
      {delivery.state !== "canceled" && (
        <MessageAttachments
          reach={reach}
          message={{ botId, conversationId }}
          attachments={attachments}
          side="end"
          botName={botName}
        />
      )}
      <BotMessage
        look={messageLook(delivery, {
          botName,
          computerName,
          online,
          answering,
          late,
          shows,
          device,
        })}
        onAction={onAction}
        bubble={{
          "data-slot": "bot-user-message",
          "data-steered": said?.steered ? "true" : undefined,
          "data-reply-card": said?.replyToCardId,
        }}
      >
        {(text || said?.replyToCardId) && (
          <>
            {said?.replyToCardId && (
              <span className="inline-flex items-center gap-1 text-label text-fg-subtle">
                <Reply aria-hidden="true" className="size-3 flex-none" />
                <span>{said.replyToTitle ?? "Quoted decision"}</span>
              </span>
            )}
            {text && <span>{text}</span>}
          </>
        )}
      </BotMessage>
      {via !== undefined && (
        <span className="pr-4 text-label text-fg-subtle">
          via <bdi>{via}</bdi>
        </span>
      )}
      <SkippedAttachmentNotes
        lines={skippedAttachmentLines(said?.skippedAttachments, {
          botName,
          computerName,
          chatApp: via,
        })}
        side="end"
      />
      {sight}
    </div>
  );
}
