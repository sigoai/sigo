import { outgoingDelivery } from "@sigo/bots/contract";
import { messageAct, type OwnerConversation } from "@sigo/bots/headless";
import { withTextBack } from "@sigo/conversations/client";
import { useState } from "react";

import { MessageComposer } from "../../ui/index.ts";
import type { AttachmentReach } from "./bot-message-attachments.tsx";
import { BotUserMessage } from "./bot-user-message.tsx";

/** The message field of the Task: what is written here is about it, and only the owner and the Bot read it. */
export function TellAboutTask({
  bot,
  reach,
  said: { content, outgoing, stop },
}: {
  readonly bot: { readonly id: string; readonly name: string };
  readonly reach: AttachmentReach;
  readonly said: OwnerConversation;
}) {
  const [draft, setDraft] = useState("");
  const act = messageAct({
    outgoing,
    onEdit: (text) => setDraft((current) => withTextBack(current, text)),
    // The page of the Task shows no turn without an answer.
    onRetryCard: () => undefined,
    onChangeModel: () => undefined,
  });
  const turn = content?.activeTurn;
  return (
    <div className="mb-4 flex flex-col gap-1.5">
      <MessageComposer
        name={bot.name}
        placeholder={`Message ${bot.name} about this Task`}
        value={draft}
        onValueChange={setDraft}
        sendDisabled={!reach.online}
        onSend={(text) => void outgoing.say({ text })}
        onStop={turn && reach.online ? () => stop.mutate(turn.turnId) : undefined}
        stopping={stop.isPending}
      />
      {outgoing.messages.map((message) => (
        <BotUserMessage
          key={message.operationId}
          item={message}
          delivery={outgoingDelivery(message)}
          onAction={(action) => act.outgoing(message, action)}
          botId={bot.id}
          botName={bot.name}
          reach={reach}
        />
      ))}
      {turn && (
        <p role="status" className="m-0 text-label text-fg-subtle">
          {bot.name} is looking at it{"\u2026"}
        </p>
      )}
    </div>
  );
}
