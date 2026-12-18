import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

import { CoreRpcError, isWriteOutcomeUnknown, type CoreSessions } from "@sigo/environment/server";

import type {
  ControlHolder,
  ControlReceipt,
  ControlVersion,
  InboxHandler,
  QuickReplySend,
  TerminalReference,
} from "../contract.ts";
import { findLiveTerminal } from "../infrastructure/core-directory.ts";
import { recordHandler } from "./terminal-control-presence.ts";
import {
  CLEAR_AGENT_INPUT,
  coreInputOf,
  isTerminalUnavailable,
  targetKey,
  type Observer,
  type TerminalObservers,
} from "./terminal-control-types.ts";
import type { TerminalStreamLease } from "./terminal-streams.ts";

/**
 * Pause between the keys of an answer, so the program draws what one opened before the next: Codex 0.177 takes a digit
 * only on an option it has drawn, and ignored one sent in the same write as the Shift+Left that opened its panel.
 */
const ANSWER_KEY_PAUSE_MS = 250;

export interface TerminalInputOptions {
  coreSessions: CoreSessions;
  environmentId: string;
  records: Map<string, InboxHandler>;
  replied: Map<string, ControlHolder>;
  terminals: Map<string, TerminalObservers>;
  observers: Map<string, Observer>;
  publish(group: TerminalObservers): void;
  release(group: TerminalObservers, lease: NonNullable<TerminalObservers["lease"]>): void;
}

/** Quick reply, Chat send, and interrupt paths that write to core without creating a viewer. */
export class TerminalInputController {
  private readonly coreSessions: CoreSessions;
  private readonly environmentId: string;
  private readonly records: Map<string, InboxHandler>;
  private readonly replied: Map<string, ControlHolder>;
  private readonly terminals: Map<string, TerminalObservers>;
  private readonly observers: Map<string, Observer>;
  private readonly publish: (group: TerminalObservers) => void;
  private readonly release: (
    group: TerminalObservers,
    lease: NonNullable<TerminalObservers["lease"]>,
  ) => void;

  constructor(options: TerminalInputOptions) {
    this.coreSessions = options.coreSessions;
    this.environmentId = options.environmentId;
    this.records = options.records;
    this.replied = options.replied;
    this.terminals = options.terminals;
    this.observers = options.observers;
    this.publish = (group) => options.publish(group);
    this.release = (group, lease) => options.release(group, lease);
  }

  /**
   * Quick reply: takes control as `holder` and sends input directly to core (without creating a viewer or resizing the PTY).
   * Once input is delivered, any control held through this instance is released and all viewers see `holder` in control until someone takes control again;
   * if delivery fails, the current holder is unchanged. Caller must verify the request is still current first.
   */
  async reply(
    reference: TerminalReference,
    holder: ControlHolder,
    input: QuickReplySend,
    signal: AbortSignal,
  ): Promise<"sent" | "unavailable" | "unknown"> {
    const key = targetKey(reference);
    const previous = this.records.get(key);
    const single = input.kind === "keys" ? undefined : input;
    // Credit the reply before sending: the agent can leave blocked before the write resolves, and a stale check
    // landing in between must already name this holder. An unknown outcome may have been delivered, so it keeps the credit.
    recordHandler(this.records, key, { holder, at: Date.now(), input: single ?? null });
    let pressed = 0;
    try {
      const core = await findLiveTerminal(this.coreSessions, this.environmentId, reference, signal);
      if (single) await core.input(reference.terminalId, coreInputOf(single), signal);
      else if (input.kind === "keys")
        for (const name of input.keys) {
          if (pressed > 0) await sleep(ANSWER_KEY_PAUSE_MS, undefined, { signal });
          await core.input(reference.terminalId, { keys: [name] }, signal);
          pressed += 1;
        }
    } catch (error) {
      if (isWriteOutcomeUnknown(error) || pressed > 0) return "unknown";
      if (previous) recordHandler(this.records, key, previous);
      else this.records.delete(key);
      if (!isTerminalUnavailable(error)) throw error;
      return "unavailable";
    }
    this.replied.set(key, holder);
    const group = this.terminals.get(key);
    if (group?.lease) this.release(group, group.lease);
    else if (group) {
      group.generation = randomUUID();
      this.publish(group);
    }
    return "sent";
  }

  /**
   * A message from the Chat composer (ADR-0012): the agent's input emptied, then pasted plus Enter, refused by core
   * while the agent waits on a request. What Chat sends is what its composer holds (decision 0119 §8). It never resizes
   * the PTY: a held lease keeps its viewer (and so the size); with none, `holder` takes input ownership as a Quick reply
   * does.
   */
  async send(
    reference: TerminalReference,
    holder: ControlHolder,
    text: string,
    signal: AbortSignal,
  ): Promise<"sent" | "blocked" | "unavailable" | "unknown"> {
    try {
      const core = await findLiveTerminal(this.coreSessions, this.environmentId, reference, signal);
      // A request that opens in between ignores Ctrl+U (no agent binds it there); core then refuses the text.
      await core.input(reference.terminalId, { keys: CLEAR_AGENT_INPUT }, signal);
      await core.input(reference.terminalId, { text, unlessBlocked: true }, signal);
    } catch (error) {
      if (isWriteOutcomeUnknown(error)) return "unknown";
      if (error instanceof CoreRpcError && error.kind === "blocked") return "blocked";
      if (!isTerminalUnavailable(error)) throw error;
      return "unavailable";
    }
    this.credit(reference, holder);
    return "sent";
  }

  /**
   * Presses named `keys` one after another to answer a question the agent asked at `since` (ms) without stopping for
   * it (decision 0131). Refused as `stale` when anyone typed into the terminal through Sigo since it was asked, or when
   * `open` says it closed before a key; like `send`, it never resizes the PTY, and any key that went in credits `holder`.
   */
  async answerQuestion(
    reference: TerminalReference,
    holder: ControlHolder,
    keys: readonly string[],
    since: number,
    open: () => Promise<boolean>,
    signal: AbortSignal,
  ): Promise<"sent" | "stale" | "unavailable" | "unknown"> {
    const key = targetKey(reference);
    const previous = this.records.get(key);
    if ((previous?.at ?? Number.NEGATIVE_INFINITY) >= since) return "stale";
    // Claimed before the first key, as a Quick reply is, so an answer racing this one from another device is stale.
    recordHandler(this.records, key, { holder, at: Date.now(), input: null });
    let pressed = 0;
    try {
      const core = await findLiveTerminal(this.coreSessions, this.environmentId, reference, signal);
      for (const key of keys) {
        if (pressed > 0) await sleep(ANSWER_KEY_PAUSE_MS, undefined, { signal });
        if (!(await open())) return "stale";
        await core.input(reference.terminalId, { keys: [key] }, signal);
        pressed += 1;
      }
    } catch (error) {
      if (isWriteOutcomeUnknown(error)) return "unknown";
      if (!isTerminalUnavailable(error)) throw error;
      return "unavailable";
    } finally {
      if (pressed > 0) this.credit(reference, holder);
      else if (previous) recordHandler(this.records, key, previous);
      else this.records.delete(key);
    }
    return "sent";
  }

  /** Input from Chat reached the terminal: `holder` handled it and, with no lease held, now owns input. */
  private credit(reference: TerminalReference, holder: ControlHolder): void {
    const key = targetKey(reference);
    recordHandler(this.records, key, { holder, at: Date.now(), input: null });
    const group = this.terminals.get(key);
    if (!group?.lease) {
      this.replied.set(key, holder);
      if (group) {
        group.generation = randomUUID();
        this.publish(group);
      }
    }
  }

  /**
   * Stop from the Chat composer (SIGO-511): core presses the program's own stop key and reports whether the turn
   * stopped. Like `send`, it never resizes the PTY and, with no lease held, gives `holder` input ownership.
   */
  async interrupt(
    reference: TerminalReference,
    holder: ControlHolder,
    signal: AbortSignal,
  ): Promise<"stopped" | "not_stopped" | "unavailable" | "unknown"> {
    let outcome: string;
    try {
      const core = await findLiveTerminal(this.coreSessions, this.environmentId, reference, signal);
      if (!core.interrupt) return "unavailable";
      ({ outcome } = await core.interrupt(reference.terminalId, signal));
    } catch (error) {
      if (isWriteOutcomeUnknown(error)) return "unknown";
      if (!isTerminalUnavailable(error)) throw error;
      return "unavailable";
    }
    this.credit(reference, holder);
    return outcome === "stopped" ? "stopped" : "not_stopped";
  }

  write(
    session: string,
    reference: ControlVersion & ControlReceipt,
    command: Parameters<TerminalStreamLease["send"]>[0],
  ): "accepted" | "conflict" | "unavailable" | "unknown" {
    const held = this.heldLease(session, reference);
    if (!held) return "conflict";
    const { group, lease, active } = held;
    try {
      if (!active.send(command)) return "unavailable";
    } catch (error) {
      // Write sent but receipt lost (SIGO-260): outcome unknown; caller must not retry automatically.
      if (isWriteOutcomeUnknown(error)) return "unknown";
      return "unavailable";
    }
    if (command.kind === "data")
      recordHandler(this.records, group.key, {
        holder: lease.holder,
        at: Date.now(),
        input: null,
      });
    return "accepted";
  }

  /** Whether this stream currently holds input control with this receipt (not suspended). */
  holds(session: string, reference: ControlVersion & ControlReceipt): boolean {
    return this.heldLease(session, reference) !== undefined;
  }

  private heldLease(
    session: string,
    reference: ControlVersion & ControlReceipt,
  ):
    | {
        group: TerminalObservers;
        lease: NonNullable<TerminalObservers["lease"]>;
        active: TerminalStreamLease;
      }
    | undefined {
    const group = this.authorizedObserver(session, reference)?.group;
    const lease = group?.lease;
    if (
      !group ||
      !lease?.active ||
      lease.suspended ||
      lease.streamId !== reference.streamId ||
      lease.receipt !== reference.receipt
    )
      return undefined;
    return { group, lease, active: lease.active };
  }

  private authorizedObserver(session: string, version: ControlVersion): Observer | undefined {
    const observer = this.observers.get(version.streamId);
    if (
      observer?.visible &&
      observer.session === session &&
      observer.group.generation === version.generation
    )
      return observer;
    return undefined;
  }
}
