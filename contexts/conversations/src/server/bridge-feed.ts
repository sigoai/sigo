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
  // A prompt's receipt, or an attached image's name.
  const receipts = new Map<number, (name?: string) => void>();
  const history: ConversationEntry[] = [];
  let onEntries: ((entries: readonly ConversationEntry[]) => void) | undefined;
  let seq = 0;
  let images = false;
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
        images = message.images;
        resolve(message.conversationId);
      } else if (message?.op === "unavailable") {
        clearTimeout(timer);
        resolve({ reason: message.reason });
      } else if (message?.op === "entries") {
        // Entries that arrive before `start` join the history the opening pages from.
        history.push(...message.entries);
        onEntries?.(message.entries);
      } else if (message?.op === "prompted" || message?.op === "attached") {
        receipts.get(message.seq)?.(message.op === "attached" ? message.name : undefined);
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
  /** Sends `message`; resolves with its answer (`true` for a prompt, an image's name), or nothing if none came. */
  const request = (message: BridgeRequest) =>
    new Promise<string | true | undefined>((resolve) => {
      const timer = setTimeout(() => {
        receipts.delete(message.seq);
        resolve(undefined);
      }, PROMPT_TIMEOUT_MS);
      receipts.set(message.seq, (name) => {
        clearTimeout(timer);
        resolve(name ?? true);
      });
      socket.write(`${JSON.stringify(message)}\n`);
    });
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
          if (socket.destroyed) return "unavailable";
          return (await request({ op: "prompt", seq: ++seq, text })) ? "sent" : "unknown";
        },
        ...(images
          ? {
              async attachImage(type, bytes) {
                if (socket.destroyed) return "unavailable";
                const data = Buffer.from(bytes).toString("base64");
                const name = await request({ op: "attach", seq: ++seq, type, data });
                return typeof name === "string" ? { path: name } : "failed";
              },
            }
          : { refusesImages: true as const }),
        stop: () => socket.destroy(),
      };
    },
  };
}
