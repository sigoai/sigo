import { connect } from "node:net";
import { createInterface } from "node:readline";

import type { ConversationEntry } from "../contract/entry.ts";
import {
  parseBridgeMessage,
  type BridgeRequest,
  type BridgeUnavailable,
} from "./bridge-protocol.ts";
import type { ConversationFeed } from "./claude-feed.ts";
import { latestWithinBudget } from "./frame-budget.ts";

// Companion's side of a Chat bridge (ADR-0012): the conversation the bridge serves on its socket, paged like a
// transcript, and the composer's messages handed to it.

const HELLO_TIMEOUT_MS = 5_000;
const PROMPT_TIMEOUT_MS = 10_000;

/** The bridge's conversation, ready to follow from what it has sent so far; or why it serves none. */
export type BridgeOpening =
  | {
      readonly ok: true;
      readonly start: (callbacks: {
        readonly latestCount: number;
        readonly onEntries: (entries: readonly ConversationEntry[]) => void;
      }) => Promise<ConversationFeed>;
    }
  | { readonly ok: false; readonly reason: BridgeUnavailable };

/** Connects to the bridge at `socketPath`; rejects when nothing listens there or it never answers. */
export async function connectBridge(socketPath: string): Promise<BridgeOpening> {
  const socket = connect(socketPath);
  const receipts = new Map<number, () => void>();
  const history: ConversationEntry[] = [];
  let onEntries: ((entries: readonly ConversationEntry[]) => void) | undefined;
  let seq = 0;
  const first = new Promise<string | { readonly reason: BridgeUnavailable }>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("The Chat bridge did not answer")),
      HELLO_TIMEOUT_MS,
    );
    socket.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    // readline re-emits the socket's errors; the socket's own handlers deal with them.
    const lines = createInterface({ input: socket });
    lines.on("error", () => undefined);
    lines.on("line", (line) => {
      const message = parseBridgeMessage(line);
      if (message?.op === "hello") {
        clearTimeout(timer);
        history.push(...message.entries);
        resolve(message.conversationId);
      } else if (message?.op === "unavailable") {
        clearTimeout(timer);
        resolve({ reason: message.reason });
      } else if (message?.op === "entries") {
        // Entries that arrive before `start` join the history the opening pages from.
        history.push(...message.entries);
        onEntries?.(message.entries);
      } else if (message?.op === "prompted") {
        receipts.get(message.seq)?.();
        receipts.delete(message.seq);
      }
    });
  });
  // After it opened, a bridge going away means the terminal ended; the pane leaves Chat on its own.
  socket.on("error", () => socket.destroy());
  const answer = await first.catch((error: unknown) => {
    socket.destroy();
    throw error;
  });
  if (typeof answer !== "string") {
    socket.destroy();
    return { ok: false, reason: answer.reason };
  }
  const conversationId = answer;
  return {
    ok: true,
    async start(callbacks) {
      onEntries = callbacks.onEntries;
      const latest = latestWithinBudget(history, callbacks.latestCount);
      let from = history.length - latest.length;
      return {
        unreadable: false,
        opening: { conversationId, entries: latest, more: from > 0 },
        older(count) {
          const page = latestWithinBudget(history.slice(0, from), count);
          from -= page.length;
          return { entries: page, more: from > 0 };
        },
        async send(text) {
          const request: BridgeRequest = { op: "prompt", seq: ++seq, text };
          const received = new Promise<boolean>((resolve) => {
            const timer = setTimeout(() => resolve(false), PROMPT_TIMEOUT_MS);
            receipts.set(request.seq, () => {
              clearTimeout(timer);
              resolve(true);
            });
          });
          if (socket.destroyed) return "unavailable";
          socket.write(`${JSON.stringify(request)}\n`);
          return (await received) ? "sent" : "unknown";
        },
        stop: () => socket.destroy(),
      };
    },
  };
}
