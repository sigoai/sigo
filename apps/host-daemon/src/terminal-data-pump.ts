import { DeviceTrustRevoked } from "@sigo/access/server";
import {
  decodeTerminalRecords,
  encodeTerminalRecord,
  MAX_TERMINAL_RECORD_BYTES,
  TERMINAL_RECORDS_VERSION,
  TerminalRecordError,
  type ChannelEndReason,
  type DownstreamRecord,
  type UpstreamRecord,
} from "@sigo/terminals/contract";

import { AccessUnavailable, SecureChannelInterrupted } from "./access-authority.ts";
import type {
  OpenChannel,
  RecordTransport,
  TerminalDataChannelOptions,
} from "./terminal-data-channels.ts";
import {
  handleImageChunk,
  handleInput,
  handleReply,
  holdRejection,
  imagesFor,
  rejectInput,
  type MountInputContext,
} from "./terminal-mount-input.ts";
import {
  reportFacts,
  setVisible,
  streamMount,
  takeControl,
  type MountStreamContext,
} from "./terminal-mount-stream.ts";
import { historyFor, pendingWatch, type Mount, type MountRecord } from "./terminal-mount.ts";
import { OutputBudget } from "./terminal-output-budget.ts";
import { TerminalOutputScheduler } from "./terminal-output-scheduler.ts";
import type { TerminalReplay } from "./terminal-replay.ts";
import type { BinarySendMode } from "./websocket-server.ts";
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

/** One open data channel: record dispatch, mount lifecycle, streaming, and control arbitration. */
export class DataChannel implements OpenChannel {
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
  readonly #inputContext: MountInputContext;
  readonly #streamContext: MountStreamContext;
  #ended = false;
  #peakPendingBytes = 0;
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
      send: (bytes, background) => this.#sendRaw(bytes, background ? "background" : "urgent"),
      drained: () => this.#transport.drained(),
      highWaterBytes: HIGH_WATER_BYTES,
      bulkHighWaterBytes: BULK_HIGH_WATER_BYTES,
      // Bound single Relay mux messages to one bulk high-water chunk (64 KiB) so stop-and-wait flow control
      // never blocks urgent input receipts behind 256 KiB background batches (SIGO-769).
      ...(access.relay && { maxBatchBytes: BULK_HIGH_WATER_BYTES }),
    });
    this.#inputContext = {
      access,
      scheduler: this.#outputScheduler,
      mounts: this.#mounts,
      openImageLanding: options.openImageLanding,
      terminalControl: options.terminalControl,
      ended: () => this.#ended,
      send: (record) => this.#send(record),
    };
    this.#streamContext = {
      options,
      access,
      scheduler: this.#outputScheduler,
      mounts: this.#mounts,
      lifetime: this.#lifetime.signal,
      budget: () => this.#budget,
      send: (record) => this.#send(record),
    };
  }

  start(): void {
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

  receive(bytes: Uint8Array): void {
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
    if (record.kind === "take" && record.resume)
      this.#options.log?.(
        `Terminal reconnect take queued (mount ${mountId}, take ${record.takeId}).`,
      );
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
  close(): void {
    this.#finish(undefined);
  }

  end(reason: ChannelEndReason): void {
    this.#finish(reason);
  }

  #finish(reason: ChannelEndReason | undefined) {
    if (this.#ended) return;
    this.#ended = true;
    if (this.#mounts.size || reason)
      this.#options.log?.(
        `Terminal channel closed (${reason ?? "peer_closed"}, mounts ${this.#mounts.size}, peak pending bytes ${this.#peakPendingBytes}).`,
      );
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
      this.#transport.send(encodeTerminalRecord({ kind: "end", reason }), "barrier");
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
  #sendRaw(bytes: Uint8Array, mode: BinarySendMode = "urgent"): number {
    if (this.#ended) return 0;
    const pending = this.#transport.send(bytes, mode);
    this.#peakPendingBytes = Math.max(this.#peakPendingBytes, pending);
    if (pending > MAX_BACKLOG_BYTES) this.end("backlog");
    return pending;
  }

  /** Send a downstream control record (bypasses output micro-batching) and return pending byte count; end channel on excessive backlog. */
  #send(record: DownstreamRecord): number {
    const mode: BinarySendMode =
      record.kind === "size" || record.kind === "unmounted" || record.kind === "end"
        ? "barrier"
        : "urgent";
    const pending = this.#sendRaw(encodeTerminalRecord(record), mode);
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
      // A late cell size or color report changes nothing and needs no answer.
      if (record.kind === "cell" || record.kind === "colors") return;
      // Late records on an unmounted or ended mount: tell the client it is gone without closing the channel; input, image chunks, and replies still receive receipts.
      if (record.kind === "input" || record.kind === "image" || record.kind === "reply")
        rejectInput(this.#inputContext, record, "unmounted");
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
        setVisible(this.#streamContext, mount, record.visible);
        return;
      case "take":
        return takeControl(
          this.#streamContext,
          mount,
          record.takeId,
          { cols: record.cols, rows: record.rows },
          record.resume,
        );
      case "input":
        handleInput(this.#inputContext, mount, record);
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
      case "file_upload": {
        if (holdRejection(this.#inputContext, mount, record.epoch)) {
          mount.images?.drop(record.pasteId);
          this.#send({
            kind: "file_uploaded",
            mountId: mount.id,
            pasteId: record.pasteId,
            result: "rejected",
          });
        } else imagesFor(this.#inputContext, mount).receive(record);
        return;
      }
      case "image":
        handleImageChunk(this.#inputContext, mount, record);
        return;
      case "paste_cancel":
        mount.images?.cancel(record.pasteId);
        return;
      case "cell":
        mount.cell = { width: record.width, height: record.height };
        reportFacts(this.#streamContext, mount);
        return;
      case "colors":
        mount.colors = { fg: record.fg, bg: record.bg, cursor: record.cursor };
        reportFacts(this.#streamContext, mount);
        return;
      case "reply":
        handleReply(this.#inputContext, mount, record);
        return;
    }
  }

  #mount({
    mountId: id,
    reference,
    visible,
    screenOnly = false,
    resume,
    initialGrid,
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
    if (resume || initialGrid)
      mount.replay = this.#replay.open(
        this.#options.terminalControl,
        reference,
        {
          output: this.#access.outputReplayScope ?? this.#access.controlScopeId,
          input: this.#access.controlScopeId,
        },
        historyFor(mount),
        resume?.cursor,
        visible ? initialGrid : undefined,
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
    void streamMount(this.#streamContext, mount);
  }
}
