import type { MessageOutcome } from "@sigo/bots/client";
import {
  memoryWithout,
  type BotAutonomyLevel,
  type BotAvatar,
  type BotDecisionAnswer,
  type BotDecisionCardView,
  type BotDocumentKind,
  type BotMessageInput,
  type BotSummary,
  type MemoryReceipt,
  type UnansweredCard,
} from "@sigo/bots/contract";
import type { OwnerConversation } from "@sigo/bots/headless";
import { withTextBack } from "@sigo/conversations/client";
import type { useNavigate } from "@tanstack/react-router";

import { toast } from "../../ui/index.ts";
import { forgetBotWork } from "./bot-drafts.ts";
import type { SaveBotDocumentFn } from "./bot-materials-import.ts";
import type { BotTimelineHandle } from "./bot-timeline.tsx";
import type { useBotConversation } from "./bots-api.ts";

type BotChatController = ReturnType<typeof useBotConversation>;
type BotChatRoutines = {
  readonly claimProposalUrl: {
    mutate: (
      cardId: string,
      options: {
        onSuccess: (claimed: { readonly oneTimeWebhookUrl?: string | null | undefined }) => void;
      },
    ) => void;
  };
  readonly invalidate: () => void;
};

interface UseBotChatHandlersOptions {
  readonly environmentId: string;
  readonly bot: BotSummary | undefined;
  readonly isPaused: boolean;
  /** The turn of the conversation that is open. */
  readonly activeTurn: BotChatController["view"]["activeTurn"];
  readonly conversation: BotChatController;
  /** Sends and stops in the conversation that is open. */
  readonly owner: Pick<OwnerConversation, "outgoing" | "stop">;
  readonly routines: BotChatRoutines;
  readonly navigate: ReturnType<typeof useNavigate>;
  readonly timelineRef: { readonly current: BotTimelineHandle | null };
  /** Writes the draft of the conversation that is open now, also after the owner went to another. */
  readonly setComposerDraft: (next: string | ((current: string) => string)) => void;
  readonly setClaimedWebhookUrl: (
    value: { readonly title: string; readonly url: string; readonly copied: boolean } | null,
  ) => void;
}

export interface BotChatHandlers {
  readonly handleStop: () => void;
  /** The message stands in the conversation, and says itself when it did not go. */
  readonly handleSend: (message: BotMessageInput) => Promise<MessageOutcome>;
  /** Answers the question of the Bot with words. */
  readonly handleReplyCard: (cardId: string, text: string) => void;
  /** Asks the model once more about a message that got no answer. */
  readonly handleRetry: (card: UnansweredCard) => void;
  readonly handleAnswerCard: (card: BotDecisionCardView, answer: BotDecisionAnswer) => void;
  readonly handleUpdateAutonomy: (autonomyLevel: BotAutonomyLevel) => void;
  readonly handleShowTask: (taskId: string) => void;
  readonly handleSaveDocument: SaveBotDocumentFn;
  /** Takes a line that the Bot wrote out of Memory again. */
  readonly handleForget: (receipt: MemoryReceipt) => void;
  readonly handleRename: (name: string) => void;
  readonly handleChangeAvatar: (avatar: BotAvatar) => void;
  readonly handleTogglePause: () => void;
  readonly handleDelete: () => void;
}

/**
 * Conversation action handlers: send, stop, decision answers, autonomy,
 * document saves, name, picture, pause/resume, and delete.
 */
export function useBotChatHandlers({
  environmentId,
  bot,
  isPaused,
  activeTurn,
  conversation,
  owner,
  routines,
  navigate,
  timelineRef,
  setComposerDraft,
  setClaimedWebhookUrl,
}: UseBotChatHandlersOptions): BotChatHandlers {
  function handleStop() {
    if (!activeTurn || owner.stop.isPending) return;
    owner.stop.mutate(activeTurn.turnId, {
      onError: (error) => toast.error(error.message),
    });
  }

  /** Words that did not arrive go back to where they were written, unless something else stands there since. */
  function giveBack(text: string | undefined) {
    if (text) setComposerDraft((current) => withTextBack(current, text));
  }

  function handleReplyCard(cardId: string, text: string) {
    conversation.replyDecision.mutate(
      { cardId, text },
      {
        onError() {
          giveBack(text);
          toast.error("Not sent. Try again.");
        },
      },
    );
  }

  async function handleSend(message: BotMessageInput): Promise<MessageOutcome> {
    timelineRef.current?.jumpToLatest();
    const outcome = await owner.outgoing.say(message);
    if (outcome === "attachments_gone") {
      giveBack(message.text);
      toast.error("Not sent. Try again.");
    }
    return outcome;
  }

  function handleRetry({ id, version }: UnansweredCard) {
    conversation.answerDecision.mutate(
      {
        cardId: id,
        expectedVersion: version,
        answer: { decision: "retry" },
        deviceLabel: "This computer",
      },
      { onError: () => toast.error("Not sent. Try again.") },
    );
  }

  function handleAnswerCard(card: BotDecisionCardView, answer: BotDecisionAnswer) {
    const words = "note" in answer ? answer.note : undefined;
    conversation.answerDecision.mutate(
      {
        cardId: card.id,
        expectedVersion: card.version,
        answer,
        deviceLabel: "This computer",
      },
      {
        onSuccess(res) {
          if (!res.ok) {
            giveBack(words);
            if (card.kind === "new_bot" && res.reason === "invalid_answer") return;
            if (res.reason === "expired") {
              toast.error("This request has expired.");
            } else if (res.reason === "conflict" && res.detail) {
              toast.info(res.detail);
            } else if (res.reason === "already_settled" || res.reason === "conflict") {
              toast.info(
                res.card?.answeredBy
                  ? `Already handled on ${res.card.answeredBy}.`
                  : "Already handled on another device.",
              );
            } else {
              toast.error(res.detail ?? "Could not submit decision.");
            }
            return;
          }
          if (
            card.kind === "setting" &&
            card.payload.settingKind === "automation" &&
            "decision" in answer &&
            answer.decision === "confirm"
          ) {
            routines.invalidate();
            routines.claimProposalUrl.mutate(card.id, {
              onSuccess(claimed) {
                if (claimed.oneTimeWebhookUrl) {
                  setClaimedWebhookUrl({
                    title: card.payload.title,
                    url: claimed.oneTimeWebhookUrl,
                    copied: false,
                  });
                }
              },
            });
          }
        },
        // The card says that it was not sent.
        onError: () => giveBack(words),
      },
    );
  }

  function handleUpdateAutonomy(autonomyLevel: BotAutonomyLevel) {
    conversation.updatePolicy.mutate(
      { autonomyLevel },
      { onError: () => toast.error("Could not change when it asks you. Try again.") },
    );
  }

  function handleShowTask(taskId: string) {
    timelineRef.current?.scrollToTask(taskId);
  }

  async function handleSaveDocument(kind: BotDocumentKind, content: string) {
    await conversation.saveDocument.mutateAsync({ kind, content });
  }

  function handleForget(receipt: MemoryReceipt) {
    // From what Memory says now: a save puts the whole text in its place.
    const content = memoryWithout(conversation.view.documents, receipt);
    if (content === undefined || conversation.saveDocument.isPending) return;
    conversation.saveDocument.mutate(
      { kind: "memory", content },
      {
        onSuccess: () => toast.success("Forgotten"),
        onError: () => toast.error("Could not undo it. The line is still in Memory. Try again."),
      },
    );
  }

  function handleRename(name: string) {
    conversation.updateBot.mutate(
      { action: "rename", name },
      { onError: () => toast.error("Could not change the name. Try again.") },
    );
  }

  function handleChangeAvatar(avatar: BotAvatar) {
    conversation.updateBot.mutate(
      { action: "change_avatar", avatar },
      { onError: () => toast.error("Could not change the picture. Try again.") },
    );
  }

  function handleTogglePause() {
    conversation.updateBot.mutate(
      { action: isPaused ? "resume" : "pause" },
      {
        onError: () =>
          toast.error(`Could not ${isPaused ? "resume" : "pause"} ${bot?.name ?? "the Bot"}.`),
      },
    );
  }

  function handleDelete() {
    conversation.deleteBot.mutate(undefined, {
      onSuccess() {
        setComposerDraft("");
        if (bot) {
          forgetBotWork({ environmentId, botId: bot.id });
          conversation.target.outgoing(bot.id).forget();
        }
        toast.success(`Deleted ${bot?.name ?? "Bot"}`);
        void navigate({ to: "/" });
      },
      onError() {
        toast.error("Could not delete Bot.");
      },
    });
  }

  return {
    handleStop,
    handleSend,
    handleReplyCard,
    handleRetry,
    handleAnswerCard,
    handleUpdateAutonomy,
    handleShowTask,
    handleSaveDocument,
    handleForget,
    handleRename,
    handleChangeAvatar,
    handleTogglePause,
    handleDelete,
  };
}
