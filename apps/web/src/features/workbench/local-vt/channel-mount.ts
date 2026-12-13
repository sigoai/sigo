// Per-mount control, size, and input queuing in the data-channel worker (ADR-0016 rev, ADR-0028 "local-first size", SIGO-291).
//
// - Take control + RESIZE is sent as a single take record without waiting for a receipt; local engine reflows to the target size immediately without waiting for PTY.
// - Control epoch is monotonically assigned by Host daemon and reconciled here by takeId: input and images before the receipt are queued and sent in order with the new epoch once taken;
//   on conflict / unavailable, discard them (notify main thread unsent) and revert display to PTY size.
// - Each input carries a sequence number and Host daemon acknowledges each one (SIGO-300). On stale epoch or not-held rejection, put the rejected item and any subsequent unacknowledged inputs
//   back at the head of the queue, ask the main thread to take control again per ADR-0016, and resend once in order after the receipt arrives; if retaking fails or it is rejected again, report unsent.
// - Resizing while held locally is also local-first: intermediate stale sizes reported before PTY catches up do not pull the display back.
// - Do not send resize while another holder owns control (background mounting or pane changes do not count as attention); display tracks the holder's PTY size.
// - If the take receipt does not arrive within `TAKE_RECEIPT_TIMEOUT_MS` (Host daemon stuck or half-open channel), stop waiting and report queued items unsent.
// - Image chunks share the input sequence space and are acknowledged per chunk (review B6); when rejected, put the whole image back and resend once like input.
// - After parse engine OOM or crash rebuild (terminal becomes blank): unmount and remount the same mountId so Host daemon replays a full screen;
//   late output and unmounted from the old stream are ignored, and if this client previously held control, ask the main thread to retake (review B2).
// - Program query answers from the local VT (SIGO-353, kitty graphics only) go upstream only while this client holds input control (owner self, no take
//   or retake pending) and only on a Host daemon that announced record revision 2; observers drop them. They share the input sequence space and are
//   receipted, but a rejected or unknown answer is dropped, never replayed: it belongs to the query it followed, and the new holder answers later queries.
// - Cell pixels go to Host daemon as a `cell` record (revision 2) whenever they change or the mount (re)opens; Host daemon reports them to core only under a lease.
// Epoch, takeId, seq, and chunking are reconciled by MountUplink in `@sigo/terminals/client` (shared with mobile).
// Independent of transport and parse engine: effects go through ports so unit tests drive this directly.
import { MountUplink } from "@sigo/terminals/client";
import {
  TERMINAL_RECORDS_REPLY_VERSION,
  TERMINAL_RECORDS_RESUME_VERSION,
  type FileUploadStatus,
  type ControlRecord,
  type InputReceipt,
  type TerminalGrid,
  type TerminalReference,
  type TerminalResumeCursor,
  type UpstreamRecord,
} from "@sigo/terminals/contract";

import { MountFileUpload } from "./channel-mount-file-upload.ts";
import { handleReceipt } from "./channel-mount-receipt.ts";
import { reportUnknown, reportUnsent, rejectPaste } from "./channel-mount-report.ts";
import { MountResume, RESUME_TAKE_ID, TAKE_RECEIPT_TIMEOUT_MS } from "./channel-mount-resume.ts";
import { MountSizing } from "./channel-mount-sizing.ts";
import { MountTrace } from "./channel-mount-trace.ts";
import { sendings, type Sending, type Tracked } from "./channel-mount-types.ts";
import type { FromChannel, ToChannel } from "./channel-protocol.ts";

export { TAKE_RECEIPT_TIMEOUT_MS };

export interface ChannelMountPorts {
  send(record: UpstreamRecord): void;
  post(message: FromChannel): void;
  /** Mount the local engine when size is first known. */
  mountEngine(grid: TerminalGrid): void;
  resizeEngine(grid: TerminalGrid): void;
  /** Record-set revision this mount's Host daemon announced in `hello` (undefined until it arrives, SIGO-353). */
  revision(): number | undefined;
}

export class ChannelMount {
  readonly id: number;
  readonly #reference: TerminalReference;
  readonly #ports: ChannelMountPorts;
  readonly #uplink: MountUplink<Tracked>;
  /** Pane is visible (foreground tab or workbench scene slot); in background tabs, local terminal leases are suspended and owner is none. */
  #visible: boolean;
  #sentVisible: boolean | undefined;
  readonly #resume: MountResume;
  #owner: ControlRecord["owner"] = "none";
  readonly #files: MountFileUpload;
  /** Reporting ports bound to this mount. */
  readonly #reports: {
    readonly mountId: number;
    post(message: FromChannel): void;
    dropTrace(trace: number): void;
  };
  readonly #trace: MountTrace;
  /** Items queued while waiting for a take receipt. */
  readonly #queue: Sending[] = [];
  /** Rejected inputs waiting for the main thread to retake (retake posted, take not yet received); new inputs during this window also queue to preserve order. */
  #awaitingTake = false;
  #takeTimer: ReturnType<typeof setTimeout> | undefined;
  readonly #sizing: MountSizing;
  /** Stream restart in progress: waiting for unmount reply from the old stream. */
  #restarting = false;
  /** Held by this client before stream restart: ask main thread to retake once new stream control arrives. */
  #retakeAfterRestart = false;
  /** Cell size in device pixels from the renderer, and the value last sent to Host daemon on the current stream. */
  #cell: { width: number; height: number } | undefined;
  #sentCell: { width: number; height: number } | undefined;

  constructor(
    id: number,
    visible: boolean,
    reference: TerminalReference,
    ports: ChannelMountPorts,
  ) {
    this.id = id;
    this.#visible = visible;
    this.#reference = reference;
    this.#ports = ports;
    this.#uplink = new MountUplink(id);
    this.#resume = new MountResume({
      mountId: id,
      visible: () => this.#visible,
      owner: () => this.#owner,
      holding: () => this.#holding,
      engineMounted: () => this.#sizing.engineMounted,
      drawn: () => this.#sizing.drawn,
      restarting: () => this.#restarting,
      pendingTake: () => this.#uplink.pendingTake,
      takeInflight: (from) => this.#uplink.takeInflight(from),
      abandonTake: () => this.#uplink.abandonTake(),
      sendResumeTake: (grid) => {
        this.#ports.send({ ...this.#uplink.take(grid, RESUME_TAKE_ID), resume: true });
      },
      send: (record) => this.#ports.send(record),
      post: (message) => this.#ports.post(message),
      clearHeld: () => {
        this.#owner = "none";
        this.#sizing.clearLocal();
      },
      armTakeTimeout: () => {
        this.#takeTimer = setTimeout(() => this.#takeTimedOut(), TAKE_RECEIPT_TIMEOUT_MS);
      },
      stopTakeTimeout: () => this.#stopTakeTimer(),
      writeReplayedInput: (data) => this.#write({ kind: "input", data, resent: true }),
      reportUnknown: (items) => reportUnknown(this.#reports, ...items),
      cancelUploads: () => this.#files.cancel("rejected", false),
      discardQueue: () => this.discard(),
    });
    this.#files = new MountFileUpload(
      id,
      {
        revision: () => this.#ports.revision(),
        send: (record) => this.#ports.send(record),
        post: (message) => this.#ports.post(message),
      },
      (epoch) => this.#holdsFileEpoch(epoch),
    );
    this.#reports = {
      mountId: id,
      post: (message) => this.#ports.post(message),
      dropTrace: (trace) => this.#trace.drop(trace),
    };
    this.#sizing = new MountSizing({
      mountId: id,
      mountEngine: (grid) => this.#ports.mountEngine(grid),
      resizeEngine: (grid) => this.#ports.resizeEngine(grid),
      post: (message) => this.#ports.post(message),
    });
    this.#trace = new MountTrace({
      mountId: id,
      revision: () => this.#ports.revision(),
      post: (message) => this.#ports.post(message),
      send: (record) => this.#ports.send(record),
    });
  }

  get engineMounted(): boolean {
    return this.#sizing.engineMounted;
  }

  get visible(): boolean {
    return this.#visible;
  }

  /** Whether a take or Presize resize applied the pane's layout size (SIGO-524 follow-up M1: hidden captures wait for it). */
  get sized(): boolean {
    return this.#sizing.sized;
  }

  get #holding(): boolean {
    return this.#uplink.pendingTake !== undefined || this.#awaitingTake;
  }

  /** Mount this terminal on Host daemon (a fresh stream on Host daemon knows no cell size yet, so it is sent again). */
  open() {
    this.#ports.send({
      kind: "mount",
      mountId: this.id,
      visible: this.#visible,
      reference: this.#reference,
    });
    this.#sentCell = undefined;
    this.#sendCell();
  }

  /** Opt in after the peer advertises support, keeping old peers on the original mount record. */
  prepareMount(record: Extract<UpstreamRecord, { kind: "mount" }>): UpstreamRecord {
    this.#sentVisible = this.#visible;
    const mount = { ...record, visible: this.#visible };
    return (this.#ports.revision() ?? 0) >= TERMINAL_RECORDS_RESUME_VERSION
      ? { ...mount, resume: this.#resume.cursor ? { cursor: this.#resume.cursor } : {} }
      : mount;
  }

  disconnect(): boolean {
    return this.#resume.disconnect();
  }

  /** Return true when a replacement snapshot requires a fresh parser. */
  resumeStarted(record: TerminalResumeCursor & { snapshot: boolean }): boolean {
    return this.#resume.resumeStarted(record);
  }

  legacyMounted(): boolean {
    return this.#resume.legacyMounted();
  }

  advance(bytes: number) {
    this.#resume.advance(bytes);
  }

  /** Host daemon's `hello` arrived on this mount's channel: send what its revision accepts. */
  negotiated() {
    this.#sendCell();
  }

  /** Renderer cell size in device pixels (SIGO-304); reported to Host daemon for core's pixel-size answers (SIGO-353). */
  setCell(width: number, height: number) {
    this.#cell = { width, height };
    this.#sendCell();
  }

  /**
   * The local VT answered a program query (SIGO-353). Sent only while this client holds input control with no take pending, on a revision-2
   * Host daemon; otherwise dropped (observers never answer). Not retried on rejection.
   */
  answer(data: Uint8Array) {
    if (!this.#accepts() || this.#owner !== "self" || this.#holding || this.#restarting) return;
    const record = this.#uplink.reply(data, { kind: "answer" });
    if (record) this.#ports.send(record);
  }

  #accepts(): boolean {
    return (this.#ports.revision() ?? 0) >= TERMINAL_RECORDS_REPLY_VERSION;
  }

  #sendCell() {
    const cell = this.#cell;
    if (!cell || cell.width < 1 || cell.height < 1 || !this.#accepts()) return;
    if (this.#sentCell?.width === cell.width && this.#sentCell.height === cell.height) return;
    this.#sentCell = cell;
    this.#ports.send({ kind: "cell", mountId: this.id, width: cell.width, height: cell.height });
  }

  /** Terminal is blank after engine rebuild: unmount and remount the same mountId so Host daemon restarts from a full screen. */
  restart() {
    this.#files.cancel();
    this.#resume.clearCursor();
    this.#restarting = true;
    this.#retakeAfterRestart ||= this.#owner === "self";
    this.#ports.send({ kind: "unmount", mountId: this.id });
    this.open();
  }

  /** Whether this kind of downstream record currently counts: ignore old stream output during stream restart into the rebuilt engine. */
  accepts(kind: "output"): boolean {
    return kind === "output" && !this.#restarting;
  }

  /** Host daemon unmounted the mount; returns false if this is the old stream's reply during restart and the mount remains active. */
  unmounted(): boolean {
    if (!this.#restarting) return true;
    this.#restarting = false;
    return false;
  }

  setVisible(visible: boolean) {
    this.#visible = visible;
    if (!visible) {
      this.#files.cancel();
      this.#resume.hidden();
    }
    if (this.#resume.disconnected && !this.#resume.resumed) return;
    this.#sendVisibility();
  }

  #sendVisibility() {
    if (this.#sentVisible === this.#visible) return;
    this.#sentVisible = this.#visible;
    this.#ports.send({ kind: "visibility", mountId: this.id, visible: this.#visible });
  }

  /** PTY size reported by core. */
  size(cols: number, rows: number) {
    this.#sizing.size(cols, rows);
  }

  control(record: ControlRecord) {
    this.#owner = record.owner;
    const answer = this.#uplink.control(record);
    if (this.#resume.disconnected) {
      // A pane can change visibility after its replacement mount was sent. Sync before any take.
      this.#sendVisibility();
      this.#resume.handleControl(record, answer);
    }

    if (answer?.latest) {
      this.#stopTakeTimer();
      if (answer.take === "taken") for (const item of this.#queue.splice(0)) this.#write(item);
      else {
        this.discard();
        this.#sizing.clearLocal();
      }
    }
    if (this.#retakeAfterRestart && !this.#restarting) {
      this.#retakeAfterRestart = false;
      if (record.owner !== "self" && !this.#holding) {
        this.#awaitingTake = true;
        this.#ports.post({ t: "retake", mountId: this.id });
      }
    }
    // Held by another client with no in-flight take here: display tracks their PTY size (ADR-0016: size follows the most recently attended client, other side pads).
    if (this.#owner === "other" && this.#uplink.pendingTake === undefined)
      this.#sizing.clearLocal();
    this.#sizing.refresh();
    this.#ports.post({
      t: "control",
      mountId: this.id,
      epoch: record.epoch,
      takeId: record.takeId,
      take: record.take,
      owner: record.owner,
      ...(record.owner === "other" && { holder: record.holder }),
      viewers: record.viewers,
    });
    const fileEpoch = this.#files.epoch;
    if (fileEpoch !== undefined && !this.#holdsFileEpoch(fileEpoch)) this.#files.cancel();
  }

  /** Take control + RESIZE (without waiting for receipt): local display reflows immediately to target size. */
  take(takeId: number, grid: TerminalGrid) {
    this.#resume.setResumeGrid(grid);
    if (this.#resume.disconnected) return;
    this.#awaitingTake = false;
    this.#ports.send(this.#uplink.take(grid, takeId));
    this.#stopTakeTimer();
    this.#takeTimer = setTimeout(() => this.#takeTimedOut(), TAKE_RECEIPT_TIMEOUT_MS);
    this.#sizing.takeTarget(grid);
  }

  /** Returns whether the resize was sent (the pane's layout size now drives this terminal). */
  resize(grid: TerminalGrid): boolean {
    // Resizing without control requires taking control (main thread sends take). Exception for panes in background tabs: local terminal leases are suspended,
    // so resize is sent anyway and Host daemon honors only the suspended local lease (ADR-0016 rev), ignoring it if another client holds control.
    const background = this.#owner === "none" && !this.#visible;
    if (
      this.#resume.disconnected ||
      (this.#owner !== "self" && !background) ||
      this.#uplink.pendingTake !== undefined
    )
      return false;
    this.#ports.send({ kind: "resize", mountId: this.id, epoch: this.#uplink.epoch, ...grid });
    this.#sizing.resizeTarget(grid);
    return true;
  }

  input(data: Uint8Array, trace?: number, local?: true) {
    if (data.byteLength === 0) return;
    if (this.#resume.disconnected) {
      if (this.#resume.input(data) === "unsent")
        this.#ports.post({ t: "unsent", mountId: this.id, bytes: data.byteLength });
      return;
    }
    this.#submit({
      kind: "input",
      data,
      ...(trace !== undefined && { trace }),
      ...(local && { local }),
    });
  }

  /** Guarded paste input (SIGO-431): receipted and never retried on stale_epoch/not_held so concurrent takeovers abort cleanly. */
  guardedInput(guardedId: number, data: Uint8Array, heldEpoch?: number) {
    if (data.byteLength === 0 || (heldEpoch !== undefined && !this.#holdsFileEpoch(heldEpoch))) {
      this.#ports.post({ t: "guardedInput", mountId: this.id, guardedId, result: "aborted" });
      return;
    }
    const item = { kind: "input", data, guardedId } as const;
    if (heldEpoch !== undefined) this.#write(item);
    else this.#submit(item);
  }

  /** First following output on this mount, a proxy for echo on a general terminal stream. */
  traceOutput(): number[] | undefined {
    return this.#trace.output();
  }

  image(image: Extract<ToChannel, { t: "image" }>) {
    this.#submit({ kind: "image", image });
  }

  uploadFile(request: Extract<ToChannel, { t: "fileUpload" }>) {
    this.#files.upload(request);
  }

  fileUploaded(status: { pasteId: number } & FileUploadStatus) {
    this.#files.uploaded(status);
  }

  #holdsFileEpoch(epoch: number) {
    return (
      this.#owner === "self" &&
      this.#visible &&
      !this.#holding &&
      !this.#restarting &&
      this.#uplink.epoch === epoch
    );
  }

  cancelPaste(pasteId: number) {
    if (this.#files.cancelPaste(pasteId)) return;
    const queued = this.#queue.findIndex(
      (item) => item.kind === "image" && item.image.pasteId === pasteId,
    );
    // Still queued (waiting for take receipt): drop directly; already sent: tell Host daemon to cancel the uncommitted paste.
    if (queued >= 0) {
      this.#queue.splice(queued, 1);
      rejectPaste(this.#reports, pasteId);
    } else this.#ports.send({ kind: "paste_cancel", mountId: this.id, pasteId });
  }

  /** Host daemon receipt for an input or image chunk. */
  receipt(record: InputReceipt) {
    handleReceipt(
      {
        mountId: this.id,
        receipt: (input) => this.#uplink.receipt(input),
        takeInflight: (from) => this.#uplink.takeInflight(from),
        forget: (token) => this.#uplink.forget(token),
        queue: this.#queue,
        holding: () => this.#holding,
        setAwaitingTake: (awaiting) => {
          this.#awaitingTake = awaiting;
        },
        post: (message) => this.#ports.post(message),
        dropTrace: (trace) => this.#trace.drop(trace),
        reportUnsent: (items) => reportUnsent(this.#reports, ...items),
        reportUnknown: (items) => reportUnknown(this.#reports, ...items),
      },
      record,
    );
  }

  /** Main thread cannot retake (pane is hidden or mount is unmounting): discard inputs waiting to resend and notify main thread unsent. */
  dropUnsent() {
    if (!this.#awaitingTake) return;
    this.#awaitingTake = false;
    this.discard();
  }

  /** Take rejected or timed out: discard queued items and notify main thread unsent. */
  discard() {
    const queued = this.#queue.splice(0);
    this.#uplink.abandonTake();
    this.#stopTakeTimer();
    this.#awaitingTake = false;
    reportUnsent(this.#reports, ...queued);
  }

  /**
   * Mount ended: queued items are unsent; items already sent without receipts have unknown outcome (may have reached terminal, SIGO-260),
   * report `unknown` and never replay.
   */
  end() {
    this.#resume.end();
    this.#files.cancel("rejected", false);
    reportUnknown(this.#reports, ...sendings(this.#uplink.takeInflight()));
    this.discard();
  }

  #submit(item: Sending) {
    if (this.#resume.disconnected) reportUnsent(this.#reports, item);
    else if (this.#holding) this.#queue.push(item);
    else if (this.#owner === "self") this.#write(item);
    // Neither holding control nor taking control: do not write (main thread sends take before input).
    else reportUnsent(this.#reports, item);
  }

  #takeTimedOut() {
    this.#takeTimer = undefined;
    this.discard();
    this.#sizing.clearLocal();
    this.#sizing.refresh();
  }

  #stopTakeTimer() {
    if (this.#takeTimer === undefined) return;
    clearTimeout(this.#takeTimer);
    this.#takeTimer = undefined;
  }

  /** Send in chunks with current epoch; wait for Host daemon receipt per chunk. */
  #write(item: Sending) {
    const records =
      item.kind === "input"
        ? this.#uplink.input(item.data, item)
        : this.#uplink.image(item.image, item);
    for (const record of records) {
      if (
        record.kind === "input" &&
        item.kind === "input" &&
        records.length === 1 &&
        this.#trace.send(record, item)
      )
        continue;
      this.#ports.send(record);
    }
  }
}
