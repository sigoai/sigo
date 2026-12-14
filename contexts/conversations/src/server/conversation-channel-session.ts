import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { sameTerminalReference, type TerminalReference } from "@sigo/terminals/contract";

import {
  ANTIGRAVITY_APP,
  CLAUDE_CODE_APP,
  CODEX_APP,
  CONVERSATIONS_MAX_SUBSCRIPTIONS,
  CONVERSATIONS_OLDER_PAGE_COUNT,
  CONVERSATIONS_OPEN_LATEST_COUNT,
  decodeConversationsRequest,
  decodeUnknownConversationsRequest,
  type ConversationConfigOption,
  type ConversationEntry,
  type ConversationResume,
  type ConversationSendFailure,
  type ConversationStopFailure,
  type ConversationsEndReason,
  type ConversationsResponse,
  type ConversationUnavailableReason,
} from "../contract.ts";
import { conversationDisplayMessages, projectConversationDisplay } from "../offline-display.ts";
import { connectBridge } from "./bridge-feed.ts";
import { bridgeAgentFor } from "./bridge-protocol.ts";
import { listClaudeCommands } from "./claude-commands.ts";
import {
  claudeControls,
  startClaudeFeed,
  type AgentControls,
  type ConversationFeed,
} from "./claude-feed.ts";
import { resolveClaudeConversation } from "./claude-session.ts";
import { claudeSuggestion } from "./claude-suggestion.ts";
import { codexControls, startCodexFeed } from "./codex-feed.ts";
import { codexReportPath, resolveCodexConversation } from "./codex-session.ts";
import type { ConversationReplays } from "./conversation-replay.ts";
import { chunkWithinBudget } from "./frame-budget.ts";
import { ChatImageUploads, type SaveChatImage } from "./image-uploads.ts";

export interface ConversationTerminalFacts {
  /** `status.app` the terminal reports over OSC 7501; undefined for a plain shell. */
  readonly app: string | undefined;
  /** `foreground.pid`: the program itself when launched as a single command. */
  readonly pid: number | undefined;
  /** The terminal runs on a remote machine, so its pid and transcript are not on this computer. */
  readonly remoteMachine?: boolean | undefined;
  /** The launch token Sigo labelled a Codex terminal with when it added the Chat hook; checked before use. */
  readonly codexChat?: string | undefined;
}

/** A conversation found and ready to follow, or why there is none (yet). */
type Opening =
  | { readonly ok: true; readonly start: (callbacks: FeedCallbacks) => Promise<ConversationFeed> }
  | { readonly ok: false; readonly reason: ConversationUnavailableReason };

/** What every feed gets from the channel: how much to open with, how often to poll, and where entries go. */
interface FeedCallbacks {
  readonly latestCount: number;
  readonly pollMs: number;
  readonly onEntries: (entries: readonly ConversationEntry[]) => void;
  readonly onUnreadable: () => void;
  /** The agent's settings changed: a Chat bridge's agent reported it, or Claude Code's or Codex's record says so. */
  readonly onConfig: (options: readonly ConversationConfigOption[]) => void;
  /** Types text into the agent's terminal as a Chat message goes (paste plus Enter): how a setting's command is sent. */
  readonly type: (text: string) => Promise<"sent" | ConversationSendFailure>;
}

export interface ConversationChannelTransport {
  send(text: string): void;
  close(reason: ConversationsEndReason): void;
}

/** No conversation yet: Claude writes its transcript, and Codex runs its hook, on the first message. */
const NOT_STARTED_REASONS: ReadonlySet<ConversationUnavailableReason> = new Set([
  "no_session_for_pid",
  "transcript_not_found",
]);

/**
 * The agent process whose settings Chat offers before its first message: Codex by the token Sigo launched it with,
 * Claude Code by its pid. A new token means another process, whose settings are read again.
 */
function startToken(facts: ConversationTerminalFacts | undefined): string | undefined {
  if (!facts || facts.remoteMachine) return undefined;
  if (facts.app === CODEX_APP) return facts.codexChat;
  return facts.app === CLAUDE_CODE_APP && facts.pid !== undefined
    ? `claude:${facts.pid}`
    : undefined;
}

export interface ConversationChannelSessionOptions {
  readonly replay?: { streams: ConversationReplays; scope: string } | undefined;
  readonly transport: ConversationChannelTransport;
  readonly claudeHome: string;
  /** Folder the Codex Chat hook reports into (see `codexChatHookArgs`); omitted, Codex has no Chat. */
  readonly codexReports?: string | undefined;
  /** Folder Chat bridges listen in, one socket per bridge process ID; omitted, bridge terminals have no Chat. */
  readonly bridges?: string | undefined;
  /** Whether this device may type into terminals, which a message handed to a Chat bridge needs too; omitted, it may not. */
  readonly mayControl?: (() => boolean) | undefined;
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
  /**
   * Stops the agent's turn with the program's own stop key (SIGO-511); omitted, every Stop is refused as `forbidden`.
   * Resolves `not_stopped` when the key went in but the agent kept working.
   */
  readonly stop?:
    | ((
        reference: TerminalReference,
        signal: AbortSignal,
      ) => Promise<"stopped" | ConversationStopFailure>)
    | undefined;
  /** The terminal's screen as text, for what an agent shows only there (decision 0127); omitted, nothing is read. */
  readonly readScreen?:
    | ((reference: TerminalReference, signal: AbortSignal) => Promise<string | undefined>)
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
  const feeds = new Map<number, ConversationFeed>();
  const opening = new Map<number, { token: string; controls: AgentControls } | undefined>();
  /** Terminal of each live subscription (opening or open), so a send reaches only a terminal whose Chat is shown. */
  const references = new Map<number, TerminalReference>();
  let closed = false;

  const send = (frame: ConversationsResponse): void => {
    if (!closed) transport.send(JSON.stringify(frame));
  };
  /** The open conversation of `reference`'s terminal, if a subscription follows it. */
  const feedOf = (reference: TerminalReference): ConversationFeed | undefined => {
    for (const [id, followed] of references)
      if (sameTerminalReference(followed, reference) && feeds.has(id)) return feeds.get(id);
    return undefined;
  };
  // A Chat bridge takes a pasted image itself when its agent takes images, and refuses it when the agent does not.
  const saveImage = options.saveImage;
  const images = new ChatImageUploads(
    saveImage &&
      (async (reference, type, bytes, signal) => {
        const feed = feedOf(reference);
        if (feed?.refusesImages) return "unavailable";
        const agent = feed?.attachImage?.bind(feed);
        return agent
          ? saveImage(reference, type, bytes, signal, agent)
          : saveImage(reference, type, bytes, signal);
      }),
    send,
  );
  const stopFeed = (id: number): void => {
    feeds.get(id)?.stop();
    feeds.delete(id);
    references.delete(id);
    images.drop(id);
  };

  async function open(
    id: number,
    reference: TerminalReference,
    resume?: ConversationResume,
  ): Promise<void> {
    try {
      await openConversation(id, reference, resume);
    } finally {
      // Whatever the outcome, `opening` only tracks opens in flight; open conversations live in `feeds`.
      opening.delete(id);
      if (!feeds.has(id)) references.delete(id);
    }
  }

  async function openConversation(
    id: number,
    reference: TerminalReference,
    resume?: ConversationResume,
  ): Promise<void> {
    /** What the subscription was last told while it waits: not started, or signed out. */
    let told: "not_started" | "agent_signed_out" | undefined;
    for (;;) {
      const facts = await options.resolveTerminal(reference, lifetime.signal);
      if (lifetime.signal.aborted || !opening.has(id)) return;
      if (!facts) return send({ id, op: "error", code: "terminal_not_found" });
      if (facts.app === undefined)
        return send({ id, op: "unavailable", reason: "not_agent_terminal" });
      if (facts.remoteMachine) return send({ id, op: "unavailable", reason: "remote_machine" });
      const source = conversationSource(facts);
      if ("reason" in source) return send({ id, op: "unavailable", reason: source.reason });
      const resolved = await source.open();
      if (lifetime.signal.aborted || !opening.has(id)) return;
      if (resolved.ok) {
        opening.set(id, undefined);
        return startConversation(id, resolved.start, resume);
      }
      const signedOut = resolved.reason === "agent_signed_out";
      if (!NOT_STARTED_REASONS.has(resolved.reason) && !signedOut)
        return send({ id, op: "unavailable", reason: resolved.reason });
      // Re-checks the terminal too, so an agent that exits before its first message ends as unavailable. A signed-out
      // bridge stays unavailable until its agent is signed in, then opens without the user asking again.
      const waiting = signedOut ? "agent_signed_out" : "not_started";
      const token = startToken(facts);
      const pending = opening.get(id);
      if (told !== waiting || pending?.token !== token) {
        opening.set(id, undefined);
        if (token) {
          const callbacks = {
            type: async (text: string) => {
              const live = await options.resolveTerminal(reference, lifetime.signal);
              if (opening.get(id)?.controls !== controls || startToken(live) !== token)
                return "not_open" as const;
              return options.send?.(reference, text, lifetime.signal) ?? "forbidden";
            },
            onConfig: (config: readonly ConversationConfigOption[]) => {
              if (opening.get(id)?.controls === controls)
                send({ id, op: "config", options: [...config] });
            },
          };
          const controls =
            facts.app === CODEX_APP
              ? codexControls(callbacks)
              : claudeControls({ claudeHome, ...callbacks });
          await controls.refresh();
          if (!opening.has(id)) return;
          opening.set(id, { token, controls });
          const config = controls.config();
          send({ id, op: "not_started", ...(config.length > 0 && { config: [...config] }) });
        } else {
          send(
            signedOut
              ? { id, op: "unavailable", reason: "agent_signed_out" }
              : { id, op: "not_started" },
          );
        }
      } else if (
        pending &&
        facts.app === CODEX_APP &&
        !pending.controls.config().some((setting) => setting.id === "model")
      ) {
        // Codex may still be writing its model catalog on first launch.
        await pending.controls.refresh();
      }
      told = waiting;
      const paused = await sleep(notStartedPollMs, true, { signal: lifetime.signal }).catch(
        () => false,
      );
      if (!paused) return;
    }
  }

  /** How to find and follow the conversation of the agent in a terminal, or why Chat cannot. */
  function conversationSource(
    facts: ConversationTerminalFacts,
  ):
    | { readonly reason: ConversationUnavailableReason }
    | { readonly open: () => Promise<Opening> } {
    const { pid } = facts;
    if (facts.app === CLAUDE_CODE_APP) {
      if (pid === undefined) return { reason: "no_foreground_process" };
      return {
        open: async () => {
          const resolved = await resolveClaudeConversation({ claudeHome, pid });
          if (!resolved.ok) return resolved;
          return {
            ok: true,
            start: (callbacks) => startClaudeFeed({ claudeHome, ...resolved, ...callbacks }),
          };
        },
      };
    }
    if (facts.app === CODEX_APP) {
      const reportPath =
        options.codexReports && facts.codexChat
          ? codexReportPath(options.codexReports, facts.codexChat)
          : undefined;
      if (!reportPath) return { reason: "not_launched_by_sigo" };
      return {
        open: async () => {
          const resolved = await resolveCodexConversation(reportPath);
          if (!resolved.ok) return resolved;
          return {
            ok: true,
            start: (callbacks) => startCodexFeed({ reportPath, ...resolved, ...callbacks }),
          };
        },
      };
    }
    if (bridgeAgentFor(facts.app)) {
      if (!options.bridges || pid === undefined) return { reason: "not_launched_by_sigo" };
      // The bridge listens once it knows whether there is a conversation; until then (or if it stops answering) there
      // is none to show yet, and the terminal is checked again.
      const socketPath = join(options.bridges, `${pid}.sock`);
      return {
        open: async () =>
          (await connectBridge(socketPath).catch(() => undefined)) ?? {
            ok: false,
            reason: "no_session_for_pid",
          },
      };
    }
    // The agent's own TUI, started without the bridge: nothing names its conversation.
    if (facts.app === ANTIGRAVITY_APP) return { reason: "not_launched_by_sigo" };
    return { reason: "unsupported_agent" };
  }

  async function startConversation(
    id: number,
    start: (feed: FeedCallbacks) => Promise<ConversationFeed>,
    resume?: ConversationResume,
  ): Promise<void> {
    let unreadable = false;
    const reference = references.get(id);
    // The transcript is already live while the feed reads its initial settings.
    const early: ConversationEntry[][] = [];
    let replay: ReturnType<ConversationReplays["open"]> | undefined;
    let display: { id: string; replay: ReturnType<ConversationReplays["open"]> } | undefined;
    const displayRequest = resume?.display;
    function sendEntries(entries: ConversationEntry[]) {
      if (display && displayRequest) {
        const projected = conversationDisplayMessages(entries, displayRequest.mode);
        if (projected.length > 0) {
          const change = display.replay.advance(projected);
          if (change)
            send({
              id,
              op: "display",
              value: projectConversationDisplay(display.id, projected, displayRequest.mode),
              ...change,
            });
        }
      }
      const update = replay?.advance(entries);
      if (replay && !update) return;
      send({ id, op: "entries", entries, ...update });
    }
    const feed = await start({
      type: (text) =>
        (reference && options.send?.(reference, text, lifetime.signal)) ??
        Promise.resolve("forbidden"),
      latestCount,
      pollMs: notStartedPollMs,
      onEntries: (entries) => {
        for (const chunk of chunkWithinBudget(entries)) {
          if (feeds.has(id)) sendEntries(chunk);
          else if (opening.has(id)) early.push(chunk);
        }
      },
      onConfig: (options) => {
        if (feeds.has(id)) send({ id, op: "config", options: [...options] });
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
    const config = feed.config?.() ?? [];
    if (options.replay && reference && resume)
      replay = options.replay.streams.open(
        options.replay.scope,
        reference,
        conversationId,
        entries,
        more,
        resume.cursor,
      );
    if (options.replay && reference && displayRequest) {
      const projected = conversationDisplayMessages(entries, displayRequest.mode);
      const next = options.replay.streams.open(
        JSON.stringify([options.replay.scope, "display", displayRequest.mode]),
        reference,
        conversationId,
        projected,
        more,
        displayRequest.cursor,
      );
      display = { id: conversationId, replay: next };
      send({
        id,
        op: "display",
        value: projectConversationDisplay(conversationId, next.entries, displayRequest.mode),
        cursor: next.cursor,
        ...(next.from && { from: next.from }),
      });
    }
    send({
      id,
      op: "opened",
      conversationId,
      entries: [...(replay?.entries ?? entries)],
      ...(replay && { cursor: replay.cursor, ...(replay.from && { from: replay.from }) }),
      ...(more && { more }),
      ...(feed.refusesImages && { images: false as const }),
      ...(config.length > 0 && { configFollows: true as const }),
    });
    if (config.length > 0) send({ id, op: "config", options: [...config] });
    for (const chunk of early) sendEntries(chunk);
    early.length = 0;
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
    const feed = feeds.get(id);
    // A Chat bridge takes the message itself; any other agent gets it typed into its terminal.
    const delivery = feed?.send
      ? options.mayControl?.()
        ? feed.send(text)
        : undefined
      : options.send?.(reference, text, lifetime.signal);
    if (!delivery) return send({ id, op: "send_failed", seq, reason: "forbidden" });
    const outcome = await delivery.catch(() => "unknown" as const);
    send(
      outcome === "sent"
        ? { id, op: "sent", seq }
        : { id, op: "send_failed", seq, reason: outcome },
    );
  }

  async function stopTurn(id: number, seq: number): Promise<void> {
    const reference = references.get(id);
    if (!reference) return send({ id, op: "stop_failed", seq, reason: "not_open" });
    const feed = feeds.get(id);
    // A Chat bridge stops its turn itself, through ACP; for any other agent core presses its stop key.
    const stopping = feed?.stopTurn
      ? options.mayControl?.()
        ? feed.stopTurn()
        : undefined
      : options.stop?.(reference, lifetime.signal);
    if (!stopping) return send({ id, op: "stop_failed", seq, reason: "forbidden" });
    const outcome = await stopping.catch(() => "unknown" as const);
    send(
      outcome === "stopped"
        ? { id, op: "stopped", seq }
        : { id, op: "stop_failed", seq, reason: outcome },
    );
  }

  /**
   * Switches one of the agent's settings: a Chat bridge's agent takes it itself, Claude Code and Codex by the command
   * typed into their terminal (decision 0114). The new settings reach the subscription as the agent reports them.
   */
  async function setConfig(id: number, seq: number, configId: string, value: string) {
    const feed = feeds.get(id) ?? opening.get(id)?.controls;
    if (!references.has(id) || !feed)
      return send({ id, op: "config_failed", seq, reason: "not_open" });
    if (!feed.setConfig) return send({ id, op: "config_failed", seq, reason: "unavailable" });
    if (!options.mayControl?.()) return send({ id, op: "config_failed", seq, reason: "forbidden" });
    const outcome = await feed.setConfig(configId, value).catch(() => "unknown" as const);
    send(
      outcome === "set"
        ? { id, op: "config_set", seq }
        : { id, op: "config_failed", seq, reason: outcome },
    );
  }

  /** The `/` menu's commands for the subscription's agent: a Chat bridge's, or Claude Code's on this computer. */
  async function listCommands(id: number, seq: number): Promise<void> {
    const bridged = feeds.get(id)?.commands?.();
    if (bridged) return send({ id, op: "commands", seq, commands: [...bridged] });
    const reference = references.get(id);
    const facts = reference && (await options.resolveTerminal(reference, lifetime.signal));
    const claude = facts?.app === CLAUDE_CODE_APP && !facts.remoteMachine;
    const commands = claude ? await listClaudeCommands(claudeHome, facts.pid) : [];
    if (!lifetime.signal.aborted) send({ id, op: "commands", seq, commands });
  }

  /** The message Claude Code suggests next, read off its input on screen; other agents show none (decision 0127). */
  async function readSuggestion(id: number, seq: number): Promise<void> {
    const reference = feeds.has(id) ? references.get(id) : undefined;
    const facts = reference && (await options.resolveTerminal(reference, lifetime.signal));
    const screen =
      reference && facts?.app === CLAUDE_CODE_APP
        ? await options.readScreen?.(reference, lifetime.signal)
        : undefined;
    const text = screen === undefined ? undefined : claudeSuggestion(screen);
    if (!lifetime.signal.aborted) send({ id, op: "suggestion", seq, ...(text && { text }) });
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
        // A newer client asking for something this Host daemon does not have: say so and keep the channel.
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
      if (request.op === "stop") return void stopTurn(request.id, request.seq);
      if (request.op === "image") return images.receive(request, references.get(request.id));
      if (request.op === "image_cancel") return images.cancel(request.id, request.seq);
      if (request.op === "older") return sendOlder(request.id, request.seq);
      if (request.op === "set_config")
        return void setConfig(request.id, request.seq, request.configId, request.value);
      if (request.op === "commands") {
        return void listCommands(request.id, request.seq).catch(() =>
          send({ id: request.id, op: "commands", seq: request.seq, commands: [] }),
        );
      }
      if (request.op === "suggestion") {
        return void readSuggestion(request.id, request.seq).catch(() =>
          send({ id: request.id, op: "suggestion", seq: request.seq }),
        );
      }
      if (
        opening.has(request.id) ||
        feeds.has(request.id) ||
        feeds.size + opening.size >= CONVERSATIONS_MAX_SUBSCRIPTIONS
      ) {
        return send({ id: request.id, op: "error", code: "limit_exceeded" });
      }
      opening.set(request.id, undefined);
      references.set(request.id, request.reference);
      void open(request.id, request.reference, request.resume).catch(() => {
        send({ id: request.id, op: "error", code: "internal_error" });
      });
    },
    end,
    close,
  };
}
