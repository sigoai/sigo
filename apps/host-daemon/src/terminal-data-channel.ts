import { DeviceTrustRevoked } from "@sigo/access/server";
import type { CoreObservationRoute } from "@sigo/environment/server";
import {
  decodeTerminalRecords,
  encodeTerminalRecord,
  MAX_TERMINAL_OUTPUT_CHUNK_BYTES,
  MAX_TERMINAL_RECORD_BYTES,
  TERMINAL_HISTORY_LINES,
  TERMINAL_RECORDS_VERSION,
  TerminalRecordError,
  type ChannelEndReason,
  type ControlRecord,
  type DownstreamRecord,
  type InputRejection,
  type TakeResult,
  type TerminalControlEvent,
  type TerminalReference,
  type UnmountReason,
  type UpstreamRecord,
} from "@sigo/terminals/contract";
import { TerminalUnavailable, type TerminalControl } from "@sigo/terminals/server";

import {
  AccessUnavailable,
  SecureChannelInterrupted,
  type MaybeAsync,
} from "./access-authority.ts";
import { MountImages, openImageLanding, type OpenImageLanding } from "./terminal-data-images.ts";
import { OutputBudget } from "./terminal-output-budget.ts";
import { TerminalOutputScheduler } from "./terminal-output-scheduler.ts";
import { TerminalReplay } from "./terminal-replay.ts";
import type { WorkbenchAccess } from "./workbench.ts";

// Terminal data channel (SIGO-284, ADR-0028): one channel carries multiple terminals, forwarding raw bytes
// from core directly in binary records without JSON or base64. This layer is transport-agnostic: the local
// listener uses WebSocket (`terminal-records-socket.ts`), and MessagePort or Relay forwarding can reuse the same `open`.
//
// Authorization reuses Access: `authorize` checks the session before opening (Trusted devices also need an
// `observe`-purpose proof-of-possession); once open, `access.watch` receives revocation, session expiry, and
// core switches, ending the entire channel immediately with an end reason. Clients declare terminals via
// `mount` records; takeover and input are arbitrated by `TerminalControl`, with takeover epochs assigned
// monotonically per mount here and reconciled by the client via `takeId`.

/** Max simultaneous mounts on one channel (all mounted locally, ADR-0028). Overflow mounts receive `unmounted limit`. */
const MAX_MOUNTS = 512;
/** Pause terminal output forwarding above this pending-byte threshold until transport drains. */
const HIGH_WATER_BYTES = 1024 * 1024;
/** High-water mark for competing unfocused bulk streams: cap in-channel backlog to one 64 KiB chunk to avoid blocking focused echo (SIGO-323). */
const BULK_HIGH_WATER_BYTES = 64 * 1024;
/** Above this pending-byte limit (control records are not backpressured and may still accumulate), end with `backlog` so the client reconnects and remounts. */
const MAX_BACKLOG_BYTES = 16 * 1024 * 1024;

/** Remote peer of the channel: implemented by the transport layer. */
export interface RecordTransport {
  /** Send encoded record bytes and return current pending writable bytes. */
  send(bytes: Uint8Array, background?: boolean): number;
  /** Resolves when pending bytes drain (or connection closes). */
  drained(): Promise<void>;
  /** Close the connection (after `end` record has been sent); called once. */
  close(reason: ChannelEndReason): void;
}

export interface TerminalDataChannelOptions {
  terminalControl: TerminalControl;
  /** Host daemon is stopping: channels ending now report `shutdown` instead of core change. */
  shuttingDown?: () => boolean;
  /** Landing handler for image paste (defaults to herdr-core file RPC; tests provide a stub). */
  openImageLanding?: OpenImageLanding;
}

/** Opened channel: transport passes incoming messages to `receive` and calls `close` on peer disconnect. */
export interface OpenChannel {
  receive(bytes: Uint8Array): void;
  close(): void;
}

/** Upstream record targeting a specific mount (channel-level `budget` bypasses per-mount queues). */
type MountRecord = Exclude<UpstreamRecord, { kind: "budget" }>;

export type ChannelRefusal = "session_required" | "invalid_request" | "invalid_proof";

interface Lease {
  generation: string;
  receipt: string;
  epoch: number;
}

interface Mount {
  id: number;
  reference: TerminalReference;
  controller: AbortController;
  visible: boolean;
  /** Omit history on initial screen (mount record bit 1). */
  screenOnly: boolean;
  visibilityRevision: number;
  /** Stream identity and current generation assigned by TerminalControl (available after the first control event). */
  streamId?: string;
  generation?: string;
  epoch: number;
  last?: ControlRecord;
  lease?: Lease;
  /** Core instance currently being observed (image landing checks this stays the same instance). */
  route?: CoreObservationRoute;
  /** Cell size in device pixels last declared by the client (revision 2 `cell`); reported to core whenever this mount holds a lease (SIGO-353). */
  cell?: { width: number; height: number };
  images?: MountImages;
  replay?: ReturnType<TerminalReplay["open"]>;
  /** Resolves once the control projection is ready (first control event) or the mount ends; early takes wait for it (review B8). */
  watching: Promise<void>;
  settleWatching: () => void;
}

export class TerminalDataChannels {
  readonly #options: TerminalDataChannelOptions;
  readonly #channels = new Set<DataChannel>();
  readonly #replay = new TerminalReplay();

  constructor(options: TerminalDataChannelOptions) {
    this.#options = options;
  }

  /** Number of currently open channels. */
  get size(): number {
    return this.#channels.size;
  }

  /** Pre-open authorization: session valid; Trusted devices also require an `observe`-purpose proof-of-possession (Local owner needs no proof). */
  authorize(access: WorkbenchAccess, proof: unknown): MaybeAsync<ChannelRefusal | undefined> {
    if (!access.active()) return "session_required";
    return access.authorize("observe", proof);
  }

  /** Open a channel (caller has already called `authorize`): sends `hello` first, then mounts, takes, and writes input per received records. */
  open(access: WorkbenchAccess, transport: RecordTransport): OpenChannel {
    const channel = new DataChannel(this.#options, this.#replay, access, transport, () =>
      this.#channels.delete(channel),
    );
    this.#channels.add(channel);
    channel.start();
    return channel;
  }

  /** End all channels (Host daemon stopping). */
  closeAll(reason: ChannelEndReason): void {
    // Each channel removes itself from the Set on end; deleting the current entry during Set iteration is safe.
    for (const channel of this.#channels) channel.end(reason);
    this.#replay.closeAll();
  }
}

class DataChannel implements OpenChannel {
  readonly #options: TerminalDataChannelOptions;
  readonly #access: WorkbenchAccess;
  readonly #replay: TerminalReplay;
  readonly #transport: RecordTransport;
  readonly #lifetime = new AbortController();
  readonly #mounts = new Map<number, Mount>();
  readonly #release: () => void;
  /**
   * Queued independently per mount (SIGO-298): take, input, and resize for the same terminal execute in
   * arrival order (subsequent input cannot overtake an in-flight take), while one terminal waiting on core
   * takeover (`openActive` takes hundreds of ms) does not block others.
   */
  readonly #queues = new Map<number, Promise<void>>();
  readonly #outputScheduler: TerminalOutputScheduler;
  #ended = false;
  #cleanup: (() => void) | undefined;
  /** Output rate limit declared by the client (computers behind Relay); unlimited when omitted. */
  #budget: OutputBudget | undefined;

  constructor(
    options: TerminalDataChannelOptions,
    replay: TerminalReplay,
    access: WorkbenchAccess,
    transport: RecordTransport,
    release: () => void,
  ) {
    this.#options = options;
    this.#access = access;
    this.#replay = replay;
    this.#transport = transport;
    this.#release = release;
    this.#outputScheduler = new TerminalOutputScheduler({
      send: (bytes, background) => this.#sendRaw(bytes, background),
      drained: () => this.#transport.drained(),
      highWaterBytes: HIGH_WATER_BYTES,
      bulkHighWaterBytes: BULK_HIGH_WATER_BYTES,
    });
  }

  start() {
    this.#send({
      kind: "hello",
      version: TERMINAL_RECORDS_VERSION,
      maxRecordBytes: MAX_TERMINAL_RECORD_BYTES,
    });
    // Revocation, sign-out, session expiry, core switch, and Host daemon stop are pushed via `access.watch` to abort `lifetime` immediately (no polling).
    this.#cleanup = this.#access.watch(this.#lifetime);
    const lost = () => this.end(this.#lostReason());
    if (this.#lifetime.signal.aborted) lost();
    else this.#lifetime.signal.addEventListener("abort", lost, { once: true });
  }

  receive(bytes: Uint8Array) {
    if (this.#ended) return;
    let records: UpstreamRecord[];
    try {
      records = decodeTerminalRecords(bytes, "up");
    } catch (error) {
      if (error instanceof TerminalRecordError) return this.end("protocol_error");
      throw error;
    }
    for (const record of records)
      if (record.kind === "budget")
        this.#budget = record.bytesPerSecond ? new OutputBudget(record.bytesPerSecond) : undefined;
      else this.#enqueue(record);
  }

  /** Enqueue onto this mount's queue; remove the entry once the queue drains. */
  #enqueue(record: MountRecord) {
    const { mountId } = record;
    const tail = (this.#queues.get(mountId) ?? Promise.resolve()).then(() =>
      this.#ended ? undefined : this.#handle(record),
    );
    this.#queues.set(mountId, tail);
    const settle = () => {
      if (this.#queues.get(mountId) === tail) this.#queues.delete(mountId);
    };
    void tail.then(settle, settle);
  }

  /** Peer disconnected: tear down all mounts without sending further records. */
  close() {
    this.#finish(undefined);
  }

  end(reason: ChannelEndReason) {
    this.#finish(reason);
  }

  #finish(reason: ChannelEndReason | undefined) {
    if (this.#ended) return;
    this.#ended = true;
    this.#outputScheduler.dispose();
    this.#cleanup?.();
    const interruption = this.#lifetime.signal.reason;
    const retainReplay =
      reason === undefined ||
      reason === "backlog" ||
      (reason === "session_ended" &&
        this.#access.outputReplayScope !== undefined &&
        (interruption instanceof AccessUnavailable ||
          interruption instanceof SecureChannelInterrupted));
    for (const mount of this.#mounts.values()) {
      mount.images?.dispose();
      mount.replay?.release(retainReplay);
      mount.controller.abort();
    }
    this.#mounts.clear();
    this.#lifetime.abort();
    this.#release();
    if (reason) {
      this.#transport.send(encodeTerminalRecord({ kind: "end", reason }));
      this.#transport.close(reason);
    }
  }

  #lostReason(): ChannelEndReason {
    if (this.#options.shuttingDown?.()) return "shutdown";
    if (this.#lifetime.signal.reason instanceof DeviceTrustRevoked) return "access_revoked";
    if (!this.#access.active()) return "session_ended";
    return "core_changed";
  }

  /** Send encoded record bytes and return pending byte count; end channel if backlog exceeds limit. */
  #sendRaw(bytes: Uint8Array, background = false): number {
    if (this.#ended) return 0;
    const pending = this.#transport.send(bytes, background);
    if (pending > MAX_BACKLOG_BYTES) this.end("backlog");
    return pending;
  }

  /** Send a downstream control record (bypasses output micro-batching) and return pending byte count; end channel on excessive backlog. */
  #send(record: DownstreamRecord): number {
    const pending = this.#sendRaw(encodeTerminalRecord(record));
    this.#outputScheduler.notePending(pending);
    return pending;
  }

  async #handle(record: MountRecord): Promise<void> {
    if (record.kind === "mount") {
      if (this.#access.active()) this.#mount(record);
      return;
    }
    const mount = this.#mounts.get(record.mountId);
    if (!mount) {
      // A late cell size changes nothing and needs no answer.
      if (record.kind === "cell") return;
      // Late records on an unmounted or ended mount: tell the client it is gone without closing the channel; input, image chunks, and replies still receive receipts.
      if (record.kind === "input" || record.kind === "image" || record.kind === "reply")
        this.#rejectInput(record, "unmounted");
      this.#send({ kind: "unmounted", mountId: record.mountId, reason: "unmounted" });
      return;
    }
    switch (record.kind) {
      case "unmount":
        this.#mounts.delete(mount.id);
        this.#outputScheduler.dropMount(mount.id);
        mount.images?.dispose();
        mount.replay?.release(false);
        mount.controller.abort();
        this.#send({ kind: "unmounted", mountId: mount.id, reason: "unmounted" });
        return;
      case "visibility":
        this.#setVisible(mount, record.visible);
        return;
      case "take":
        return this.#take(
          mount,
          record.takeId,
          { cols: record.cols, rows: record.rows },
          record.resume,
        );
      case "input":
        this.#input(mount, record);
        return;
      case "resize": {
        if (!this.#access.mayControl()) return;
        const lease = mount.lease;
        const { streamId } = mount;
        const result =
          lease && streamId && lease.epoch === record.epoch
            ? this.#options.terminalControl.resize(
                this.#access.controlScopeId,
                { streamId, ...lease },
                { cols: record.cols, rows: record.rows },
              )
            : "conflict";
        // Terminal held by this client in a background Tab (lease suspended): resize still applies (ADR-0016 amendment).
        if (
          result !== "accepted" &&
          !mount.visible &&
          lease &&
          streamId &&
          this.#options.terminalControl.resizeSuspended(
            this.#access.controlScopeId,
            { streamId, receipt: lease.receipt },
            { cols: record.cols, rows: record.rows },
          ) === "accepted"
        )
          return;
        // Stale epoch or write rejected: do not apply resize; resend current control state so client can re-take.
        if (result !== "accepted" && mount.last) this.#send(mount.last);
        return;
      }
      case "file_upload":
        if (this.#holdRejection(mount, record.epoch)) {
          mount.images?.drop(record.pasteId);
          this.#send({
            kind: "file_uploaded",
            mountId: mount.id,
            pasteId: record.pasteId,
            result: "rejected",
          });
        } else this.#images(mount).receive(record);
        return;
      case "image":
        this.#image(mount, record);
        return;
      case "paste_cancel":
        mount.images?.cancel(record.pasteId);
        return;
      case "cell":
        mount.cell = { width: record.width, height: record.height };
        this.#facts(mount);
        return;
      case "reply":
        this.#reply(mount, record);
        return;
    }
  }

  /** Report the mount's cell pixels to core on its lease's active stream (SIGO-353); no lease or no cell yet means nothing to send. */
  #facts(mount: Mount) {
    const { lease, streamId, cell } = mount;
    if (!lease || !streamId || !cell || !this.#access.mayControl()) return;
    this.#options.terminalControl.facts(
      this.#access.controlScopeId,
      { streamId, receipt: lease.receipt },
      cell,
    );
  }

  /**
   * Program query answer from the client's local VT (SIGO-353): written to core as automatic input only while this mount holds input control at
   * the record's epoch, so observers, suspended background leases, and a previous holder after a handoff are all rejected. Exactly one receipt;
   * it neither marks the mount interactive nor supersedes image pastes, since no person typed it.
   */
  #reply(mount: Mount, record: Extract<UpstreamRecord, { kind: "reply" }>) {
    const rejection = this.#holdRejection(mount, record.epoch);
    if (rejection) return this.#rejectInput(record, rejection);
    const { lease, streamId } = mount;
    if (!lease || !streamId) return this.#rejectInput(record, "not_held");
    const result = this.#options.terminalControl.answer(
      this.#access.controlScopeId,
      { streamId, ...lease },
      record.data,
    );
    if (result === "accepted")
      this.#send({ kind: "input_receipt", mountId: mount.id, seq: record.seq, result: "accepted" });
    else
      this.#rejectInput(
        record,
        result === "conflict"
          ? "not_held"
          : result === "unknown"
            ? "outcome_unknown"
            : "unavailable",
      );
  }

  /**
   * Write an input record and send a receipt (SIGO-300): exactly one `input_receipt` per record. On rejection,
   * bytes are not written and a reason is included; on stale epoch or not held, the client re-takes and replays
   * in order, while other failures (write failure or mount gone) warn the user that input was not sent.
   */
  #input(mount: Mount, record: Extract<UpstreamRecord, { kind: "input" }>) {
    this.#outputScheduler.markInteractive(mount.id);
    // Newer user input takes precedence: cancel uncommitted image pastes (ADR-0027).
    mount.images?.supersede();
    const { lease, streamId } = mount;
    if (!lease || !streamId || !this.#access.mayControl())
      return this.#rejectInput(record, "not_held");
    if (lease.epoch !== record.epoch) return this.#rejectInput(record, "stale_epoch");
    let writtenAt: number | undefined;
    const result = this.#options.terminalControl.input(
      this.#access.controlScopeId,
      { streamId, ...lease },
      record.data,
      record.trace && !this.#access.relay
        ? (at) => {
            writtenAt = at;
          }
        : undefined,
    );
    if (result === "accepted")
      this.#send({
        kind: "input_receipt",
        mountId: mount.id,
        seq: record.seq,
        result: "accepted",
        ...(writtenAt !== undefined && { writtenAt }),
      });
    // conflict: lease is no longer held here or is suspended (moved to background, or another client took over before the epoch reached here).
    // unknown: bytes were handed to core, but the confirmation was lost (SIGO-260); client warns outcome unknown without replaying.
    else
      this.#rejectInput(
        record,
        result === "conflict"
          ? "not_held"
          : result === "unknown"
            ? "outcome_unknown"
            : "unavailable",
      );
  }

  /**
   * Image chunks share the input receipt path (review B6): verify epoch and control lease on arrival, replying
   * per chunk. A rejected paste is aborted immediately (no separate `paste` result), and the client re-takes
   * and resends from the start. Accepted chunks proceed asynchronously on the image serial chain without waiting for landing.
   */
  #image(mount: Mount, record: Extract<UpstreamRecord, { kind: "image" }>) {
    this.#outputScheduler.markInteractive(mount.id);
    const rejection = this.#holdRejection(mount, record.epoch);
    if (rejection) {
      mount.images?.drop(record.pasteId);
      return this.#rejectInput(record, rejection);
    }
    this.#images(mount).receive(record);
    this.#send({ kind: "input_receipt", mountId: mount.id, seq: record.seq, result: "accepted" });
  }

  /** Whether writing is allowed at this epoch: `not_held` if no lease or suspended, `stale_epoch` if epoch does not match current lease. */
  #holdRejection(mount: Mount, epoch: number): InputRejection | undefined {
    const { lease, streamId } = mount;
    if (!lease || !streamId || !this.#access.mayControl()) return "not_held";
    if (lease.epoch !== epoch) return "stale_epoch";
    return this.#options.terminalControl.holds(this.#access.controlScopeId, {
      streamId,
      ...lease,
    })
      ? undefined
      : "not_held";
  }

  #rejectInput(record: { mountId: number; seq: number }, reason: InputRejection) {
    this.#send({
      kind: "input_receipt",
      mountId: record.mountId,
      seq: record.seq,
      result: "rejected",
      reason,
    });
  }

  #images(mount: Mount): MountImages {
    mount.images ??= new MountImages({
      open: this.#options.openImageLanding ?? openImageLanding,
      route: () => mount.route,
      holds: (epoch) => this.#mounts.get(mount.id) === mount && !this.#holdRejection(mount, epoch),
      fileStatus: (pasteId, status) => {
        if (this.#mounts.get(mount.id) === mount)
          this.#send({ kind: "file_uploaded", mountId: mount.id, pasteId, ...status });
      },
      write: (epoch, bytes) => {
        const { lease, streamId } = mount;
        if (
          this.#ended ||
          this.#mounts.get(mount.id) !== mount ||
          !lease ||
          !streamId ||
          lease.epoch !== epoch ||
          !this.#access.mayControl()
        )
          return false;
        return (
          this.#options.terminalControl.input(
            this.#access.controlScopeId,
            { streamId, ...lease },
            bytes,
          ) === "accepted"
        );
      },
      reply: (pasteId, result) => {
        if (this.#mounts.get(mount.id) === mount)
          this.#send({ kind: "paste", mountId: mount.id, pasteId, result });
      },
    });
    return mount.images;
  }

  #mount({
    mountId: id,
    reference,
    visible,
    screenOnly = false,
    resume,
  }: Extract<UpstreamRecord, { kind: "mount" }>) {
    if (this.#mounts.has(id)) return this.end("protocol_error");
    if (this.#mounts.size >= MAX_MOUNTS) {
      this.#send({ kind: "unmounted", mountId: id, reason: "limit" });
      return;
    }
    const mount: Mount = {
      id,
      reference,
      controller: new AbortController(),
      visible,
      screenOnly,
      visibilityRevision: 0,
      epoch: 0,
      ...pendingWatch(),
    };
    if (resume)
      mount.replay = this.#replay.open(
        this.#options.terminalControl,
        reference,
        {
          output: this.#access.outputReplayScope ?? this.#access.controlScopeId,
          input: this.#access.controlScopeId,
        },
        historyFor(mount),
        resume.cursor,
      );
    this.#mounts.set(id, mount);
    this.#outputScheduler.registerMount(
      id,
      `${reference.environmentId}\0${reference.coreId}\0${reference.address}`,
    );
    if (!visible) {
      this.#outputScheduler.setHidden(id, true);
      this.#outputScheduler.settle(id);
    }
    void this.#run(mount);
  }

  async #run(mount: Mount) {
    const { terminalControl } = this.#options;
    const signal = AbortSignal.any([this.#lifetime.signal, mount.controller.signal]);
    // Local VT needs recent history from core before the first paint so scrollback and search show more than one screen (SIGO-287).
    // Replay depth follows the client engine tier: `recent` for visible mounts, `background` for background mounts (review B1);
    // herdr-core empirically retains ~2630 lines, so `recent` covers everything.
    // All mounts of a terminal (on any channel) share its single core stream (ADR-0049 decision 8).
    const history = historyFor(mount);
    const onRoute = (route: CoreObservationRoute) => {
      const previous = mount.route;
      mount.route = route;
      if (previous && (previous.pid !== route.pid || previous.createdMs !== route.createdMs))
        mount.images?.supersede();
    };
    const replay = mount.replay;
    const events =
      replay?.events ??
      terminalControl.observe(
        mount.reference,
        signal,
        onRoute,
        history === undefined ? {} : { history },
      );
    let reason: UnmountReason = "terminal_ended";
    let unwatch: (() => void) | undefined;
    try {
      let next = await events.next();
      if (replay) {
        const route = replay.route();
        if (route) onRoute(route);
      }
      if (!next.done && !signal.aborted) {
        this.#send({ kind: "mounted", mountId: mount.id });
        if (replay)
          this.#send({
            kind: "resume_started",
            mountId: mount.id,
            id: replay.id,
            offset: replay.offset,
            snapshot: replay.snapshot,
          });
        // Confirm mount succeeded on the first event before attaching the control projection: its snapshot immediately follows `mounted`.
        unwatch = terminalControl.watch(
          mount.reference,
          this.#access.controlScopeId,
          (event) => this.#control(mount, event),
          this.#access.holder(),
          mount.visible,
        );
      }
      let syncBurst = 0;
      while (!next.done && !signal.aborted) {
        const event = next.value;
        if (event.kind === "resize") {
          // Flush buffered output for this mount before size change so relative order between `size` and `output` is preserved.
          this.#outputScheduler.flushMount(mount.id);
          this.#outputScheduler.settle(mount.id);
          this.#send({ kind: "size", mountId: mount.id, cols: event.cols, rows: event.rows });
        } else {
          const wait = this.#output(mount.id, event.data, signal);
          if (wait) {
            syncBurst = 0;
            await wait;
          } else {
            syncBurst += 1;
            if (syncBurst >= 16) {
              syncBurst = 0;
              await new Promise<void>((resolve) => setImmediate(resolve));
            }
          }
        }
        next = await events.next();
      }
    } catch (error) {
      reason = error instanceof TerminalUnavailable ? "terminal_unavailable" : "core_unavailable";
    } finally {
      unwatch?.();
      mount.settleWatching();
      void events.return(undefined).catch(() => undefined);
    }
    if (signal.aborted || this.#mounts.get(mount.id) !== mount) return;
    replay?.release(false);
    this.#outputScheduler.flushMount(mount.id);
    this.#outputScheduler.dropMount(mount.id);
    this.#mounts.delete(mount.id);
    mount.images?.dispose();
    this.#send({ kind: "unmounted", mountId: mount.id, reason });
  }

  /** Terminal bytes go through the output scheduler for micro-batching and priority dequeuing; under a rate budget, deduct quota before direct send (throttles without dropping bytes). */
  #output(mountId: number, data: Uint8Array, signal: AbortSignal): Promise<void> | undefined {
    if (this.#budget) return this.#outputBudgeted(mountId, data, signal);
    return this.#outputScheduler.push(mountId, data, signal);
  }

  async #outputBudgeted(mountId: number, data: Uint8Array, signal: AbortSignal): Promise<void> {
    for (let offset = 0; offset < data.length; offset += MAX_TERMINAL_OUTPUT_CHUNK_BYTES) {
      const chunk = data.subarray(offset, offset + MAX_TERMINAL_OUTPUT_CHUNK_BYTES);
      await this.#budget?.take(chunk.length, signal);
      const wait = this.#outputScheduler.push(mountId, chunk, signal, { immediate: true });
      if (wait) await wait;
    }
  }

  /** Control event from TerminalControl -> control record; increments `epoch` on generation change (monotonically assigned by server). */
  #control(mount: Mount, event: TerminalControlEvent) {
    mount.streamId = event.streamId;
    const changed = event.generation !== mount.generation;
    if (changed) {
      mount.generation = event.generation;
      mount.epoch++;
    }
    mount.last = controlRecord(mount, event, 0, "none");
    this.#send(mount.last);
    if (changed) mount.images?.cancelFiles();
    mount.settleWatching();
  }

  #setVisible(mount: Mount, visible: boolean) {
    if (mount.visible === visible) return;
    mount.visible = visible;
    if (!visible) {
      mount.images?.cancelFiles();
      this.#outputScheduler.clearFocus(mount.id);
    }
    this.#outputScheduler.setHidden(mount.id, !visible);
    if (mount.streamId)
      this.#options.terminalControl.setVisibility(
        this.#access.controlScopeId,
        mount.streamId,
        ++mount.visibilityRevision,
        visible,
      );
  }

  /**
   * Take control plus RESIZE (ADR-0016 amendment): taking a visible mount acquires attention; taking a
   * background mount only presizes (SIGO-299). Replies with `takeId` and the new epoch on success, or with
   * the outcome and current state on conflict or core unavailability. Never retries automatically.
   */
  async #take(mount: Mount, takeId: number, grid: { cols: number; rows: number }, resume?: true) {
    // Immediate take right after mount (client presizes once layout is ready): wait for control projection so the
    // receipt is not dropped before `control` arrives. If the mount failed earlier, `unmounted` was already sent.
    if (!mount.last) {
      await mount.watching;
      if (this.#mounts.get(mount.id) !== mount || !mount.last) return;
    }
    const reply = (take: TakeResult) => {
      if (mount.last && this.#mounts.get(mount.id) === mount)
        this.#send({ ...mount.last, takeId, take });
    };
    const { streamId, generation } = mount;
    if (!streamId || !generation || !this.#access.mayControl()) return reply("unavailable");
    const expected = resume ? mount.replay?.route() : undefined;
    if (
      resume &&
      (!expected || !mount.visible || !mount.replay?.allowsInput() || mount.last.owner === "other")
    )
      return reply("conflict");
    // Take on a background mount is a presize (SIGO-299): updates PTY dimensions with a suspended lease without
    // acquiring attention; an attention-acquiring take reports visible first.
    if (!mount.visible) {
      const presized = await this.#options.terminalControl.presize(
        this.#access.controlScopeId,
        { streamId, generation },
        grid,
        this.#access.holder(),
      );
      if (typeof presized === "string") return reply(presized);
      if (presized.generation !== mount.generation) return reply("conflict");
      mount.lease = { ...presized, epoch: mount.epoch };
      this.#facts(mount);
      return reply("taken");
    }
    this.#outputScheduler.markInteractive(mount.id, false);
    const result = await this.#options.terminalControl.take(
      this.#access.controlScopeId,
      // Marking visible may advance generation; take using the current generation.
      { streamId, generation: mount.generation ?? generation },
      grid,
      this.#access.holder(),
      expected,
    );
    if (typeof result === "string") return reply(result);
    if (result.generation !== mount.generation) return reply("conflict");
    mount.lease = { ...result, epoch: mount.epoch };
    this.#facts(mount);
    reply("taken");
  }
}

function historyFor(mount: Mount) {
  return mount.screenOnly
    ? undefined
    : TERMINAL_HISTORY_LINES[mount.visible ? "recent" : "background"];
}

function pendingWatch(): Pick<Mount, "watching" | "settleWatching"> {
  let settleWatching!: () => void;
  const watching = new Promise<void>((resolve) => (settleWatching = resolve));
  return { watching, settleWatching };
}

function controlRecord(
  mount: Mount,
  event: TerminalControlEvent,
  takeId: number,
  take: TakeResult,
): ControlRecord {
  const base = {
    kind: "control",
    mountId: mount.id,
    epoch: mount.epoch,
    takeId,
    take,
    viewers: event.viewers ?? [],
  } as const;
  if (event.owner === "other" && event.holder)
    return { ...base, owner: "other", holder: event.holder };
  return { ...base, owner: event.owner === "self" ? "self" : "none" };
}
