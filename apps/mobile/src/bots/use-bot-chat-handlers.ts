// Sends what is written and answered in a Bot's chat. A message that did not go stands in the chat and says so, an answer
// comes back into the field, and nothing is sent again by itself (rule A14, decision 0277).
import { memoryUndoProblem, type MessageOutcome } from "@sigo/bots/client";
import type {
  BotDecisionAnswer,
  BotDecisionCardView,
  BotMessageInput,
  MemoryReceipt,
} from "@sigo/bots/contract";
import { withTextBack } from "@sigo/conversations/client";
import { randomUUID } from "expo-crypto";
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
  /** Words leave the field now, for the row with this ID. */
  onLeave: (id: string, text: string) => void,
) {
  const [problem, setProblem] = useState<BotChatProblem | null>(null);
  const undoing = useRef(false);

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

  function leave(text: string): string {
    const id = randomUUID();
    onLeave(id, text);
    return id;
  }

  async function replyCard(cardId: string, text: string): Promise<void> {
    setProblem(null);
    try {
      await conversation.replyCard(cardId, text, leave(text));
    } catch {
      giveBack(text);
      setProblem({ cardId, text: REPLY_NOT_SENT });
    }
  }

  async function say(message: BotMessageInput): Promise<MessageOutcome> {
    const id = leave(message.text);
    const outcome = await conversation.outgoing.say(message, id);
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

  /** Takes back a change that the Bot made in Memory. */
  async function undoMemory(receipt: MemoryReceipt): Promise<void> {
    if (undoing.current) return;
    undoing.current = true;
    setProblem(null);
    try {
      await conversation.undoMemory(receipt.id);
    } catch (error) {
      setProblem({ text: memoryUndoProblem(error) });
    }
    undoing.current = false;
  }

  return { problem, setProblem, giveBack, answerCard, replyCard, send, stop, undoMemory };
}

/** The computer has lost what was uploaded, and it is uploaded again. */
export const ATTACHMENTS_GONE = "Not sent. Try again.";
