import { isCoreFailure } from "@sigo/environment/server";

import type {
  ControlHolder,
  QuickReplyInput,
  TerminalControlEvent,
  TerminalReference,
} from "../contract.ts";
import { TerminalUnavailable } from "../infrastructure/core-directory.ts";
import type {
  TerminalChannelOpener,
  TerminalStreamLease,
  TerminalStreamsOptions,
} from "./terminal-streams.ts";

export interface Observer {
  reference: TerminalReference;
  session: string;
  /** Identity of this observe stream as shown to other viewers (presence projection). */
  viewer: ControlHolder;
  visible: boolean;
  visibilityRevision: number;
  group: TerminalObservers;
  publish: (event: TerminalControlEvent) => void;
}

export interface ControlLease {
  streamId: string;
  holder: ControlHolder;
  receipt: string;
  controller: AbortController;
  active?: TerminalStreamLease;
  suspended?: boolean;
}

export interface TerminalObservers {
  key: string;
  target: TerminalTarget;
  generation: string;
  streams: Set<string>;
  lease?: ControlLease;
}

/** Location of a terminal within an environment (omits environmentId since each TerminalControl serves one environment). */
export interface TerminalTarget {
  coreId: string;
  terminalId: string;
}

export interface TerminalControlOptions {
  /**
   * Called when a party opens an observe stream for a terminal; `viewer` is its identity in the presence projection
   * (Host daemon only clears handoffs pointing to it when a device opens it, not when the Local owner does).
   */
  onObserve?: (target: TerminalTarget, viewer: ControlHolder) => void;
  /** Underlying channel opener (tests substitute a fake core); defaults to the environment's core sessions. */
  channels?: TerminalChannelOpener;
  streams?: TerminalStreamsOptions;
}

export function targetKey({ coreId, terminalId }: TerminalTarget): string {
  return JSON.stringify([coreId, terminalId]);
}

export const COMPUTER: ControlHolder = { kind: "computer" };

/** Keep control records only for the most recent terminals (bounded); oldest-updated entries are evicted first. */
export const MAX_CONTROL_RECORDS = 512;

/**
 * What empties the agent's own input before a Chat message is typed (decision 0119 §8): Claude Code and Codex delete a
 * line, or the line break before it, per Ctrl+U, and ignore it on an empty input. Claude Code puts a message stopped
 * before its answer back there, and text typed in the terminal view stays there; either would be sent with the message.
 * shortcut: a fixed count clears at most 32 lines; count the lines left behind if longer drafts turn up.
 */
export const CLEAR_AGENT_INPUT: readonly string[] = Array.from({ length: 64 }, () => "ctrl+u");

/** Maps Quick reply input to core named keys or pasted text (core key names match the allowlist). */
export function coreInputOf(input: QuickReplyInput): { keys: string[] } | { text: string } {
  return input.kind === "key" ? { keys: [input.key] } : { text: input.text };
}

export function isTerminalUnavailable(error: unknown): boolean {
  return error instanceof TerminalUnavailable || isCoreFailure(error);
}
