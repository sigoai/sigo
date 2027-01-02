import { messageKey } from "@sigo/bots/contract";
import {
  messageAct,
  splitTaskMessages,
  useWaitingMessages,
  type OwnerConversation,
} from "@sigo/bots/headless";
import { useRef, useState } from "react";

import { MessageComposer, toast } from "../../ui/index.ts";
import type { AttachmentReach } from "./bot-message-attachments.tsx";
import { BotUserMessage } from "./bot-user-message.tsx";
import { aboutEditing, INSTEAD_OF_OLD, StillWantedNotice } from "./bot-waiting-field.tsx";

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
  const input = useRef<HTMLTextAreaElement>(null);
  const waiting = useWaitingMessages(outgoing.waiting, {
    conversation: "task",
    computerName: reach.computerName,
    draft,
    onDraftChange: setDraft,
    onWrite: () => input.current?.focus(),
    onProblem: (text) => toast.error(text),
  });
  const { question } = waiting;
  const act = messageAct({
    outgoing,
    waiting: waiting.act,
    // The page of the Task shows no turn without an answer.
    onRetryCard: () => undefined,
    onChangeModel: () => undefined,
  });
  const turn = content?.activeTurn;
  const { held } = splitTaskMessages(content?.items, outgoing.waiting);
  return (
    <div className="mb-4 flex flex-col gap-1.5">
      <MessageComposer
        inputRef={input}
        name={bot.name}
        top={question && <StillWantedNotice question={question} />}
        about={aboutEditing(waiting)}
        placeholder={question ? INSTEAD_OF_OLD : `Message ${bot.name} about this Task`}
        value={waiting.draft}
        onValueChange={waiting.onDraftChange}
        onSend={(text) => {
          const how = { asked: question !== undefined, withFiles: false };
          if (waiting.take(text, how)) return "waits";
          void outgoing.say({ text });
        }}
        onStop={turn && reach.online ? () => stop.mutate(turn.turnId) : undefined}
        stopping={stop.isPending}
      />
      {held.map(({ item, delivery }) => (
        <BotUserMessage
          key={messageKey(item)}
          item={item}
          delivery={delivery}
          shows={waiting.shows(messageKey(item))}
          onAction={(action) => act.delivered(item, delivery, action)}
          botId={bot.id}
          botName={bot.name}
          reach={reach}
        />
      ))}
      {outgoing.messages.map((message) => (
        <BotUserMessage
          key={message.operationId}
          item={message}
          delivery={outgoing.deliveryOf(message)}
          shows={waiting.shows(message.operationId)}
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
