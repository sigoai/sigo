import {
  messageLook,
  type BotMessageDelivery,
  type MessageAction,
  type OutgoingMessage,
  type WaitingPlace,
} from "@sigo/bots/contract";
import {
  messageAct,
  useMessageLate,
  useWaitingMessages,
  type OwnerConversation,
} from "@sigo/bots/headless";
import { useRef, useState } from "react";
import { Text, View, type TextInputInstance } from "react-native";

import { BotMessage } from "../ui/index.ts";
import { ChatField } from "../ui/patterns/chat-thread/ChatField.tsx";
import { EditingMessage, INSTEAD_OF_OLD, StillWantedNote } from "./bot-waiting-field.tsx";
import { keepingDevice } from "./keeping-device.ts";

/** The message field of the Task: only the owner and the Bot read what is written here. */
export function TellAboutTask({
  botName,
  computerName,
  offline,
  said: { content, outgoing, stop },
}: {
  readonly botName: string;
  readonly computerName: string;
  readonly offline: boolean;
  readonly said: OwnerConversation;
}) {
  const [draft, setDraft] = useState("");
  const turn = content?.activeTurn;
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
      {outgoing.messages.map((message) => (
        <Outgoing
          key={message.operationId}
          message={message}
          delivery={outgoing.deliveryOf(message)}
          shows={waiting.shows(message.operationId)}
          onAction={(action) => act.outgoing(message, action)}
          botName={botName}
          computerName={computerName}
          online={!offline}
        />
      ))}
      {turn && (
        <Text accessibilityLiveRegion="polite" className="px-1 text-label text-fg-muted">
          {`${botName} is looking at it\u2026`}
        </Text>
      )}
    </View>
  );
}

/** What the owner wrote about the Task, until the computer has it. */
function Outgoing({
  message,
  delivery,
  onAction,
  ...place
}: {
  readonly message: OutgoingMessage;
  readonly delivery: BotMessageDelivery;
  readonly shows: WaitingPlace;
  readonly onAction: (action: MessageAction) => void;
  readonly botName: string;
  readonly computerName: string;
  readonly online: boolean;
}) {
  const late = useMessageLate(message, place.online);
  return (
    <BotMessage
      look={messageLook(delivery, { ...place, late, device: keepingDevice() })}
      onAction={onAction}
      testID="bot-msg-outgoing"
    >
      {message.text}
    </BotMessage>
  );
}
