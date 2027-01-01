import {
  messageLook,
  outgoingDelivery,
  type MessageAction,
  type OutgoingMessage,
} from "@sigo/bots/contract";
import { messageAct, useMessageLate, type OwnerConversation } from "@sigo/bots/headless";
import { withTextBack } from "@sigo/conversations/client";
import { useState } from "react";
import { Text, View } from "react-native";

import { BotMessage } from "../ui/index.ts";
import { ChatField } from "../ui/patterns/chat-thread/ChatField.tsx";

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
  const words = draft.trim();
  const act = messageAct({
    outgoing,
    onEdit: (text) => setDraft((current) => withTextBack(current, text)),
    // The page of the Task shows no turn without an answer.
    onRetryCard: () => undefined,
    onChangeModel: () => undefined,
  });
  return (
    <View className="mb-4 gap-2">
      <View className="rounded-panel bg-fill-faint py-1">
        <ChatField
          value={draft}
          onChangeText={setDraft}
          placeholder={`Message ${botName} about this Task`}
          canSend={words !== "" && !offline}
          onSend={() => {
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
  onAction,
  ...place
}: {
  readonly message: OutgoingMessage;
  readonly onAction: (action: MessageAction) => void;
  readonly botName: string;
  readonly computerName: string;
  readonly online: boolean;
}) {
  const late = useMessageLate(message);
  return (
    <BotMessage
      look={messageLook(outgoingDelivery(message), { ...place, late })}
      onAction={onAction}
      testID="bot-msg-outgoing"
    >
      {message.text}
    </BotMessage>
  );
}
