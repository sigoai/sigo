import { randomUUID } from "node:crypto";

import { type CoreObservationRoute, type CoreSessions } from "@sigo/environment/server";

import {
  type ControlHolder,
  type ControlReceipt,
  type ControlVersion,
  type InboxHandler,
  type QuickReplySend,
  type TerminalControlEvent,
  type TerminalGrid,
  type TerminalReference,
} from "../contract.ts";
import { TerminalUnavailable } from "../infrastructure/core-directory.ts";
import {
  controlEvent,
  publish as publishGroup,
  recordHandler,
  release as releaseLease,
} from "./terminal-control-presence.ts";
import {
  COMPUTER,
  isTerminalUnavailable,
  targetKey,
  type ControlLease,
  type Observer,
  type TerminalControlOptions,
  type TerminalObservers,
  type TerminalTarget,
} from "./terminal-control-types.ts";
import { TerminalInputController } from "./terminal-input.ts";
import { coreChannelOpener, TerminalStreams } from "./terminal-streams.ts";
import type { TerminalStreamEvent } from "./terminal-streams.ts";

export * from "./terminal-control-types.ts";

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
  readonly #input: TerminalInputController;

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
    this.#input = new TerminalInputController({
      coreSessions,
      environmentId,
      records: this.#records,
      replied: this.#replied,
      terminals: this.#terminals,
      observers: this.#observers,
      publish: (group) => publishGroup(group, this.#observers, this.#replied),
      release: (group, lease) => releaseLease(group, lease, this.#observers, this.#replied),
    });
  }

  /** Quick reply: takes control as `holder` and sends input directly to core (without creating a viewer or resizing the PTY). */
  reply(
    reference: TerminalReference,
    holder: ControlHolder,
    input: QuickReplySend,
    signal: AbortSignal,
  ): Promise<"sent" | "unavailable" | "unknown"> {
    return this.#input.reply(reference, holder, input, signal);
  }

  /** A message from the Chat composer: the agent's input emptied, then pasted plus Enter; never resizes the PTY. */
  send(
    reference: TerminalReference,
    holder: ControlHolder,
    text: string,
    signal: AbortSignal,
  ): Promise<"sent" | "blocked" | "unavailable" | "unknown"> {
    return this.#input.send(reference, holder, text, signal);
  }

  /** An answer from the request card to a question the agent did not stop for (decision 0131); see `TerminalInputController`. */
  answerQuestion(
    reference: TerminalReference,
    holder: ControlHolder,
    keys: readonly string[],
    since: number,
    open: () => Promise<boolean>,
    signal: AbortSignal,
  ): Promise<"sent" | "stale" | "unavailable" | "unknown"> {
    return this.#input.answerQuestion(reference, holder, keys, since, open, signal);
  }

  /** Stop from the Chat composer: core presses the program's own stop key and reports the outcome. */
  interrupt(
    reference: TerminalReference,
    holder: ControlHolder,
    signal: AbortSignal,
  ): Promise<"stopped" | "not_stopped" | "unavailable" | "unknown"> {
    return this.#input.interrupt(reference, holder, signal);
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
      target: { coreId: reference.coreId, terminalId: reference.terminalId },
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
    publishGroup(group, this.#observers, this.#replied);
    if (visible) this.options.onObserve?.(group.target, viewer);
    return () => {
      if (!this.#observers.delete(streamId)) return;
      group.streams.delete(streamId);
      const lease = group.lease;
      if (lease?.streamId === streamId) releaseLease(group, lease, this.#observers, this.#replied);
      else publishGroup(group, this.#observers, this.#replied);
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
    if (revision <= observer.visibilityRevision)
      return controlEvent(group, streamId, this.#observers, this.#replied);
    observer.visibilityRevision = revision;
    if (observer.visible === visible)
      return controlEvent(group, streamId, this.#observers, this.#replied);
    observer.visible = visible;
    const lease = group.lease;
    if (!visible && lease?.streamId === streamId) {
      if (lease.active) {
        // Keep the active core connection to preserve PTY dimensions; immediately invalidate stale input receipts on hidden panes.
        lease.suspended = true;
        group.generation = randomUUID();
        publishGroup(group, this.#observers, this.#replied);
      } else releaseLease(group, lease, this.#observers, this.#replied);
    } else publishGroup(group, this.#observers, this.#replied);
    if (visible) this.options.onObserve?.(group.target, observer.viewer);
    return controlEvent(group, streamId, this.#observers, this.#replied);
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
        releaseLease(group, previous, this.#observers, this.#replied);
        return "unavailable";
      }
      previous.suspended = false;
      previous.receipt = randomUUID();
      group.generation = randomUUID();
      this.#replied.delete(group.key);
      recordHandler(this.#records, group.key, { holder, at: Date.now(), input: null });
      publishGroup(group, this.#observers, this.#replied);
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
    publishGroup(group, this.#observers, this.#replied);

    try {
      const { signal } = lease.controller;
      const active = await this.#streams.acquire(observer.reference, grid, signal, expected);
      if (group.lease !== lease) return "conflict";
      lease.active = active;
      // Reclaim the Quick reply hold only after takeover succeeds: if takeover fails, it stays intact.
      this.#replied.delete(group.key);
      void active.closed.then(() => releaseLease(group, lease, this.#observers, this.#replied));
      recordHandler(this.#records, group.key, { holder, at: Date.now(), input: null });
      publishGroup(group, this.#observers, this.#replied);
      return { generation: group.generation, receipt: lease.receipt };
    } catch (error) {
      if (group.lease !== lease) return "conflict";
      releaseLease(group, lease, this.#observers, this.#replied);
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
      releaseLease(group, previous, this.#observers, this.#replied);
      return "unavailable";
    }
    if (this.#shownElsewhere(group, reference.streamId)) return "conflict";
    const projected = this.coreSessions.projection?.findCandidate(
      observer.reference.coreId,
      observer.reference.terminalId,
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
      void active.closed.then(() => releaseLease(group, lease, this.#observers, this.#replied));
      return { generation: group.generation, receipt: lease.receipt };
    } catch (error) {
      if (group.lease !== lease) return "conflict";
      releaseLease(group, lease, this.#observers, this.#replied);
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
    return this.#input.write(session, reference, { kind: "resize", ...grid });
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
    return this.#input.write(session, reference, {
      kind: "data",
      data,
      ...(onWritten && { onWritten }),
    });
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
    return this.#input.write(session, reference, { kind: "automatic", data });
  }

  /**
   * Report this stream's display to core (FACTS, SIGO-353) on the active stream its lease opened, suspended or not: cell size in device
   * pixels and default colors as `#rrggbb`, each optional (core keeps omitted fields). Core answers pixel-size and color queries from the
   * active viewer's facts. Returns conflict when this stream holds no lease with this receipt.
   */
  facts(
    session: string,
    reference: { streamId: string; receipt: string },
    {
      cell,
      ...colors
    }: { cell?: { width: number; height: number }; fg?: string; bg?: string; cursor?: string },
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
      const display = { ...(cell && { cell: [cell.width, cell.height] as const }), ...colors };
      return lease.active.send({ kind: "facts", display }) ? "accepted" : "unavailable";
    } catch {
      return "unavailable";
    }
  }

  /** Whether this stream currently holds input control with this receipt (not suspended). */
  holds(session: string, reference: ControlVersion & ControlReceipt): boolean {
    return this.#input.holds(session, reference);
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
}
