import type { ConversationSendOutcome, Subscription } from "./conversations-client-types.ts";

/** How long after reopening an unanswered message may take to appear in the transcript. */
export const SEND_CONFIRM_MS = 3_000;

interface PendingSend {
  readonly subscription: Subscription;
  readonly text: string;
  /** The last entry known when it was sent: only a later one can be this message. */
  after: string | undefined;
  readonly settle: (outcome: ConversationSendOutcome) => void;
  /** The channel dropped before an answer came, so only the transcript can tell. */
  unanswered: boolean;
  deadline?: ReturnType<typeof setTimeout>;
}

const words = (text: string): string => text.trim().replace(/\s+/g, " ");

function recordOf({ subscription: { state }, after, text }: PendingSend): string | undefined {
  if (state.status !== "open") return undefined;
  const last = after === undefined ? 0 : state.entries.findIndex(({ id }) => id === after) + 1;
  // Without its anchor an equal earlier message could pass for this one.
  if (after !== undefined && last === 0) return undefined;
  return state.entries
    .slice(last)
    .find((entry) => entry.kind === "user" && words(entry.text) === words(text))?.id;
}

export interface ConversationSends {
  add(seq: number, subscription: Subscription, text: string): Promise<ConversationSendOutcome>;
  settle(seq: number, outcome: ConversationSendOutcome): void;
  /** The channel dropped: nothing is sent again, the reopened transcript decides. */
  dropped(): void;
  /** Reads a conversation's new state on a working channel for its unanswered messages. */
  review(subscription: Subscription): void;
  /** Nothing can tell any more. */
  abandon(subscription?: Subscription): void;
}

export function createConversationSends(): ConversationSends {
  const pending = new Map<number, PendingSend>();

  function settle(seq: number, outcome: ConversationSendOutcome): void {
    const send = pending.get(seq);
    if (!send) return;
    pending.delete(seq);
    clearTimeout(send.deadline);
    send.settle(outcome);
  }

  function abandon(subscription?: Subscription): void {
    for (const [seq, send] of pending)
      if (!subscription || send.subscription === subscription) settle(seq, "unknown");
  }

  return {
    add(seq, subscription, text) {
      const { state } = subscription;
      const after = state.status === "open" ? state.entries.at(-1)?.id : undefined;
      return new Promise((resolve) =>
        pending.set(seq, { subscription, text, after, settle: resolve, unanswered: false }),
      );
    },
    settle,
    dropped() {
      for (const send of pending.values()) {
        send.unanswered = true;
        clearTimeout(send.deadline);
        delete send.deadline;
      }
    },
    review(subscription) {
      const { status } = subscription.state;
      if (status === "loading") return;
      if (status !== "open" && status !== "notStarted") return abandon(subscription);
      let claimed: string | undefined;
      for (const [seq, send] of pending) {
        if (!send.unanswered || send.subscription !== subscription) continue;
        // One record answers one message.
        if (claimed !== undefined) send.after = claimed;
        const record = recordOf(send);
        if (record !== undefined) {
          claimed = record;
          settle(seq, "sent");
        } else send.deadline ??= setTimeout(() => settle(seq, "unknown"), SEND_CONFIRM_MS);
      }
    },
    abandon,
  };
}
