import { type TerminalImageType, type TerminalReference } from "@sigo/terminals/contract";

import {
  chatAgent,
  type AnswerKey,
  type ConversationAnswerFailure,
  type ConversationCommand,
  type ConversationConfigFailure,
  type ConversationConfigOption,
  type ConversationEntry,
  type ConversationSendFailure,
  type ConversationStopFailure,
  type ConversationsEndReason,
  type ConversationUnavailableReason,
} from "../contract.ts";
import type { ConversationReplays } from "./conversation-replay.ts";
import { type ChatImageOutcome, type SaveChatImage } from "./image-uploads.ts";

export interface ConversationTerminalFacts {
  /** `status.app` the terminal reports over OSC 7501; undefined for a plain shell. */
  readonly app: string | undefined;
  /** `status.state` it reports (`working`, `blocked`, ...), when it does. */
  readonly state?: string | undefined;
  /** `foreground.pid`: the program itself when launched as a single command. */
  readonly pid: number | undefined;
  /** The terminal runs on a remote machine, so its pid and transcript are not on this computer. */
  readonly remoteMachine?: boolean | undefined;
  /** The launch token Sigo labelled a Codex terminal with when it added the Chat hook; checked before use. */
  readonly codexChat?: string | undefined;
  /** The launch token Sigo labelled a Claude Code terminal with when it added the permission hook; checked before use. */
  readonly claudeChat?: string | undefined;
}

export interface ConversationFeed {
  /** The transcript already kept failing to parse: Chat cannot show it (ADR-0012 fail safe). */
  readonly unreadable: boolean;
  /** What Chat opens with: the conversation, its latest entries, and whether earlier ones exist. */
  readonly opening: {
    readonly conversationId: string;
    readonly entries: readonly ConversationEntry[];
    readonly more: boolean;
  };
  /** The entries just before the earliest sent, newest that fit first; `more` while earlier ones remain. */
  older(count: number): { readonly entries: readonly ConversationEntry[]; readonly more: boolean };
  /** Hands a composer message to the agent directly (a Chat bridge); without it, messages are typed into the terminal. */
  send?(text: string): Promise<"sent" | ConversationSendFailure>;
  /** The agent's slash commands as it reported them (a Chat bridge); without it, Claude Code's are listed. */
  commands?(): readonly ConversationCommand[];
  /**
   * The agent's settings: what a Chat bridge's agent reports (ACP config options), or what Claude Code and Codex keep
   * (decision 0114); without it, Chat shows none.
   */
  config?(): readonly ConversationConfigOption[];
  setConfig?(configId: string, value: string): Promise<"set" | ConversationConfigFailure>;
  /** Stops the agent's turn itself (a Chat bridge cancels it through ACP); without it, core presses the stop key. */
  stopTurn?(): Promise<"stopped" | ConversationStopFailure>;
  /**
   * Hands a pasted image to the agent directly (a Chat bridge whose agent takes images), answering with what stands for
   * it in a message; without it, images are saved next to the terminal (ADR-0027).
   */
  attachImage?(type: TerminalImageType, bytes: Uint8Array): Promise<ChatImageOutcome>;
  /** The agent takes no images (a Chat bridge whose agent does not declare image input). */
  readonly refusesImages?: true | undefined;
  stop(): void;
}

/** An agent's settings offered before its first message, while it has no conversation to follow yet. */
export interface AgentControls extends Required<Pick<ConversationFeed, "config" | "setConfig">> {
  refresh(): Promise<void>;
}

/** A conversation found and ready to follow, or why there is none (yet). */
export type Opening =
  | { readonly ok: true; readonly start: (callbacks: FeedCallbacks) => Promise<ConversationFeed> }
  | { readonly ok: false; readonly reason: ConversationUnavailableReason };

/** What every feed gets from the channel: how much to open with, how often to poll, and where entries go. */
export interface FeedCallbacks {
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
export const NOT_STARTED_REASONS: ReadonlySet<ConversationUnavailableReason> = new Set([
  "no_conversation_for_pid",
  "transcript_not_found",
]);

/**
 * The agent process whose settings Chat offers before its first message: Codex by the token Sigo launched it with,
 * Claude Code by its pid. A new token means another process, whose settings are read again.
 */
export function startToken(facts: ConversationTerminalFacts | undefined): string | undefined {
  if (!facts || facts.remoteMachine) return undefined;
  const source = chatAgent(facts.app)?.source;
  if (source === "rollout") return facts.codexChat;
  return source === "transcript" && facts.pid !== undefined ? `claude:${facts.pid}` : undefined;
}

export interface ConversationChannelSessionOptions {
  readonly replay?: { streams: ConversationReplays; scope: string } | undefined;
  readonly transport: ConversationChannelTransport;
  readonly claudeHome: string;
  /**
   * Folder the agents' Chat hooks report into (`codexChatHookArgs`, `claudePermissionSettings`); omitted, Codex has no
   * Chat and Claude Code's permission requests offer bare keys.
   */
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
  /**
   * Presses `keys` one after another to answer a question the agent asked at `since` (ms) without stopping for it
   * (decision 0131), each only while `open` still says so; refused as `stale` once anyone typed into the terminal
   * through Sigo since it was asked. Omitted, every answer is refused as `forbidden`.
   */
  readonly answer?:
    | ((
        reference: TerminalReference,
        keys: readonly AnswerKey[],
        since: number,
        open: () => Promise<boolean>,
        signal: AbortSignal,
      ) => Promise<"sent" | ConversationAnswerFailure>)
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
