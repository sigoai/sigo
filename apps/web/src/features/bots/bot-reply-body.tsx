import {
  botReplyText,
  skippedAttachmentLines,
  type BotConversationItem,
} from "@sigo/bots/contract";

import { ReplyMarkdown } from "../../ui/code/reply-markdown.tsx";
import { SkippedAttachmentNotes } from "../../ui/index.ts";
import { MessageAttachments, type AttachmentReach } from "./bot-message-attachments.tsx";

/** What the Bot said, under what came with it. */
export function BotReplyBody({
  item,
  botName,
  reach,
}: {
  readonly item: Extract<BotConversationItem, { readonly kind: "assistant_message" }>;
  readonly botName: string;
  readonly reach: AttachmentReach;
}) {
  const lines = skippedAttachmentLines(item.skippedAttachments, {
    botName,
    computerName: reach.computerName,
  });
  const text = <ReplyMarkdown text={botReplyText(item.parts)} />;
  if (!item.attachments?.length && !lines.length) return text;
  return (
    <div className="flex min-w-0 flex-col items-start gap-1.5">
      <MessageAttachments
        reach={reach}
        message={item}
        attachments={item.attachments}
        side="start"
        botName={botName}
      />
      <div className="w-full min-w-0">{text}</div>
      <SkippedAttachmentNotes lines={lines} side="start" />
    </div>
  );
}
