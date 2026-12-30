import {
  formatBotRelativeTime,
  outsideMessages,
  skippedAttachmentLines,
  type BotConversationTranscript,
  type BotSummary,
} from "@sigo/bots/contract";
import { useStickToBottom } from "use-stick-to-bottom";

import { BotAvatar, SkippedAttachmentNotes } from "../../ui/index.ts";
import { useNow } from "../../ui/lib/clock.tsx";
import { thinScrollPointer } from "../../ui/lib/thin-scroll.ts";
import { MessageAttachments, type AttachmentReach } from "./bot-message-attachments.tsx";

/** What was said in an Outside conversation, with what came with it. */
export function OutsideMessages({
  bot,
  conversationId,
  transcript,
  sourceLabel,
  reach,
}: {
  readonly bot: Pick<BotSummary, "id" | "name" | "avatar">;
  readonly conversationId: string;
  readonly reach: AttachmentReach;
  readonly transcript: BotConversationTranscript;
  readonly sourceLabel: string;
}) {
  const { scrollRef, contentRef } = useStickToBottom({ initial: "instant", resize: "instant" });
  const now = useNow(true, transcript.activeTurn ? "second" : "minute");
  return (
    <div ref={scrollRef} {...thinScrollPointer} className="thin-scroll min-h-0 overflow-y-auto">
      <div ref={contentRef}>
        <p className="m-0 pr-4 pl-11 text-label wrap-anywhere text-fg-subtle">
          <bdi>{sourceLabel}</bdi>
        </p>
        <ol className="m-0 flex list-none flex-col gap-4.5 px-4 pt-3.5 pb-4">
          {outsideMessages(transcript, bot.name).map((message) => {
            if (message.kind === "notice") {
              return (
                <li
                  key={message.id}
                  role="status"
                  className="text-center text-label text-fg-subtle"
                >
                  {message.text}
                </li>
              );
            }
            return (
              <li key={message.id} className="flex items-start gap-2.5">
                {message.bot ? (
                  <BotAvatar {...bot.avatar} size="xs" className="size-4.5" />
                ) : (
                  <span className="grid size-4.5 flex-none place-items-center overflow-hidden rounded-capsule bg-fill-regular text-caption font-semibold text-fg-muted">
                    {Array.from(message.speaker)[0]?.toUpperCase()}
                  </span>
                )}
                <div className="min-w-0 flex-1">
                  <p className="m-0 flex items-baseline gap-2 text-body font-semibold wrap-anywhere">
                    <bdi>{message.speaker}</bdi>
                    {!message.working && (
                      <time className="flex-none text-label font-normal text-fg-subtle">
                        {formatBotRelativeTime(message.createdAt, now)}
                      </time>
                    )}
                  </p>
                  {message.activity.map((line) => (
                    <p
                      key={line}
                      dir="auto"
                      className="mt-0.5 mb-0 text-body wrap-anywhere text-fg-muted"
                    >
                      {line}
                    </p>
                  ))}
                  {message.attachments.length > 0 && (
                    <div className="my-1.5 flex flex-col items-start gap-1.5">
                      <MessageAttachments
                        reach={reach}
                        message={{ botId: bot.id, conversationId }}
                        attachments={message.attachments}
                        side="start"
                        botName={bot.name}
                      />
                    </div>
                  )}
                  {message.text && (
                    <p
                      dir="auto"
                      className="mt-0.25 mb-0 text-body-lg leading-6 text-pretty wrap-anywhere whitespace-pre-wrap text-fg"
                    >
                      {message.text}
                    </p>
                  )}
                  <SkippedAttachmentNotes
                    lines={skippedAttachmentLines(message.skippedAttachments, {
                      botName: bot.name,
                      computerName: reach.computerName,
                    })}
                    side="start"
                  />
                  {message.working && (
                    <p role="status" className="mt-0.5 mb-0 text-body text-fg-muted">
                      {message.working} {Math.max(0, Math.floor((now - message.createdAt) / 1000))}s
                    </p>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
}
