import { useChat } from "@sigo/conversations/headless";
import type { TerminalReference } from "@sigo/terminals/contract";
import { Pressable, Text, View } from "react-native";

import { chatClientFor } from "../chat-client.ts";
import { relayConnectionFor } from "../environment/relay.ts";
import { Button, RequestCard, waitingRequest, useChatAnswer } from "../ui/index.ts";

/** What a terminal asks, from the same service as its chat, without its messages; followed while `live`. */
export function useWaitingChat(
  service: URL,
  reference: TerminalReference,
  live: boolean,
  onAnswered?: () => void,
) {
  const chat = live
    ? chatClientFor(relayConnectionFor(service, reference.environmentId)).terminal(reference)
    : undefined;
  const { state, answeredHere } = useChat(chat, live ? 0 : undefined);
  const request = waitingRequest(state?.status, answeredHere);
  const answering = useChatAnswer(
    request,
    chat && state?.mayType
      ? async (id, answers) => {
          const refusal = await chat.answer(id, answers);
          if (!refusal) onAnswered?.();
          return refusal;
        }
      : undefined,
  );
  return {
    /** Set while its question can be answered where there is no message field. */
    request: answering.question?.options.length ? request : undefined,
    answering,
    /** Whether the computer has said what the terminal waits for. */
    known: state !== undefined,
    /** Answered from this device; the card leaves as the agent goes on. */
    answered: state?.status.phase.case === "asking" && request === undefined,
  };
}

type WaitingChat = ReturnType<typeof useWaitingChat>;

/** The answers on a card of Home (PhoneHome): the options in whole words, or the way to the chat (rule A4). */
export function WaitingAnswer({
  waiting,
  onOpen,
  onLater,
  testID,
}: {
  readonly waiting: WaitingChat;
  readonly onOpen: () => void;
  readonly onLater?: (() => void) | undefined;
  readonly testID: string;
}) {
  const { request, answering, known, answered } = waiting;
  const { question, ticked, ready, submit } = answering;
  if (answered) return null;
  const opens = known && !request;
  return (
    <View testID={testID}>
      {request && <RequestCard request={request} answering={answering} scrolls={false} />}
      {(opens || (request && question?.several)) && (
        <View className="px-[18px] pt-[12px]">
          {opens ? (
            <Button full variant="primary" onPress={onOpen}>
              Open
            </Button>
          ) : (
            <Button
              full
              variant="primary"
              disabled={!ready || ticked.length === 0}
              onPress={() => void submit("")}
            >
              {ticked.length === 0 ? "Send" : `Send ${ticked.length}`}
            </Button>
          )}
        </View>
      )}
      <View className="flex-row justify-between px-[8px] pt-[2px]">
        {onLater ? <Quiet label="Later" onPress={onLater} /> : <View />}
        {!opens && <Quiet label="Open" onPress={onOpen} />}
      </View>
    </View>
  );
}

function Quiet({ label, onPress }: { readonly label: string; readonly onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      className="h-[48px] justify-center px-[10px] active:opacity-70"
    >
      <Text className="text-callout font-medium text-fg-muted">{label}</Text>
    </Pressable>
  );
}
