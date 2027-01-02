import { messageKey } from "@sigo/bots/contract";
import {
  messageAct,
  splitTaskMessages,
  useWaitingMessages,
  type BotActionTarget,
  type OwnerConversation,
} from "@sigo/bots/headless";
import { useRef, useState } from "react";
import { Text, View, type TextInputInstance } from "react-native";

import { ChatField } from "../ui/patterns/chat-thread/ChatField.tsx";
import { BotAttachmentsProvider } from "./bot-attachments.tsx";
import { BotOwnerMessage } from "./bot-owner-message.tsx";
import { EditingMessage, INSTEAD_OF_OLD, StillWantedNote } from "./bot-waiting-field.tsx";

/** The message field of the Task: only the owner and the Bot read what is written here. */
export function TellAboutTask({
  target,
  botId,
  botName,
  computerName,
  offline,
  said: { content, outgoing, stop },
}: {
  readonly target: BotActionTarget;
  readonly botId: string;
  readonly botName: string;
  readonly computerName: string;
  readonly offline: boolean;
  readonly said: OwnerConversation;
}) {
  const [draft, setDraft] = useState("");
  const turn = content?.activeTurn;
  const { held } = splitTaskMessages(content?.items, outgoing.waiting);
  const input = useRef<TextInputInstance>(null);
  const [problem, setProblem] = useState("");
  const waiting = useWaitingMessages(outgoing.waiting, {
    conversation: "task",
    computerName,
    draft,
    onDraftChange: setDraft,
    onWrite: () => input.current?.focus(),
    onProblem: setProblem,
  });
  const { question } = waiting;
  const words = waiting.draft.trim();
  const act = messageAct({
    outgoing,
    waiting: waiting.act,
    // The page of the Task shows no turn without an answer.
    onRetryCard: () => undefined,
    onChangeModel: () => undefined,
  });
  return (
    <View className="mb-4 gap-2">
      <View className="rounded-panel bg-fill-faint py-1">
        {question && <StillWantedNote question={question} typing={false} />}
        {waiting.editing && <EditingMessage onClear={waiting.stopEditing} />}
        {problem !== "" && (
          <Text
            accessibilityLiveRegion="polite"
            className="px-[18px] pt-[12px] text-body text-danger"
          >
            {problem}
          </Text>
        )}
        <ChatField
          inputRef={input}
          value={waiting.draft}
          onChangeText={waiting.onDraftChange}
          placeholder={question ? INSTEAD_OF_OLD : `Message ${botName} about this Task`}
          canSend={words !== ""}
          onSend={() => {
            setProblem("");
            if (waiting.take(words, { asked: question !== undefined, withFiles: false })) return;
            setDraft("");
            void outgoing.say({ text: words });
          }}
          onStop={turn && !offline && words === "" ? () => stop.mutate(turn.turnId) : undefined}
        />
      </View>
      <BotAttachmentsProvider
        target={target}
        live={!offline}
        botName={botName}
        computerName={computerName}
        items={content?.items ?? []}
      >
        {held.map(({ item, delivery }) => (
          <BotOwnerMessage
            key={messageKey(item)}
            item={item}
            delivery={delivery}
            shows={waiting.shows(messageKey(item))}
            onAction={(action) => act.delivered(item, delivery, action)}
            botId={item.botId}
            botName={botName}
            computerName={computerName}
            online={!offline}
          />
        ))}
        {outgoing.messages.map((message) => (
          <BotOwnerMessage
            key={message.operationId}
            item={message}
            botId={botId}
            delivery={outgoing.deliveryOf(message)}
            shows={waiting.shows(message.operationId)}
            onAction={(action) => act.outgoing(message, action)}
            botName={botName}
            computerName={computerName}
            online={!offline}
          />
        ))}
      </BotAttachmentsProvider>
      {turn && (
        <Text accessibilityLiveRegion="polite" className="px-1 text-label text-fg-muted">
          {`${botName} is looking at it\u2026`}
        </Text>
      )}
    </View>
  );
}
