import { skippedAttachmentLines, type BotConversationItem } from "@sigo/bots/contract";
import { Reply } from "lucide-react";
import type { ReactNode } from "react";

import { cn, SkippedAttachmentNotes } from "../../ui/index.ts";
import { MessageAttachments, type AttachmentReach } from "./bot-message-attachments.tsx";

/** What the owner said: what came with it, the words in their bubble, and under it where it came from. */
export function BotUserMessage({
  item,
  botName,
  reach,
  waits,
  sight,
}: {
  readonly item: Extract<BotConversationItem, { readonly kind: "user_message" }>;
  readonly botName: string;
  readonly reach: AttachmentReach;
  /** Why the Bot does not have it yet (decision 0272). */
  readonly waits?: string | undefined;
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
          className={cn(
            "flex max-w-[78%] flex-col gap-1 rounded-bubble px-4 py-2.5 text-body-xl whitespace-pre-wrap text-fg",
            waits === undefined ? "bg-fill-regular" : "ring-1 ring-line-control ring-inset",
          )}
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
      {waits && (
        <p
          role="status"
          data-slot="bot-message-waits"
          className="m-0 pr-1.5 text-right text-body text-pretty text-fg-muted"
        >
          {waits}
        </p>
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
