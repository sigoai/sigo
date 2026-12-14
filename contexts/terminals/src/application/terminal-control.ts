import { randomUUID } from "node:crypto";

import {
  CoreRpcError,
  isCoreFailure,
  isWriteOutcomeUnknown,
  type CoreObservationRoute,
  type CoreSessions,
} from "@sigo/environment/server";

import {
  MAX_VIEWERS,
  type ControlHolder,
  type ControlReceipt,
  type ControlVersion,
  type InboxHandler,
  type QuickReplyInput,
  type TerminalControlEvent,
  type TerminalGrid,
  type TerminalReference,
} from "../contract.ts";
import { findLiveTerminal, TerminalUnavailable } from "../infrastructure/core-directory.ts";
import {
  coreChannelOpener,
  TerminalStreams,
  type TerminalChannelOpener,
  type TerminalStreamEvent,
  type TerminalStreamLease,
  type TerminalStreamsOptions,
} from "./terminal-streams.ts";

interface Observer {
  reference: TerminalReference;
  session: string;
  /** Identity of this observe stream as shown to other viewers (presence projection). */
  viewer: ControlHolder;
  visible: boolean;
  visibilityRevision: number;
  group: TerminalObservers;
  publish: (event: TerminalControlEvent) => void;
}

interface ControlLease {
  streamId: string;
  holder: ControlHolder;
  receipt: string;
  controller: AbortController;
  active?: TerminalStreamLease;
  suspended?: boolean;
}

interface TerminalObservers {
  key: string;
  target: TerminalTarget;
  generation: string;
  streams: Set<string>;
  lease?: ControlLease;
}

/** Location of a terminal within an environment (omits environmentId since each TerminalControl serves one environment). */
export interface TerminalTarget {
  coreId: string;
  address: string;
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

function targetKey({ coreId, address }: TerminalTarget) {
  return JSON.stringify([coreId, address]);
}

const COMPUTER: ControlHolder = { kind: "computer" };

/** Keep control records only for the most recent terminals (bounded); oldest-updated entries are evicted first. */
const MAX_CONTROL_RECORDS = 512;

/**
 * What empties the agent's own input before a Chat message is typed (decision 0119 §8): Claude Code and Codex delete a
 * line, or the line break before it, per Ctrl+U, and ignore it on an empty input. Claude Code puts a message stopped
 * before its answer back there, and text typed in the terminal view stays there; either would be sent with the message.
 * shortcut: a fixed count clears at most 32 lines; count the lines left behind if longer drafts turn up.
 */
const CLEAR_AGENT_INPUT: readonly string[] = Array.from({ length: 64 }, () => "ctrl+u");

/** Maps Quick reply input to core named keys or pasted text (core key names match the allowlist). */
export function coreInputOf(input: QuickReplyInput): { keys: string[] } | { text: string } {
  return input.kind === "key" ? { keys: [input.key] } : { text: input.text };
}

export class TerminalControl {
  readonly #observers = new Map<string, Observer>();
  readonly #terminals = new Map<string, TerminalObservers>();
  /** Party holding control without an observe stream: a device that took control via Quick reply. Cleared when someone takes control via an observe stream. */
  readonly #replied = new Map<string, ControlHolder>();
  /** Most recent takeover or input via Sigo per terminal: who, when, and what Quick reply sent. */
  readonly #records = new Map<string, InboxHandler>();

  private readonly coreSessions: CoreSessions;
  private readonly environmentId: string;
  private readonly options: TerminalControlOptions;
  /** Single underlying core stream per terminal shared by observers and leases (ADR-0049 decision 8). */
  readonly #streams: TerminalStreams;

  constructor(
    coreSessions: CoreSessions,
    environmentId: string,
    options: TerminalControlOptions = {},
  ) {
    this.coreSessions = coreSessions;
    this.environmentId = environmentId;
    this.options = options;
    this.#streams = new TerminalStreams(
      options.channels ?? coreChannelOpener(coreSessions, environmentId),
      options.streams,
    );
  }

  /**
   * Screen output of a terminal for one observer (mount): the snapshot (with `history` lines) followed by every byte of
   * PTY output, read from the terminal's single core stream. Throws `TerminalUnavailable` / `TerminalStreamLost`.
   */
  observe(
    reference: TerminalReference,
    signal: AbortSignal,
    onRoute?: (route: CoreObservationRoute) => void,
    options?: { history?: number; initialGrid?: TerminalGrid },
  ): AsyncGenerator<TerminalStreamEvent> {
    if (reference.environmentId !== this.environmentId) {
      // oxlint-disable-next-line require-yield -- another environment's terminal is never attached here
      return (async function* () {
        throw new TerminalUnavailable();
      })();
    }
    return this.#streams.observe(reference, signal, onRoute, options);
  }

  /** Underlying core `terminal.attach` channels open for this terminal (1 in steady state; diagnostics and tests). */
  coreChannels(reference: TerminalTarget): number {
    return this.#streams.channelCount({ environmentId: this.environmentId, ...reference });
  }

  /**
   * Opens an observe stream. `viewer` is its identity in other viewers' presence projections; multiple streams from the same access session count once
   * and do not appear in the session's own presence projection.
   */
  watch(
    reference: TerminalReference,
    session: string,
    publish: Observer["publish"],
    viewer: ControlHolder = COMPUTER,
    visible = true,
  ): () => void {
    const key = targetKey(reference);
    const group = this.#terminals.get(key) ?? {
      key,
      target: { coreId: reference.coreId, address: reference.address },
      generation: randomUUID(),
      streams: new Set<string>(),
    };
    const streamId = randomUUID();
    this.#terminals.set(key, group);
    this.#observers.set(streamId, {
      reference,
      session,
      viewer,
      group,
      publish,
      visible,
      visibilityRevision: 0,
    });
    group.streams.add(streamId);
    // New stream receives current state; existing streams see this party added to presence (generation unchanged so in-progress takeovers are unaffected).
    this.#publish(group);
    if (visible) this.options.onObserve?.(group.target, viewer);
    return () => {
      if (!this.#observers.delete(streamId)) return;
      group.streams.delete(streamId);
      const lease = group.lease;
      if (lease?.streamId === streamId) this.#release(group, lease);
      else this.#publish(group);
      if (!group.streams.size) this.#terminals.delete(key);
    };
  }

  /**
   * Whether any device currently has an open observe stream on this terminal (mobile closes observe streams when backgrounded).
   * Streams from the Local owner (desktop window, local browser) are excluded: push notifications depend only on devices, while local presence relies on desktop away state.
   */
  isObservedByDevice(target: TerminalTarget): boolean {
    const group = this.#terminals.get(targetKey(target));
    if (!group) return false;
    for (const streamId of group.streams) {
      const observer = this.#observers.get(streamId);
      if (observer?.visible && observer.viewer.kind === "device") return true;
    }
    return false;
  }

  setVisibility(
    session: string,
    streamId: string,
    revision: number,
    visible: boolean,
  ): TerminalControlEvent | undefined {
    const observer = this.#observers.get(streamId);
    if (!observer || observer.session !== session) return undefined;
    const { group } = observer;
    if (revision <= observer.visibilityRevision) return this.#event(group, streamId);
    observer.visibilityRevision = revision;
    if (observer.visible === visible) return this.#event(group, streamId);
    observer.visible = visible;
    const lease = group.lease;
    if (!visible && lease?.streamId === streamId) {
      if (lease.active) {
        // Keep the active core connection to preserve PTY dimensions; immediately invalidate stale input receipts on hidden panes.
        lease.suspended = true;
        group.generation = randomUUID();
        this.#publish(group);
      } else this.#release(group, lease);
    } else this.#publish(group);
    if (visible) this.options.onObserve?.(group.target, observer.viewer);
    return this.#event(group, streamId);
  }

  /** `holder` is the taking party's identity shown to other viewers. Taking control also reclaims any Quick reply hold. */
  async take(
    session: string,
    reference: ControlVersion,
    grid: TerminalGrid,
    holder: ControlHolder,
    expected?: CoreObservationRoute,
  ): Promise<ControlReceipt | "conflict" | "unavailable"> {
    const observer = this.#authorizedObserver(session, reference);
    // Do not preempt an in-flight takeover; an in-flight presize (suspended) yields to a takeover that gained attention.
    const pending = observer?.group.lease;
    if (!observer || (pending && !pending.active && !pending.suspended)) return "conflict";
    const { group } = observer;
    const previous = group.lease;
    if (
      !expected &&
      previous?.suspended &&
      previous.streamId === reference.streamId &&
      previous.active
    ) {
      if (!previous.active.send({ kind: "resize", ...grid })) {
        this.#release(group, previous);
        return "unavailable";
      }
      previous.suspended = false;
      previous.receipt = randomUUID();
      group.generation = randomUUID();
      this.#replied.delete(group.key);
      this.#record(group.key, { holder, at: Date.now(), input: null });
      this.#publish(group);
      return { generation: group.generation, receipt: previous.receipt };
    }
    const lease: ControlLease = {
      streamId: reference.streamId,
      holder,
      receipt: randomUUID(),
      controller: new AbortController(),
    };
    // Advance generation before crossing the async boundary to open the active stream; old streams can no longer write from this point.
    group.generation = randomUUID();
    group.lease = lease;
    this.#publish(group);

    try {
      const { signal } = lease.controller;
      const active = await this.#streams.acquire(observer.reference, grid, signal, expected);
      if (group.lease !== lease) return "conflict";
      lease.active = active;
      // Reclaim the Quick reply hold only after takeover succeeds: if takeover fails, it stays intact.
      this.#replied.delete(group.key);
      void active.closed.then(() => this.#release(group, lease));
      this.#record(group.key, { holder, at: Date.now(), input: null });
      this.#publish(group);
      return { generation: group.generation, receipt: lease.receipt };
    } catch (error) {
      if (group.lease !== lease) return "conflict";
      this.#release(group, lease);
      if (!isTerminalUnavailable(error)) throw error;
      return "unavailable";
    } finally {
      // Detach the previous holder's active viewer only once ours is attached (SIGO-355): core sizes the PTY to the last active
      // viewer and falls back to 200x120 with none, so detaching first makes the program redraw at that size in between.
      previous?.controller.abort();
    }
  }

  /**
   * Presize (SIGO-299, ADR-0016 2026-12-03 revision): background panes do not have attention, but once window geometry settles,
   * always-on local core terminals resize their PTY to this device's pane dimensions so programs redraw in the background (matching herdr-app's `fit_hidden_tabs`).
   * The lease starts suspended: it accepts no input and control remains unclaimed; opening and taking control at the same size adopts it.
   * Never preempts another stream's lease (held or suspended), a Quick reply hold, or a terminal another stream shows (SIGO-364); returns conflict instead.
   */
  async presize(
    session: string,
    reference: ControlVersion,
    grid: TerminalGrid,
    holder: ControlHolder,
  ): Promise<ControlReceipt | "conflict" | "unavailable"> {
    const observer = this.#observers.get(reference.streamId);
    if (
      !observer ||
      observer.visible ||
      observer.session !== session ||
      observer.group.generation !== reference.generation
    )
      return "conflict";
    const { group } = observer;
    if (this.#replied.has(group.key)) return "conflict";
    const previous = group.lease;
    if (previous) {
      // Own suspended lease: apply resize; do not touch another party's lease (held or suspended).
      if (previous.streamId !== reference.streamId || !previous.active || !previous.suspended)
        return "conflict";
      if (previous.active.send({ kind: "resize", ...grid }))
        return { generation: group.generation, receipt: previous.receipt };
      this.#release(group, previous);
      return "unavailable";
    }
    if (this.#shownElsewhere(group, reference.streamId)) return "conflict";
    const projected = this.coreSessions.projection?.findCandidate(
      observer.reference.coreId,
      observer.reference.address,
    );
    if (projected?.state === "finished") return "unavailable";
    const lease: ControlLease = {
      streamId: reference.streamId,
      holder,
      receipt: randomUUID(),
      controller: new AbortController(),
      suspended: true,
    };
    // Suspended leases do not change control state (no one can send input), generation stays unchanged, and viewers are not notified.
    group.lease = lease;
    try {
      const { signal } = lease.controller;
      const active = await this.#streams.acquire(observer.reference, grid, signal);
      if (group.lease !== lease) return "conflict";
      lease.active = active;
      void active.closed.then(() => this.#release(group, lease));
      return { generation: group.generation, receipt: lease.receipt };
    } catch (error) {
      if (group.lease !== lease) return "conflict";
      this.#release(group, lease);
      if (!isTerminalUnavailable(error)) throw error;
      return "unavailable";
    }
  }

  /**
   * Another stream shows this terminal right now (SIGO-364): a viewer that has not taken control still reads the PTY at its current size,
   * so a hidden pane elsewhere must not presize it under them. Only gaining attention (take) may change the size of a terminal someone is watching.
   */
  #shownElsewhere(group: TerminalObservers, streamId: string): boolean {
    for (const other of group.streams) {
      if (other !== streamId && this.#observers.get(other)?.visible) return true;
    }
    return false;
  }

  /** Resize the PTY with this receipt (data-channel resize record). */
  resize(
    session: string,
    reference: ControlVersion & ControlReceipt,
    grid: TerminalGrid,
  ): "accepted" | "conflict" | "unavailable" | "unknown" {
    return this.#send(session, reference, { kind: "resize", ...grid });
  }

  /**
   * Lease held by this client and suspended when the tab moved to the background (ADR-0016 revision): accepts no input,
   * while the PTY keeps resizing to this client's pane dimensions so switching back needs no resize.
   * Returns conflict if another party took control and replaced the lease.
   */
  resizeSuspended(
    session: string,
    reference: { streamId: string; receipt: string },
    grid: TerminalGrid,
  ): "accepted" | "conflict" {
    const observer = this.#observers.get(reference.streamId);
    const lease = observer?.group.lease;
    if (
      !observer ||
      observer.session !== session ||
      !lease?.active ||
      !lease.suspended ||
      lease.streamId !== reference.streamId ||
      lease.receipt !== reference.receipt
    )
      return "conflict";
    return lease.active.send({ kind: "resize", ...grid }) ? "accepted" : "conflict";
  }

  /** Write raw input bytes with this receipt (data-channel input records bypass base64, ADR-0028). */
  input(
    session: string,
    reference: ControlVersion & ControlReceipt,
    data: Uint8Array,
    onWritten?: (at: number) => void,
  ): "accepted" | "conflict" | "unavailable" | "unknown" {
    return this.#send(session, reference, { kind: "data", data, ...(onWritten && { onWritten }) });
  }

  /**
   * Write the local VT's answer to a program query (SIGO-353, kitty graphics) with this receipt: same lease rules as input, sent to core as
   * automatic input and not recorded as a human takeover or reply. Observers and suspended leases get `conflict`, so they never answer.
   */
  answer(
    session: string,
    reference: ControlVersion & ControlReceipt,
    data: Uint8Array,
  ): "accepted" | "conflict" | "unavailable" | "unknown" {
    return this.#send(session, reference, { kind: "automatic", data });
  }

  /**
   * Report this stream's cell size in device pixels to core (FACTS, SIGO-353) on the active stream its lease opened, suspended or not:
   * core answers pixel-size queries from the active viewer's facts. Returns conflict when this stream holds no lease with this receipt.
   */
  facts(
    session: string,
    reference: { streamId: string; receipt: string },
    cell: { width: number; height: number },
  ): "accepted" | "conflict" | "unavailable" {
    const observer = this.#observers.get(reference.streamId);
    const lease = observer?.group.lease;
    if (
      !observer ||
      observer.session !== session ||
      !lease?.active ||
      lease.streamId !== reference.streamId ||
      lease.receipt !== reference.receipt
    )
      return "conflict";
    try {
      return lease.active.send({ kind: "facts", cell: [cell.width, cell.height] })
        ? "accepted"
        : "unavailable";
    } catch {
      return "unavailable";
    }
  }

  #send(
    session: string,
    reference: ControlVersion & ControlReceipt,
    command: Parameters<TerminalStreamLease["send"]>[0],
  ): "accepted" | "conflict" | "unavailable" | "unknown" {
    const held = this.#heldLease(session, reference);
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
      this.#record(group.key, { holder: lease.holder, at: Date.now(), input: null });
    return "accepted";
  }

  /** Whether this stream currently holds input control with this receipt (not suspended): checked when receiving image chunks on the data channel, writes no bytes. */
  holds(session: string, reference: ControlVersion & ControlReceipt): boolean {
    return this.#heldLease(session, reference) !== undefined;
  }

  /** Returns the terminal group and lease when this stream holds active (non-suspended) input control with this receipt. */
  #heldLease(session: string, reference: ControlVersion & ControlReceipt) {
    const group = this.#authorizedObserver(session, reference)?.group;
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

  /**
   * Quick reply: takes control as `holder` and sends input directly to core (without creating a viewer or resizing the PTY).
   * Once input is delivered, any control held through this instance is released and all viewers see `holder` in control until someone takes control again;
   * if delivery fails, the current holder is unchanged. Caller must verify the request is still current first.
   */
  async reply(
    reference: TerminalReference,
    holder: ControlHolder,
    input: QuickReplyInput,
    signal: AbortSignal,
  ): Promise<"sent" | "unavailable" | "unknown"> {
    const key = targetKey(reference);
    const previous = this.#records.get(key);
    // Credit the reply before sending: the agent can leave blocked before the write resolves, and a stale check
    // landing in between must already name this holder. An unknown outcome may have been delivered, so it keeps the credit.
    this.#record(key, { holder, at: Date.now(), input });
    try {
      const core = await findLiveTerminal(this.coreSessions, this.environmentId, reference, signal);
      await core.input(reference.address, coreInputOf(input), signal);
    } catch (error) {
      if (isWriteOutcomeUnknown(error)) return "unknown";
      if (previous) this.#record(key, previous);
      else this.#records.delete(key);
      if (!isTerminalUnavailable(error)) throw error;
      return "unavailable";
    }
    this.#replied.set(key, holder);
    const group = this.#terminals.get(key);
    if (group?.lease) this.#release(group, group.lease);
    else if (group) {
      group.generation = randomUUID();
      this.#publish(group);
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
      await core.input(reference.address, { keys: CLEAR_AGENT_INPUT }, signal);
      await core.input(reference.address, { text, unlessBlocked: true }, signal);
    } catch (error) {
      if (isWriteOutcomeUnknown(error)) return "unknown";
      if (error instanceof CoreRpcError && error.kind === "blocked") return "blocked";
      if (!isTerminalUnavailable(error)) throw error;
      return "unavailable";
    }
    this.#credit(reference, holder);
    return "sent";
  }

  /** Input from Chat reached the terminal: `holder` handled it and, with no lease held, now owns input. */
  #credit(reference: TerminalReference, holder: ControlHolder) {
    const key = targetKey(reference);
    this.#record(key, { holder, at: Date.now(), input: null });
    const group = this.#terminals.get(key);
    if (!group?.lease) {
      this.#replied.set(key, holder);
      if (group) {
        group.generation = randomUUID();
        this.#publish(group);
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
      ({ outcome } = await core.interrupt(reference.address, signal));
    } catch (error) {
      if (isWriteOutcomeUnknown(error)) return "unknown";
      if (!isTerminalUnavailable(error)) throw error;
      return "unavailable";
    }
    this.#credit(reference, holder);
    return outcome === "stopped" ? "stopped" : "not_stopped";
  }

  /** Party that handled the request via Sigo after it entered blocked (`since`); earlier records belong to prior requests and do not count. */
  handlerSince(target: TerminalTarget, since: number): InboxHandler | null {
    const record = this.#records.get(targetKey(target));
    return record && record.at >= since ? record : null;
  }

  /** Retain takeover records only for live terminals: records are deleted once terminals finish. */
  retainRecords(live: Iterable<TerminalTarget>): void {
    const keep = new Set([...live].map(targetKey));
    for (const key of this.#records.keys()) if (!keep.has(key)) this.#records.delete(key);
  }

  #authorizedObserver(session: string, version: ControlVersion) {
    const observer = this.#observers.get(version.streamId);
    if (
      observer?.visible &&
      observer.session === session &&
      observer.group.generation === version.generation
    )
      return observer;
    return undefined;
  }

  #release(group: TerminalObservers, lease: ControlLease) {
    if (group.lease !== lease) return;
    delete group.lease;
    group.generation = randomUUID();
    lease.controller.abort();
    this.#publish(group);
  }

  #publish(group: TerminalObservers) {
    for (const streamId of group.streams)
      this.#observers.get(streamId)?.publish(this.#event(group, streamId));
  }

  /** All parties observing this terminal, one entry per access session (in order of opening). */
  #localViewers(group: TerminalObservers, except?: string): Map<string, ControlHolder> {
    const viewers = new Map<string, ControlHolder>();
    for (const streamId of group.streams) {
      const observer = this.#observers.get(streamId);
      if (observer?.visible && observer.session !== except && !viewers.has(observer.session))
        viewers.set(observer.session, observer.viewer);
    }
    return viewers;
  }

  #event(group: TerminalObservers, streamId: string): TerminalControlEvent {
    const presence = this.#presence(group, streamId);
    return presence.length
      ? { ...this.#control(group, streamId), viewers: presence }
      : this.#control(group, streamId);
  }

  /** Other parties currently observing this terminal besides the stream receiving this event (one entry per access session). */
  #presence(group: TerminalObservers, streamId: string): ControlHolder[] {
    const session = this.#observers.get(streamId)?.session;
    return [...this.#localViewers(group, session).values()].slice(0, MAX_VIEWERS);
  }

  #control(group: TerminalObservers, streamId: string): TerminalControlEvent {
    const lease = group.lease;
    const observer = this.#observers.get(streamId);
    const visibilityRevision = observer?.visibilityRevision;
    const version = {
      kind: "control",
      streamId,
      generation: group.generation,
      ...(visibilityRevision && { visibilityRevision }),
    } as const;
    if (lease?.active && !lease.suspended)
      return lease.streamId === streamId
        ? { ...version, owner: "self" }
        : { ...version, owner: "other", holder: lease.holder };
    const replied = this.#replied.get(group.key);
    if (replied) return { ...version, owner: "other", holder: replied };
    return { ...version, owner: "none" };
  }

  #record(key: string, record: InboxHandler) {
    this.#records.delete(key);
    this.#records.set(key, record);
    if (this.#records.size > MAX_CONTROL_RECORDS) {
      const oldest = this.#records.keys().next();
      if (!oldest.done) this.#records.delete(oldest.value);
    }
  }
}

/** Terminal or its core is currently unavailable (missing, finished, unreachable, protocol error, timeout); all other errors are bugs and rethrown. */
function isTerminalUnavailable(error: unknown): boolean {
  return error instanceof TerminalUnavailable || isCoreFailure(error);
}
