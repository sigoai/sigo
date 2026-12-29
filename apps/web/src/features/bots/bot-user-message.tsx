import { skippedAttachmentLines, type BotConversationItem } from "@sigo/bots/contract";
import { Reply } from "lucide-react";
import type { ReactNode } from "react";

import { SkippedAttachmentNotes } from "../../ui/index.ts";
import { MessageAttachments, type AttachmentReach } from "./bot-message-attachments.tsx";

/** What the owner said: what came with it, the words in their bubble, and under it where it came from. */
export function BotUserMessage({
  item,
  botName,
  reach,
  sight,
}: {
  readonly item: Extract<BotConversationItem, { readonly kind: "user_message" }>;
  readonly botName: string;
  readonly reach: AttachmentReach;
  /** That the model cannot see its images, below everything else. */
  readonly sight?: ReactNode;
}) {
  const via = item.source.kind === "chat_account" ? item.source.label : undefined;
  return (
    <div className="flex w-full min-w-0 flex-col items-end gap-1.5">
      <MessageAttachments
        reach={reach}
        message={item}
        attachments={item.attachments}
        side="end"
        botName={botName}
      />
      {(item.text || item.replyToCardId) && (
        <div
          data-slot="bot-user-message"
          data-steered={item.steered ? "true" : undefined}
          data-reply-card={item.replyToCardId}
          className="flex max-w-[78%] flex-col gap-1 rounded-bubble bg-fill-regular px-4 py-2.5 text-body-xl whitespace-pre-wrap text-fg"
        >
          {item.replyToCardId && (
            <span className="inline-flex items-center gap-1 text-label text-fg-subtle">
              <Reply aria-hidden="true" className="size-3 flex-none" />
              <span>{item.replyToTitle ?? "Quoted decision"}</span>
            </span>
          )}
          {item.text && <span>{item.text}</span>}
        </div>
      )}
      {via !== undefined && (
        <span className="pr-4 text-label text-fg-subtle">
          via <bdi>{via}</bdi>
        </span>
      )}
      <SkippedAttachmentNotes
        lines={skippedAttachmentLines(item.skippedAttachments, {
          botName,
          computerName: reach.computerName,
          chatApp: via,
        })}
        side="end"
      />
      {sight}
    </div>
  );
}
