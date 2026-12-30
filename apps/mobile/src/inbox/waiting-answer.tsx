import { useChat } from "@sigo/conversations/headless";
import type { TerminalReference } from "@sigo/terminals/contract";

import { chatClientFor } from "../chat-client.ts";
import { relayConnectionFor } from "../environment/relay.ts";
import { waitingRequest, useChatAnswer } from "../ui/index.ts";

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
