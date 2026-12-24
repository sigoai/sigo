import type { DaemonRpcClient } from "@sigo/daemon-protocol";
import type { TopicCursor } from "@sigo/relay/contract";
import { type TerminalImageType, type TerminalReference } from "@sigo/terminals/contract";

import {
  type ConversationAnswerFailure,
  type ConversationCommand,
  type ConversationConfigFailure,
  type ConversationConfigOption,
  type ConversationEntry,
  type ConversationImageFailure,
  type ConversationNeedsTerminalReason,
  type ConversationSendFailure,
  type ConversationStopFailure,
  type ConversationsEndReason,
  type ConversationsErrorCode,
  type ConversationsRequest,
  type ConversationsResponse,
  type ConversationUnavailableReason,
} from "../contract.ts";
import {
  type ConversationDisplayMode,
  type ConversationDisplaySnapshot,
} from "../offline-display.ts";

export interface ConversationDisplayCache {
  read(): Promise<
    { value: unknown; cursor?: TopicCursor | undefined; savedAt?: number } | undefined
  >;
  save(value: ConversationDisplaySnapshot, cursor: TopicCursor): void;
}

export interface ConversationDisplayOptions {
  readonly cache: ConversationDisplayCache;
  readonly mode: ConversationDisplayMode;
}

// React-free Chat channel client (ADR-0012, SIGO-490): one multiplexed channel per Environment, one subscription
// per watched terminal, deduplicated by entry source id. A dropped channel
// reconnects with backoff and reopens every watched conversation, like the Files channel client.

export interface ConversationNeedsTerminal {
  readonly reason: ConversationNeedsTerminalReason;
}

export interface ConversationSendOptions {
  readonly replaceDraft?: boolean | undefined;
  /** The connection was lost before the answer: the outcome now waits for the transcript, which can take a while. */
  readonly onUnanswered?: (() => void) | undefined;
}

export interface ConversationSendDraftConflict {
  readonly ok: false;
  readonly reason: "has_draft";
  readonly draft: string;
}

export type ConversationSendOutcome =
  | "sent"
  | Exclude<ConversationSendFailure, "has_draft">
  | ConversationSendDraftConflict;

export type ConversationState =
  | { readonly status: "loading" }
  /** The agent has no conversation yet; becomes `open` by itself once one starts. */
  | {
      readonly status: "notStarted";
      readonly config?: readonly ConversationConfigOption[];
      readonly needsTerminal?: ConversationNeedsTerminal | undefined;
    }
  | {
      readonly status: "open";
      readonly conversationId: string;
      readonly entries: readonly ConversationEntry[];
      /** Earlier entries exist (`available`) or are on their way (`loading`); absent once everything is shown. */
      readonly older?: "available" | "loading" | undefined;
      /** The agent's settings, one selector each. */
      readonly config?: readonly ConversationConfigOption[] | undefined;
      /** Active blocking TUI state that must be handled in the terminal before Chat can send input. */
      readonly needsTerminal?: ConversationNeedsTerminal | undefined;
      /** The connection is lost: this is what was read before, and nothing can be sent until it opens again. */
      readonly offline?: true | undefined;
    }
  | { readonly status: "unavailable"; readonly reason: ConversationUnavailableReason }
  | { readonly status: "error"; readonly code: ConversationsErrorCode }
  | { readonly status: "closed"; readonly reason?: ConversationsEndReason };

/** One request on the channel. Image slices carry raw bytes; everything else matches the domain request. */
export type ConversationsChannelRequest =
  | Exclude<ConversationsRequest, { readonly op: "image" }>
  | (Omit<Extract<ConversationsRequest, { readonly op: "image" }>, "data"> & {
      readonly data: Uint8Array<ArrayBuffer>;
    });

export interface ConversationsChannelEvents {
  message(response: ConversationsResponse): void;
  close(): void;
}

/** One open `ConversationsService/Channel` call. */
export interface ConversationsChannel {
  send(request: ConversationsChannelRequest): void;
  close(): void;
}

export interface ConversationsStoreOptions {
  /** The channel ended for a reason the shell should act on (for example `access_revoked`). */
  readonly onEnd?: ((reason: ConversationsEndReason) => void) | undefined;
  readonly reconnectBaseDelayMs?: number | undefined;
  readonly reconnectMaxDelayMs?: number | undefined;
  /** How long a conversation stays open after its last watcher leaves (default 60 s), so a pane that comes back shows it at once. */
  readonly closeDelayMs?: number | undefined;
}

export interface ConversationsClientOptions extends ConversationsStoreOptions {
  /** The Environment's shared RPC client; the channel opens on it while a conversation is watched. */
  readonly rpc: DaemonRpcClient;
}

export interface ConversationsClient {
  /** Starts (or joins) a subscription; returns the unsubscribe function. The listener runs on every change. */
  watch(
    reference: TerminalReference,
    listener: (state: ConversationState) => void,
    display?: ConversationDisplayOptions,
  ): () => void;
  getState(reference: TerminalReference): ConversationState;
  /** Opens a subscription that ended in `error` again; any other state is left alone. */
  retry(reference: TerminalReference): void;
  /**
   * Types `text` into the watched terminal as paste plus Enter (ADR-0012). Only while its Chat is open or waiting for
   * a first message. Nothing is ever resent: after a dropped channel the outcome waits for the reopened transcript, which
   * answers `sent` when it shows the message and `unknown` when it does not. Returns a `has_draft` conflict
   * with the terminal input text when the user has unsent typing in the terminal unless `replaceDraft: true` is set
   * (ADR-0086, SIGO-1037).
   */
  send(
    reference: TerminalReference,
    text: string,
    options?: ConversationSendOptions,
  ): Promise<ConversationSendOutcome>;
  /**
   * Whether the terminal's agent works, from the Inbox; undefined once nobody follows it. A working agent queues
   * messages and records them later, so an unanswered one is not `unknown` until the agent stops working.
   */
  agentWorking(reference: TerminalReference, working: boolean | undefined): void;
  /**
   * Stops the agent's current turn with its own stop key (SIGO-511), under the same conditions as `send`; a dropped
   * channel answers `unknown`.
   */
  stop(reference: TerminalReference): Promise<"stopped" | ConversationStopFailure>;
  /**
   * Answers the question the agent asked in message `entry` without stopping for it, by pressing the named `keys` in
   * order (decision 0131). Only while its Chat is open, and only allowlisted keys (`unavailable` otherwise); Host daemon
   * refuses as `stale` once the question closed, and a dropped channel answers `unknown`.
   */
  answer(
    reference: TerminalReference,
    entry: string,
    keys: readonly string[],
  ): Promise<"sent" | ConversationAnswerFailure>;
  /**
   * Uploads an image pasted into the composer and saves it next to the watched terminal (decision 0090); resolves with
   * its path quoted for the terminal's shell. Aborting `signal` cancels it; a dropped channel answers `failed`.
   */
  uploadImage(
    reference: TerminalReference,
    image: { readonly type: TerminalImageType; readonly bytes: Uint8Array },
    signal?: AbortSignal,
  ): Promise<{ readonly path: string } | ConversationImageFailure>;
  /**
   * Switches an agent setting, including one offered before the first message. On success the new settings
   * are already in the state. A dropped channel answers `unknown`.
   */
  setConfig(
    reference: TerminalReference,
    configId: string,
    value: string,
  ): Promise<"set" | ConversationConfigFailure>;
  /** Asks for the page before the earliest entry shown, while the open conversation has `older: "available"`. */
  loadOlder(reference: TerminalReference): void;
  /** The slash commands the watched terminal's agent takes, for the composer's `/` menu; empty when Chat is not open. */
  commands(reference: TerminalReference): Promise<readonly ConversationCommand[]>;
  /**
   * The message the watched terminal's agent suggests sending next, read from its own input (decision 0127); none when
   * it shows none, Chat is not open, or the channel drops.
   */
  suggestion(reference: TerminalReference): Promise<string | undefined>;
  dispose(): void;
}

/** Stable key of a terminal across clients and hooks. */
export function conversationKey({ environmentId, coreId, terminalId }: TerminalReference): string {
  return `${environmentId}/${coreId}/${terminalId}`;
}

/** End reasons after which reconnecting cannot help: the device lost access, or the peers disagree on the protocol. */
export const FINAL_END_REASONS: ReadonlySet<ConversationsEndReason> = new Set([
  "access_revoked",
  "protocol_error",
]);

export interface Subscription {
  /** Wire id on the current connection; replaced when the channel reconnects. */
  id: number;
  readonly reference: TerminalReference;
  state: ConversationState;
  cursor?: TopicCursor;
  readonly display?: ConversationDisplayOptions | undefined;
  displayBase?: { cursor: TopicCursor; value: ConversationDisplaySnapshot };
  /** Publish the first open state with its settings when they arrive in the next frame. */
  opening?: Extract<ConversationState, { status: "open" }>;
  readonly listeners: Set<(state: ConversationState) => void>;
  /** Set while no one watches: the close waits in case the pane comes back. */
  closeTimer?: ReturnType<typeof setTimeout>;
}

/** One object, so React's repeated store reads of an unwatched terminal see the same state. */
export const LOADING: ConversationState = { status: "loading" };

export function matches(cursor: TopicCursor | undefined, from: TopicCursor): boolean {
  return cursor?.generation === from.generation && cursor.seq === from.seq;
}
