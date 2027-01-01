// Sends what is written and answered in a Bot's chat. A message that did not go stands in the chat and says so, an answer
// comes back into the field, and nothing is sent again by itself (rule A14, decision 0272).
import type { MessageOutcome } from "@sigo/bots/client";
import {
  memoryWithout,
  type BotDecisionAnswer,
  type BotDecisionCardView,
  type BotMessageInput,
  type MemoryReceipt,
} from "@sigo/bots/contract";
import { withTextBack } from "@sigo/conversations/client";
import { useRef, useState } from "react";

import { DECISION_NOT_SENT, REPLY_NOT_SENT } from "./bot-delivery-copy.ts";
import type { BotConversationActions } from "./use-bot-conversation.ts";
import type { BotPictures } from "./use-bot-pictures.ts";

export interface BotChatProblem {
  /** The card that still waits; absent when the problem belongs to none. */
  readonly cardId?: string | undefined;
  readonly text: string;
}

export function useBotChatHandlers(
  conversation: BotConversationActions,
  setDraft: (next: string | ((current: string) => string)) => void,
  pictures: Pick<BotPictures, "send">,
) {
  const [problem, setProblem] = useState<BotChatProblem | null>(null);
  const forgetting = useRef(false);

  function giveBack(words: string | undefined) {
    if (words) setDraft((current) => withTextBack(current, words));
  }

  async function answerCard(card: BotDecisionCardView, answer: BotDecisionAnswer): Promise<void> {
    const words = "note" in answer ? answer.note : undefined;
    setProblem(null);
    try {
      const res = await conversation.answerCard(card.id, card.version, answer);
      if (res.ok) return;
      giveBack(words);
      if (res.reason === "expired") setProblem({ text: "This request has expired." });
      else if (res.reason === "invalid_answer")
        setProblem({ cardId: card.id, text: `Not sent. ${res.detail ?? "Try again."}` });
      else setProblem({ text: "Already handled on another device." });
    } catch {
      giveBack(words);
      setProblem({ cardId: card.id, text: DECISION_NOT_SENT });
    }
  }

  async function replyCard(cardId: string, text: string): Promise<void> {
    setProblem(null);
    try {
      await conversation.replyCard(cardId, text);
    } catch {
      giveBack(text);
      setProblem({ cardId, text: REPLY_NOT_SENT });
    }
  }

  async function say(message: BotMessageInput): Promise<MessageOutcome> {
    const outcome = await conversation.outgoing.say(message);
    if (outcome === "attachments_gone") {
      giveBack(message.text);
      setProblem({ text: ATTACHMENTS_GONE });
    }
    return outcome;
  }

  /** The words stay in the field until its pictures are there. */
  async function send(text: string): Promise<void> {
    setProblem(null);
    await pictures.send(text, () => setDraft(""), say);
  }

  async function stop(): Promise<void> {
    const { activeTurn } = conversation.state;
    if (!activeTurn || conversation.stopping) return;
    setProblem(null);
    try {
      await conversation.stopTurn(activeTurn.turnId);
    } catch (error) {
      setProblem({ text: error instanceof Error ? error.message : "Not stopped. Try again." });
    }
  }

  /** Takes a line that the Bot wrote out of Memory again. */
  async function forget(receipt: MemoryReceipt): Promise<void> {
    // A save puts the whole text in its place, so the next one starts from what this one left.
    const content = memoryWithout(conversation.state.documents, receipt);
    if (content === undefined || forgetting.current) return;
    forgetting.current = true;
    setProblem(null);
    try {
      await conversation.saveDocument("memory", content);
    } catch {
      setProblem({ text: "Could not undo it. The line is still in Memory. Try again." });
    }
    forgetting.current = false;
  }

  return { problem, setProblem, giveBack, answerCard, replyCard, send, stop, forget };
}

/** The computer has lost what was uploaded, and it is uploaded again. */
export const ATTACHMENTS_GONE = "Not sent. Try again.";
