import {
  conversationKey,
  type ConversationSendOutcome,
  type Subscription,
} from "./conversations-client-types.ts";

/** How long a message without an answer may take to appear in the transcript of an agent that is not working. */
export const SEND_CONFIRM_MS = 3_000;

interface TrackedSend {
  readonly text: string;
  /** The conversation and its last entry when it was sent: only a later entry can be this message. */
  readonly conversationId: string | undefined;
  readonly after: string | undefined;
  /** Gives the sender its outcome; absent once it has one. */
  settle?: ((outcome: ConversationSendOutcome) => void) | undefined;
  /** The channel dropped before an answer came, so only the transcript can tell. */
  unanswered: boolean;
  readonly onUnanswered: (() => void) | undefined;
  /** The transcript entry that is this message. */
  record?: string | undefined;
  deadline?: ReturnType<typeof setTimeout>;
}

/** The messages of one terminal, in the order they were sent. */
interface TerminalSends {
  readonly sends: Map<number, TrackedSend>;
  /** Entries that already are a message: one record answers one message. */
  readonly claimed: Set<string>;
  working: boolean;
}

const words = (text: string): string => text.trim().replace(/\s+/g, " ");
const unquoted = (path: string): string => path.replace(/^(['"])(.*)\1$/, "$2");

function finish(send: TrackedSend, outcome: ConversationSendOutcome): void {
  clearTimeout(send.deadline);
  delete send.deadline;
  const { settle } = send;
  send.settle = undefined;
  settle?.(outcome);
}

export interface ConversationSends {
  add(
    seq: number,
    subscription: Subscription,
    text: string,
    onUnanswered?: () => void,
  ): Promise<ConversationSendOutcome>;
  settle(seq: number, outcome: ConversationSendOutcome): void;
  /** An image saved for a message, whose record can show a stand-in instead of the path. */
  imageSaved(path: string): void;
  /** The channel dropped: nothing is sent again, the reopened transcript decides. */
  dropped(): void;
  /** Reads a conversation's new state on a working channel. */
  review(subscription: Subscription): void;
  /** While the agent works, a message can wait in its queue unrecorded, so none is given up. */
  setWorking(subscription: Subscription | undefined, key: string, working: boolean): void;
  /** A message waits for the agent to finish its turn. */
  waits(subscription: Subscription): boolean;
  /** Nothing can tell any more. */
  abandon(subscription?: Subscription): void;
}

/**
 * The messages sent and the transcript entries that record them. A message keeps its claim on a future record after its
 * receipt, so a later equal one that was lost is not taken for it; when in doubt the outcome is `unknown`.
 */
export function createConversationSends(): ConversationSends {
  const terminals = new Map<string, TerminalSends>();
  const imagePaths = new Set<string>();

  function terminal(key: string): TerminalSends {
    const known = terminals.get(key);
    if (known) return known;
    const created: TerminalSends = { sends: new Map(), claimed: new Set(), working: false };
    terminals.set(key, created);
    return created;
  }
  const of = ({ reference }: Subscription) => terminal(conversationKey(reference));

  /** A message as it compares: a TUI may show an image path unquoted or as `[Image #1]` (ADR-0027, decision 0107). */
  function comparable(text: string): string {
    let shown = text;
    for (const path of imagePaths)
      for (const form of [path, unquoted(path)]) shown = shown.replaceAll(form, "[Image]");
    return words(shown.replace(/\[Image #?\d+\]/g, "[Image]"));
  }

  function recordOf(
    send: TrackedSend,
    { state }: Subscription,
    claimed: ReadonlySet<string>,
  ): string | undefined {
    if (state.status !== "open") return undefined;
    const anchor =
      send.after === undefined ? 0 : state.entries.findIndex(({ id }) => id === send.after) + 1;
    // Without its anchor an equal earlier message could pass for this one. That is no proof of delivery, but enough
    // for a message with its outcome to keep the record from another.
    if (send.after !== undefined && anchor === 0 && send.settle) return undefined;
    const text = comparable(send.text);
    return state.entries
      .slice(anchor)
      .find(
        (entry) =>
          (entry.kind === "user" || entry.kind === "command") &&
          !claimed.has(entry.id) &&
          comparable(entry.text) === text,
      )?.id;
  }

  function abandon(subscription?: Subscription): void {
    for (const { sends } of subscription ? [of(subscription)] : terminals.values())
      for (const send of sends.values()) finish(send, "unknown");
  }

  function review(subscription: Subscription): void {
    const { state } = subscription;
    if (state.status === "loading" || (state.status === "open" && state.offline)) return;
    if (state.status !== "open" && state.status !== "notStarted") return abandon(subscription);
    const { sends, claimed, working } = of(subscription);
    for (const [seq, send] of sends) {
      // A record of an earlier conversation does not come any more.
      if (
        state.status === "open" &&
        !send.settle &&
        send.conversationId !== undefined &&
        send.conversationId !== state.conversationId
      ) {
        sends.delete(seq);
        continue;
      }
      send.record ??= recordOf(send, subscription, claimed);
      if (send.record !== undefined) {
        claimed.add(send.record);
        if (send.unanswered) finish(send, "sent");
        if (!send.settle) sends.delete(seq);
      } else if (send.unanswered && send.settle && !working)
        send.deadline ??= setTimeout(() => finish(send, "unknown"), SEND_CONFIRM_MS);
    }
  }

  return {
    add(seq, subscription, text, onUnanswered) {
      const { state } = subscription;
      const open = state.status === "open" ? state : undefined;
      return new Promise((settle) =>
        of(subscription).sends.set(seq, {
          text,
          conversationId: open?.conversationId,
          after: open?.entries.at(-1)?.id,
          settle,
          unanswered: false,
          onUnanswered,
        }),
      );
    },
    settle(seq, outcome) {
      for (const { sends, claimed } of terminals.values()) {
        const send = sends.get(seq);
        if (!send) continue;
        finish(send, outcome);
        if (outcome === "sent" && send.record === undefined) return;
        sends.delete(seq);
        // A message that was not typed has no record; the one it took is another's.
        if (outcome !== "sent" && send.record !== undefined) claimed.delete(send.record);
        return;
      }
    },
    imageSaved: (path) => void imagePaths.add(path),
    dropped() {
      for (const { sends } of terminals.values())
        for (const send of sends.values()) {
          clearTimeout(send.deadline);
          delete send.deadline;
          if (!send.settle || send.unanswered) continue;
          send.unanswered = true;
          send.onUnanswered?.();
        }
    },
    review,
    setWorking(subscription, key, working) {
      const at = terminal(key);
      if (at.working === working) return;
      at.working = working;
      if (!working) return subscription && review(subscription);
      for (const send of at.sends.values()) {
        clearTimeout(send.deadline);
        delete send.deadline;
      }
    },
    waits(subscription) {
      const { sends, working } = of(subscription);
      return working && [...sends.values()].some((send) => send.settle !== undefined);
    },
    abandon,
  };
}
