import { setTimeout as sleep } from "node:timers/promises";

import type { TerminalReference } from "@sigo/terminals/contract";

import {
  CLAUDE_CODE_APP,
  CONVERSATIONS_MAX_SUBSCRIPTIONS,
  CONVERSATIONS_OLDER_PAGE_COUNT,
  CONVERSATIONS_OPEN_LATEST_COUNT,
  decodeConversationsRequest,
  decodeUnknownConversationsRequest,
  type ConversationSendFailure,
  type ConversationsEndReason,
  type ConversationsResponse,
  type ConversationUnavailableReason,
} from "../contract.ts";
import { listClaudeCommands } from "./claude-commands.ts";
import { startClaudeFeed, type ClaudeFeed } from "./claude-feed.ts";
import { resolveClaudeConversation } from "./claude-session.ts";
import { chunkWithinBudget } from "./frame-budget.ts";
import { ChatImageUploads, type SaveChatImage } from "./image-uploads.ts";

export interface ConversationTerminalFacts {
  /** `status.app` the terminal reports over OSC 7501; undefined for a plain shell. */
  readonly app: string | undefined;
  /** `foreground.pid`: the program itself when launched as a single command. */
  readonly pid: number | undefined;
  /** The terminal runs on a remote machine, so its pid and transcript are not on this computer. */
  readonly remoteMachine?: boolean | undefined;
}

export interface ConversationChannelTransport {
  send(text: string): void;
  close(reason: ConversationsEndReason): void;
}

/** Claude writes its session file at startup and its transcript on the first message: until then there is no conversation yet. */
const NOT_STARTED_REASONS: ReadonlySet<ConversationUnavailableReason> = new Set([
  "no_session_for_pid",
  "transcript_not_found",
]);

export interface ConversationChannelSessionOptions {
  readonly transport: ConversationChannelTransport;
  readonly claudeHome: string;
  readonly latestCount?: number | undefined;
  /** How often a subscription without a conversation yet, or a new conversation without a transcript yet, checks again (default 1 s). */
  readonly notStartedPollMs?: number | undefined;
  readonly resolveTerminal: (
    reference: TerminalReference,
    signal: AbortSignal,
  ) => Promise<ConversationTerminalFacts | undefined>;
  /** Types a message into the terminal as paste plus Enter; omitted, every send is refused as `forbidden`. */
  readonly send?:
    | ((
        reference: TerminalReference,
        text: string,
        signal: AbortSignal,
      ) => Promise<"sent" | ConversationSendFailure>)
    | undefined;
  /** Saves an image pasted into the composer next to the terminal; omitted, every image is refused as `forbidden`. */
  readonly saveImage?: SaveChatImage | undefined;
}

export interface ConversationChannelSession {
  receive(data: string | Uint8Array): void;
  end(reason: ConversationsEndReason): void;
  close(): void;
}

export function createConversationChannelSession(
  options: ConversationChannelSessionOptions,
): ConversationChannelSession {
  const { transport, claudeHome } = options;
  const latestCount = options.latestCount ?? CONVERSATIONS_OPEN_LATEST_COUNT;
  const notStartedPollMs = options.notStartedPollMs ?? 1000;
  const lifetime = new AbortController();
  /** Open conversations: each follows its agent's conversation and pages its history. */
  const feeds = new Map<number, ClaudeFeed>();
  const opening = new Set<number>();
  /** Terminal of each live subscription (opening or open), so a send reaches only a terminal whose Chat is shown. */
  const references = new Map<number, TerminalReference>();
  let closed = false;

  const send = (frame: ConversationsResponse): void => {
    if (!closed) transport.send(JSON.stringify(frame));
  };
  const images = new ChatImageUploads(options.saveImage, send);
  const stopFeed = (id: number): void => {
    feeds.get(id)?.stop();
    feeds.delete(id);
    references.delete(id);
    images.drop(id);
  };

  async function open(id: number, reference: TerminalReference): Promise<void> {
    try {
      await openConversation(id, reference);
    } finally {
      // Whatever the outcome, `opening` only tracks opens in flight; open conversations live in `feeds`.
      opening.delete(id);
      if (!feeds.has(id)) references.delete(id);
    }
  }

  async function openConversation(id: number, reference: TerminalReference): Promise<void> {
    let waiting = false;
    for (;;) {
      const facts = await options.resolveTerminal(reference, lifetime.signal);
      if (lifetime.signal.aborted || !opening.has(id)) return;
      if (!facts) return send({ id, op: "error", code: "terminal_not_found" });
      if (facts.app === undefined)
        return send({ id, op: "unavailable", reason: "not_agent_terminal" });
      if (facts.remoteMachine) return send({ id, op: "unavailable", reason: "remote_machine" });
      if (facts.app !== CLAUDE_CODE_APP)
        return send({ id, op: "unavailable", reason: "unsupported_agent" });
      const resolved = await resolveClaudeConversation({ claudeHome, pid: facts.pid });
      if (lifetime.signal.aborted || !opening.has(id)) return;
      if (resolved.ok) return startConversation(id, resolved);
      if (!NOT_STARTED_REASONS.has(resolved.reason))
        return send({ id, op: "unavailable", reason: resolved.reason });
      // Re-checks the terminal too, so an agent that exits before its first message ends as unavailable.
      if (!waiting) send({ id, op: "not_started" });
      waiting = true;
      const paused = await sleep(notStartedPollMs, true, { signal: lifetime.signal }).catch(
        () => false,
      );
      if (!paused) return;
    }
  }

  async function startConversation(
    id: number,
    resolved: { readonly pid: number; readonly sessionId: string; readonly transcriptPath: string },
  ): Promise<void> {
    let unreadable = false;
    const feed = await startClaudeFeed({
      claudeHome,
      pid: resolved.pid,
      sessionId: resolved.sessionId,
      transcriptPath: resolved.transcriptPath,
      latestCount,
      pollMs: notStartedPollMs,
      onEntries: (entries) => {
        for (const chunk of chunkWithinBudget(entries)) send({ id, op: "entries", entries: chunk });
      },
      onUnreadable: () => {
        unreadable = true;
        if (!feeds.has(id)) return;
        stopFeed(id);
        send({ id, op: "unavailable", reason: "unreadable_transcript" });
      },
    });
    if (lifetime.signal.aborted || !opening.has(id)) return feed.stop();
    if (feed.unreadable || unreadable) {
      feed.stop();
      return send({ id, op: "unavailable", reason: "unreadable_transcript" });
    }
    feeds.set(id, feed);
    const { conversationId, entries, more } = feed.opening;
    send({ id, op: "opened", conversationId, entries: [...entries], ...(more && { more }) });
  }

  /** The page before the earliest entry sent; nothing for a subscription that is not open. */
  function sendOlder(id: number, seq: number): void {
    const page = feeds.get(id)?.older(CONVERSATIONS_OLDER_PAGE_COUNT);
    const more = page?.more === true;
    send({ id, op: "older", seq, entries: [...(page?.entries ?? [])], ...(more && { more }) });
  }

  async function sendMessage(id: number, seq: number, text: string): Promise<void> {
    const reference = references.get(id);
    if (!reference) return send({ id, op: "send_failed", seq, reason: "not_open" });
    if (!options.send) return send({ id, op: "send_failed", seq, reason: "forbidden" });
    const outcome = await options
      .send(reference, text, lifetime.signal)
      .catch(() => "unknown" as const);
    send(
      outcome === "sent"
        ? { id, op: "sent", seq }
        : { id, op: "send_failed", seq, reason: outcome },
    );
  }

  /** The `/` menu's commands for the subscription's agent; none unless it is Claude Code on this computer. */
  async function listCommands(id: number, seq: number): Promise<void> {
    const reference = references.get(id);
    const facts = reference && (await options.resolveTerminal(reference, lifetime.signal));
    const claude = facts?.app === CLAUDE_CODE_APP && !facts.remoteMachine;
    const commands = claude ? await listClaudeCommands(claudeHome, facts.pid) : [];
    if (!lifetime.signal.aborted) send({ id, op: "commands", seq, commands });
  }

  function end(reason: ConversationsEndReason): void {
    if (closed) return;
    send({ id: 0, op: "end", reason });
    close();
    transport.close(reason);
  }

  function close(): void {
    closed = true;
    lifetime.abort();
    for (const id of feeds.keys()) stopFeed(id);
    opening.clear();
    references.clear();
    images.close();
  }

  return {
    receive: (data) => {
      if (closed) return;
      const request = decodeConversationsRequest(data);
      if (!request) {
        // A newer client asking for something this Companion does not have: say so and keep the channel.
        const unknown = decodeUnknownConversationsRequest(data);
        if (!unknown || unknown.id === 0) return end("protocol_error");
        const { id, seq } = unknown;
        return send({ id, op: "unsupported", ...(seq !== undefined && { seq }) });
      }
      if (request.op === "close") {
        opening.delete(request.id);
        return stopFeed(request.id);
      }
      if (request.op === "send") return void sendMessage(request.id, request.seq, request.text);
      if (request.op === "image") return images.receive(request, references.get(request.id));
      if (request.op === "image_cancel") return images.cancel(request.id, request.seq);
      if (request.op === "older") return sendOlder(request.id, request.seq);
      if (request.op === "commands") {
        return void listCommands(request.id, request.seq).catch(() =>
          send({ id: request.id, op: "commands", seq: request.seq, commands: [] }),
        );
      }
      if (
        opening.has(request.id) ||
        feeds.has(request.id) ||
        feeds.size + opening.size >= CONVERSATIONS_MAX_SUBSCRIPTIONS
      ) {
        return send({ id: request.id, op: "error", code: "limit_exceeded" });
      }
      opening.add(request.id);
      references.set(request.id, request.reference);
      void open(request.id, request.reference).catch(() => {
        send({ id: request.id, op: "error", code: "internal_error" });
      });
    },
    end,
    close,
  };
}
