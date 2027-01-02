import {
  botReplyText,
  WITHDRAWN_LEAD,
  withdrawnReason,
  withdrawnText,
  skippedAttachmentLines,
  type BotConversationItem,
} from "@sigo/bots/contract";

import { ReplyMarkdown } from "../../ui/code/reply-markdown.tsx";
import { BotReplyNote, SkippedAttachmentNotes } from "../../ui/index.ts";
import { MessageAttachments, type AttachmentReach } from "./bot-message-attachments.tsx";

/** What the Bot said, under what came with it, and above what became of it. */
export function BotReplyBody({
  item,
  botName,
  reach,
  stopped = false,
  onTryAgain,
}: {
  readonly item: Extract<BotConversationItem, { readonly kind: "assistant_message" }>;
  readonly botName: string;
  readonly reach: AttachmentReach;
  /** The owner pressed Stop while it was written. */
  readonly stopped?: boolean;
  /** Asks again for an answer that was withdrawn. Undefined once that was done, and while its computer is away. */
  readonly onTryAgain?: (() => void) | undefined;
}) {
  const lines = skippedAttachmentLines(item.skippedAttachments, {
    botName,
    computerName: reach.computerName,
  });
  const withdrawn = withdrawnText(item);
  if (withdrawn)
    return (
      <div className="flex min-w-0 flex-col items-start gap-1.5">
        <del data-slot="bot-withdrawn-reply" className="min-w-0 decoration-1">
          <ReplyMarkdown
            text={withdrawn}
            className="text-fg-muted [&_*]:text-fg-muted [&_*]:decoration-1 [&_:is(p,li,td,th,pre,code)]:line-through"
          />
        </del>
        <BotReplyNote
          slot="bot-reply-withdrawn"
          action={onTryAgain && { label: "Try again", run: onTryAgain }}
        >
          <span className="font-medium text-fg">{WITHDRAWN_LEAD}</span> {withdrawnReason(botName)}
        </BotReplyNote>
      </div>
    );
  const said = <ReplyMarkdown text={botReplyText(item.parts)} />;
  const text = stopped ? (
    <div className="flex min-w-0 flex-col items-start gap-1.5">
      <div className="w-full min-w-0">{said}</div>
      <BotReplyNote slot="bot-turn-stopped">Stopped</BotReplyNote>
    </div>
  ) : (
    said
  );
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
