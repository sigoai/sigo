import type { OpenBotConversation } from "@sigo/bots/contract";
import type { ComponentProps } from "react";

import { BotChatComposer, type BotChatComposerProps } from "./bot-chat-composer.tsx";
import { BotReplyAnnouncement } from "./bot-live-reply.tsx";
import type { AttachmentReach } from "./bot-message-attachments.tsx";
import { BotMessageImagesArea } from "./bot-message-images.tsx";
import { BotPageStream } from "./bot-page-stream.tsx";

type StreamProps = ComponentProps<typeof BotPageStream>;

/** The conversation that is open on a Bot's page, with its message field. Images and files are dropped anywhere on it. */
export function BotPageConversation({
  open,
  field,
  bot,
  environmentId,
  reach,
  stream,
  composer,
}: Pick<StreamProps, "bot" | "environmentId"> & {
  readonly open: OpenBotConversation;
  /** Whose words and images are in the message field. None is the Main conversation. */
  readonly field: string | undefined;
  readonly reach: AttachmentReach;
  readonly stream: Omit<StreamProps, "bot" | "environmentId" | "reach" | "onChangeModel">;
  readonly composer: Omit<
    BotChatComposerProps,
    "bot" | "environmentId" | "computerName" | "canReadLive" | "images"
  >;
}) {
  const side = open.kind === "side" ? open.id : undefined;
  return (
    <BotMessageImagesArea
      // What comes with the first message of a new conversation waits in the Main conversation.
      place={{
        target: reach.target,
        botId: bot.id,
        conversationId: side ?? bot.ownerConversationId,
      }}
      field={field}
      environmentId={environmentId}
      botName={bot.name}
      computerName={reach.computerName}
      online={reach.online}
    >
      {(images) => (
        <>
          <BotPageStream
            {...stream}
            bot={bot}
            environmentId={environmentId}
            reach={reach}
            onChangeModel={composer.onOpenModelSettings}
          />
          <BotReplyAnnouncement
            conversation={stream.conversation}
            conversationId={side}
            botName={bot.name}
          />
          <BotChatComposer
            {...composer}
            bot={bot}
            environmentId={environmentId}
            computerName={reach.computerName}
            canReadLive={reach.online}
            images={images}
          />
        </>
      )}
    </BotMessageImagesArea>
  );
}
