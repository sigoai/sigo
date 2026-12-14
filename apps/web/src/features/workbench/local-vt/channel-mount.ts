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
import { MountUplink, ReconnectInput } from "@sigo/terminals/client";
import {
  TERMINAL_IMAGE_CHUNK_BYTES,
  TERMINAL_RECORDS_FILE_VERSION,
  TERMINAL_RECORDS_INITIAL_GRID_VERSION,
  TERMINAL_RECORDS_REPLY_VERSION,
  TERMINAL_RECORDS_RESUME_VERSION,
  type FileUploadStatus,
  TERMINAL_RECORDS_TRACE_VERSION,
  type ControlRecord,
  type InputReceipt,
  type TerminalGrid,
  type TerminalReference,
  type TerminalResumeCursor,
  type UpstreamRecord,
} from "@sigo/terminals/contract";

import type { FromChannel, ToChannel } from "./channel-protocol.ts";

/** Timeout waiting for take receipt after sending take: Host daemon normally replies after openActive (a few hundred ms). */
export const TAKE_RECEIPT_TIMEOUT_MS = 5000;
const RESUME_TAKE_ID = 0xffffffff;

const UPLOAD_WINDOW_BYTES = TERMINAL_IMAGE_CHUNK_BYTES * 8;
const UPLOAD_IDLE_TIMEOUT_MS = 40_000;

type FileUpload = Extract<ToChannel, { t: "fileUpload" }>;
interface PendingFile {
  readonly request: FileUpload;
  sent: number;
  acknowledged: number;
  timer?: ReturnType<typeof setTimeout>;
}

type ImageMessage = Extract<ToChannel, { t: "image" }>;
/**
 * Upstream content queued behind a take receipt or already sent awaiting receipt: input bytes or a whole image (sent in chunks).
 * `resent`: already put back after rejection; do not retry if rejected again.
 */
type Sending =
  | {
      readonly kind: "input";
      readonly data: Uint8Array;
      readonly resent?: true;
      readonly trace?: number;
      readonly local?: true;
      readonly guardedId?: number;
    }
  | { readonly kind: "image"; readonly image: ImageMessage; readonly resent?: true };
/** An answer awaiting its receipt (SIGO-353): tracked only so its receipt resolves; never queued, resent, or reported. */
type Answer = { readonly kind: "answer" };
type Tracked = Sending | Answer;

export interface ChannelMountPorts {
  send(record: UpstreamRecord): void;
  post(message: FromChannel): void;
  /** Mount the local engine when size is first known. */
  mountEngine(grid: TerminalGrid): void;
  resizeEngine(grid: TerminalGrid): void;
  /** Record-set revision this mount's Host daemon announced in `hello` (undefined until it arrives, SIGO-353). */
  revision(): number | undefined;
  initialGrid?: TerminalGrid | undefined;
}

const same = (a: TerminalGrid | undefined, b: TerminalGrid | undefined) =>
  !!a && !!b && a.cols === b.cols && a.rows === b.rows;

export class ChannelMount {
  readonly id: number;
  readonly #reference: TerminalReference;
  readonly #ports: ChannelMountPorts;
  readonly #uplink: MountUplink<Tracked>;
  /** Pane is visible (foreground tab or workbench scene slot); in background tabs, local terminal leases are suspended and owner is none. */
  #visible: boolean;
  #sentVisible: boolean | undefined;
  #cursor: TerminalResumeCursor | undefined;
  #disconnected = false;
  #resumed = false;
  #resumeSafe = false;
  #resumeGrid: TerminalGrid | undefined;
  readonly #reconnectInput: ReconnectInput;
  #owner: ControlRecord["owner"] = "none";
  #file: PendingFile | undefined;
  /** Items queued while waiting for a take receipt. */
  readonly #queue: Sending[] = [];
  /** Rejected inputs waiting for the main thread to retake (retake posted, take not yet received); new inputs during this window also queue to preserve order. */
  #awaitingTake = false;
  #takeTimer: ReturnType<typeof setTimeout> | undefined;
  /** PTY size reported by core. */
  #pty: TerminalGrid | undefined;
  /** Local-first size: take or resize sent, PTY has not caught up yet. */
  #local: TerminalGrid | undefined;
  /** Current local engine grid (undefined before mounting). */
  #drawn: TerminalGrid | undefined;
  /** A layout size (take or Presize resize) was applied: the engine grid is the one the pane draws. */
  #sized = false;
  /** Stream restart in progress: waiting for unmount reply from the old stream. */
  #restarting = false;
  /** Held by this client before stream restart: ask main thread to retake once new stream control arrives. */
  #retakeAfterRestart = false;
  /** Cell size in device pixels from the renderer, and the value last sent to Host daemon on the current stream. */
  #cell: { width: number; height: number } | undefined;
  #sentCell: { width: number; height: number } | undefined;
  /** Outstanding traces waiting for the first output record after their send. */
  #traceEchoes: Map<number, number> | undefined;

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
    this.#reconnectInput = new ReconnectInput((reason) =>
      this.#ports.post({ t: "reconnectInput", mountId: this.id, reason }),
    );
  }

  get engineMounted(): boolean {
    return this.#drawn !== undefined;
  }

  get visible(): boolean {
    return this.#visible;
  }

  /** Whether a take or Presize resize applied the pane's layout size (SIGO-524 follow-up M1: hidden captures wait for it). */
  get sized(): boolean {
    return this.#sized;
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
    const { initialGrid } = this.#ports;
    const revision = this.#ports.revision() ?? 0;
    if (
      revision >= TERMINAL_RECORDS_INITIAL_GRID_VERSION &&
      initialGrid &&
      !this.#cursor &&
      this.#visible
    )
      return { ...mount, initialGrid };
    return revision >= TERMINAL_RECORDS_RESUME_VERSION
      ? { ...mount, resume: this.#cursor ? { cursor: this.#cursor } : {} }
      : mount;
  }

  disconnect(): boolean {
    if (!this.#cursor || !this.#drawn) return false;
    if (!this.#disconnected) {
      this.#disconnected = true;
      this.#resumed = false;
      const inflight = sendings(this.#uplink.takeInflight());
      this.#resumeSafe = !inflight.length;
      this.#reportUnknown(...inflight);
      this.#cancelFile("rejected", false);
      this.discard();
    } else if (this.#uplink.pendingTake === RESUME_TAKE_ID) {
      this.#uplink.abandonTake();
      this.#stopTakeTimer();
    }
    this.#owner = "none";
    this.#local = undefined;
    return true;
  }

  /** Return true when a replacement snapshot requires a fresh parser. */
  resumeStarted(record: TerminalResumeCursor & { snapshot: boolean }): boolean {
    this.#cursor = { id: record.id, offset: record.offset };
    this.#resumed = !record.snapshot;
    return record.snapshot && this.#replaceScreen();
  }

  legacyMounted(): boolean {
    this.#cursor = undefined;
    return this.#replaceScreen();
  }

  #replaceScreen(): boolean {
    if (!this.#disconnected) return false;
    this.#drawn = undefined;
    this.#pty = undefined;
    this.#reconnectInput.reject();
    return true;
  }

  advance(bytes: number) {
    if (this.#cursor) this.#cursor.offset += bytes;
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
    this.#cancelFile();
    this.#cursor = undefined;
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
      this.#cancelFile();
      this.#reconnectInput.reject();
    }
    if (this.#disconnected && !this.#resumed) return;
    this.#sendVisibility();
  }

  #sendVisibility() {
    if (this.#sentVisible === this.#visible) return;
    this.#sentVisible = this.#visible;
    this.#ports.send({ kind: "visibility", mountId: this.id, visible: this.#visible });
  }

  /** PTY size reported by core. */
  size(cols: number, rows: number) {
    this.#pty = { cols, rows };
    if (same(this.#local, this.#pty)) this.#local = undefined;
    this.#apply();
    this.#ports.post({ t: "size", mountId: this.id, cols, rows });
  }

  control(record: ControlRecord) {
    this.#owner = record.owner;
    const answer = this.#uplink.control(record);
    if (this.#disconnected) {
      // A pane can change visibility after its replacement mount was sent. Sync before any take.
      this.#sendVisibility();
      this.#recoverInput(record, answer);
    }

    if (answer?.latest) {
      this.#stopTakeTimer();
      if (answer.take === "taken") for (const item of this.#queue.splice(0)) this.#write(item);
      else {
        this.discard();
        this.#local = undefined;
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
    if (this.#owner === "other" && this.#uplink.pendingTake === undefined) this.#local = undefined;
    this.#apply();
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
    if (this.#file && !this.#holdsFileEpoch(this.#file.request.epoch)) this.#cancelFile();
  }

  #recoverInput(record: ControlRecord, answer: ReturnType<MountUplink<Tracked>["control"]>) {
    if (answer?.takeId === RESUME_TAKE_ID) {
      this.#stopTakeTimer();
      this.#disconnected = false;
      if (answer.take === "taken" && record.owner === "self") {
        const data = this.#reconnectInput.drain();
        if (data.length) this.#write({ kind: "input", data, resent: true });
      } else this.#reconnectInput.reject();
    } else if (this.#uplink.pendingTake === RESUME_TAKE_ID) return;
    else {
      // The normal control snapshot follows resume_started. Only typing on this existing mount can request a guarded take.
      const grid = this.#resumeGrid ?? this.#drawn;
      if (
        this.#reconnectInput.pending &&
        this.#resumed &&
        this.#visible &&
        record.owner === "none" &&
        grid
      ) {
        this.#ports.send({ ...this.#uplink.take(grid, RESUME_TAKE_ID), resume: true });
        this.#takeTimer = setTimeout(() => {
          this.#uplink.abandonTake();
          this.#disconnected = false;
          this.#reconnectInput.reject();
        }, TAKE_RECEIPT_TIMEOUT_MS);
        return;
      }
      this.#disconnected = false;
      this.#reconnectInput.reject();
    }
    this.#reconnectInput.reset();
  }

  /** Take control + RESIZE (without waiting for receipt): local display reflows immediately to target size. */
  take(takeId: number, grid: TerminalGrid) {
    this.#resumeGrid = grid;
    if (this.#disconnected) return;
    this.#awaitingTake = false;
    this.#ports.send(this.#uplink.take(grid, takeId));
    this.#stopTakeTimer();
    this.#takeTimer = setTimeout(() => this.#takeTimedOut(), TAKE_RECEIPT_TIMEOUT_MS);
    this.#local = same(grid, this.#pty) ? undefined : grid;
    this.#sized = true;
    this.#apply();
  }

  /** Returns whether the resize was sent (the pane's layout size now drives this terminal). */
  resize(grid: TerminalGrid): boolean {
    // Resizing without control requires taking control (main thread sends take). Exception for panes in background tabs: local terminal leases are suspended,
    // so resize is sent anyway and Host daemon honors only the suspended local lease (ADR-0016 rev), ignoring it if another client holds control.
    const background = this.#owner === "none" && !this.#visible;
    if (
      this.#disconnected ||
      (this.#owner !== "self" && !background) ||
      this.#uplink.pendingTake !== undefined
    )
      return false;
    this.#ports.send({ kind: "resize", mountId: this.id, epoch: this.#uplink.epoch, ...grid });
    this.#local = same(grid, this.#pty) ? undefined : grid;
    this.#sized = true;
    this.#apply();
    return true;
  }

  input(data: Uint8Array, trace?: number, local?: true) {
    if (data.byteLength === 0) return;
    if (this.#disconnected) {
      if (this.#resumeSafe && this.#visible) this.#reconnectInput.push(data);
      else this.#ports.post({ t: "unsent", mountId: this.id, bytes: data.byteLength });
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
    if (!this.#traceEchoes?.size) return undefined;
    const at = performance.timeOrigin + performance.now();
    const traces: number[] = [];
    for (const [trace, sent] of this.#traceEchoes) {
      if (at - sent > 5000) this.#dropTrace(trace);
      else {
        this.#ports.post({ t: "traceEcho", mountId: this.id, trace, at });
        traces.push(trace);
      }
    }
    this.#traceEchoes.clear();
    return traces.length ? traces : undefined;
  }

  #dropTrace(trace: number) {
    this.#traceEchoes?.delete(trace);
    this.#ports.post({ t: "traceDropped", mountId: this.id, trace });
  }

  image(image: ImageMessage) {
    this.#submit({ kind: "image", image });
  }

  uploadFile(request: FileUpload) {
    this.#cancelFile();
    if ((this.#ports.revision() ?? 0) < TERMINAL_RECORDS_FILE_VERSION)
      return this.#fileStatus(request.pasteId, { result: "unsupported" });
    if (!this.#holdsFileEpoch(request.epoch))
      return this.#fileStatus(request.pasteId, { result: "rejected" });
    const file: PendingFile = { request, sent: 0, acknowledged: 0 };
    this.#file = file;
    this.#refreshFileTimer(file);
    this.#sendFileWindow(file);
  }

  fileUploaded(status: { pasteId: number } & FileUploadStatus) {
    const file = this.#file;
    if (!file || file.request.pasteId !== status.pasteId) return;
    if (status.result === "progress") {
      if (status.received <= file.acknowledged || status.received > file.sent) return;
      file.acknowledged = status.received;
      this.#refreshFileTimer(file);
      if (file.sent < file.request.data.length) this.#sendFileWindow(file);
    } else {
      clearTimeout(file.timer);
      this.#file = undefined;
    }
    this.#fileStatus(
      status.pasteId,
      status.result === "progress"
        ? { result: status.result, received: status.received }
        : status.result === "done"
          ? { result: status.result, path: status.path }
          : { result: status.result },
    );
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

  #sendFileWindow(file: PendingFile) {
    const { pasteId, name, data, epoch } = file.request;
    const total = data.length;
    do {
      const offset = file.sent;
      const chunk = data.subarray(offset, offset + TERMINAL_IMAGE_CHUNK_BYTES);
      this.#ports.send({
        kind: "file_upload",
        mountId: this.id,
        pasteId,
        epoch,
        name,
        total,
        offset,
        data: chunk,
      });
      file.sent += chunk.length;
    } while (file.sent < total && file.sent < file.acknowledged + UPLOAD_WINDOW_BYTES);
  }

  #refreshFileTimer(file: PendingFile) {
    clearTimeout(file.timer);
    file.timer = setTimeout(() => this.#cancelFile("failed"), UPLOAD_IDLE_TIMEOUT_MS);
  }

  #fileStatus(pasteId: number, status: FileUploadStatus) {
    this.#ports.post({ t: "fileUploaded", mountId: this.id, pasteId, status });
  }

  #cancelFile(result: "rejected" | "failed" = "rejected", notifyHostDaemon = true) {
    const file = this.#file;
    if (!file) return;
    this.#file = undefined;
    clearTimeout(file.timer);
    const { pasteId } = file.request;
    if (notifyHostDaemon) this.#ports.send({ kind: "paste_cancel", mountId: this.id, pasteId });
    this.#fileStatus(pasteId, { result });
  }

  cancelPaste(pasteId: number) {
    if (this.#file?.request.pasteId === pasteId) return this.#cancelFile();
    const queued = this.#queue.findIndex(
      (item) => item.kind === "image" && item.image.pasteId === pasteId,
    );
    // Still queued (waiting for take receipt): drop directly; already sent: tell Host daemon to cancel the uncommitted paste.
    if (queued >= 0) {
      this.#queue.splice(queued, 1);
      this.#rejectPaste(pasteId);
    } else this.#ports.send({ kind: "paste_cancel", mountId: this.id, pasteId });
  }

  /** Host daemon receipt for an input or image chunk. */
  receipt(record: InputReceipt) {
    const answer = this.#uplink.receipt(record);
    // Already put back in queue with an earlier rejected item (or mount already ended): ignore this receipt.
    // A query answer's receipt only settles it: a rejected answer is dropped, never resent (SIGO-353).
    if (!answer || answer.token.kind === "answer") return;
    const { token } = answer;
    const trace = token.kind === "input" ? token.trace : undefined;
    if (answer.result === "accepted") {
      if (token.kind === "input" && token.guardedId !== undefined)
        this.#ports.post({
          t: "guardedInput",
          mountId: this.id,
          guardedId: token.guardedId,
          result: "accepted",
        });
      if (trace !== undefined && !token.resent && record.result === "accepted")
        this.#ports.post({ t: "traceReceipt", mountId: this.id, trace, at: record.writtenAt });
      return;
    }
    if (trace !== undefined) this.#dropTrace(trace);
    if (token.kind === "input" && token.guardedId !== undefined) {
      this.#uplink.forget(answer.token);
      this.#ports.post({
        t: "guardedInput",
        mountId: this.id,
        guardedId: token.guardedId,
        result: answer.reason === "outcome_unknown" ? "unknown" : "aborted",
      });
      return;
    }
    const retry = answer.reason === "stale_epoch" || answer.reason === "not_held";
    if (!retry) {
      // Unwritable or mount gone: only this item is unsent (remaining chunks of the same image are cancelled with it), while others wait for their receipts.
      // Receipt lost (outcome_unknown, SIGO-260): may already be written to terminal, report outcome unknown without replaying.
      this.#uplink.forget(answer.token);
      if (answer.reason === "outcome_unknown") this.#reportUnknown(answer.token);
      else this.#reportUnsent(answer.token);
      return;
    }
    // Later items sent in the same epoch will also be rejected: reclaim together (remaining chunks of the same image are cancelled with it).
    const rejected = [answer.token, ...sendings(this.#uplink.takeInflight(record.seq))].filter(
      (item, index, all) => all.indexOf(item) === index,
    );
    const back: Sending[] = [];
    for (const item of rejected)
      if (item.kind === "input" && item.guardedId !== undefined) {
        this.#ports.post({
          t: "guardedInput",
          mountId: this.id,
          guardedId: item.guardedId,
          result: "aborted",
        });
      } else if (item.resent) this.#reportUnsent(item);
      else {
        if (item.kind === "input" && item.trace !== undefined && item.trace !== trace)
          this.#dropTrace(item.trace);
        back.push({ ...item, resent: true });
      }
    // Sent earlier than items already in the queue: unshift back to head in original order.
    this.#queue.unshift(...back);
    // If a take is already in flight, queue behind its receipt; otherwise ask main thread to retake (it decides whether and at what size to take).
    if (back.length && !this.#holding) {
      this.#awaitingTake = true;
      this.#ports.post({ t: "retake", mountId: this.id });
    }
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
    this.#reportUnsent(...queued);
  }

  /**
   * Mount ended: queued items are unsent; items already sent without receipts have unknown outcome (may have reached terminal, SIGO-260),
   * report `unknown` and never replay.
   */
  end() {
    this.#reconnectInput.reject();
    this.#reconnectInput.reset();
    this.#cancelFile("rejected", false);
    this.#reportUnknown(...sendings(this.#uplink.takeInflight()));
    this.discard();
  }

  #submit(item: Sending) {
    if (this.#disconnected) this.#reportUnsent(item);
    else if (this.#holding) this.#queue.push(item);
    else if (this.#owner === "self") this.#write(item);
    // Neither holding control nor taking control: do not write (main thread sends take before input).
    else this.#reportUnsent(item);
  }

  #takeTimedOut() {
    this.#takeTimer = undefined;
    this.discard();
    this.#local = undefined;
    this.#apply();
  }

  #stopTakeTimer() {
    if (this.#takeTimer === undefined) return;
    clearTimeout(this.#takeTimer);
    this.#takeTimer = undefined;
  }

  /** Engine grid = local-first size, otherwise PTY size; update engine and notify main thread on change (view follows). */
  #apply() {
    if (!this.#pty) return;
    const target = this.#local ?? this.#pty;
    if (same(target, this.#drawn)) return;
    if (this.#drawn) this.#ports.resizeEngine(target);
    else this.#ports.mountEngine(target);
    this.#drawn = target;
    this.#ports.post({ t: "grid", mountId: this.id, ...target });
  }

  /** Coalesce unsent inputs into one `unsent` message; reply paste rejected per image and guarded inputs as aborted. */
  #reportUnsent(...items: Sending[]) {
    let bytes = 0;
    for (const item of items)
      if (item.kind === "input") {
        if (item.trace !== undefined) this.#dropTrace(item.trace);
        if (item.guardedId !== undefined) {
          this.#ports.post({
            t: "guardedInput",
            mountId: this.id,
            guardedId: item.guardedId,
            result: "aborted",
          });
        } else {
          bytes += item.data.byteLength;
        }
      } else this.#rejectPaste(item.image.pasteId);
    if (bytes) this.#ports.post({ t: "unsent", mountId: this.id, bytes });
  }

  /** Coalesce in-flight inputs with lost receipts into one `unknown` message; reply paste and guarded inputs as unknown. */
  #reportUnknown(...items: Sending[]) {
    let bytes = 0;
    for (const item of items)
      if (item.kind === "input") {
        if (item.trace !== undefined) this.#dropTrace(item.trace);
        if (item.guardedId !== undefined) {
          this.#ports.post({
            t: "guardedInput",
            mountId: this.id,
            guardedId: item.guardedId,
            result: "unknown",
          });
        } else {
          bytes += item.data.byteLength;
        }
      } else
        this.#ports.post({
          t: "paste",
          mountId: this.id,
          pasteId: item.image.pasteId,
          result: "unknown",
        });
    if (bytes) this.#ports.post({ t: "unknown", mountId: this.id, bytes });
  }

  #rejectPaste(pasteId: number) {
    this.#ports.post({ t: "paste", mountId: this.id, pasteId, result: "rejected" });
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
        item.trace !== undefined &&
        !item.resent &&
        records.length === 1
      ) {
        const waiting = (this.#traceEchoes ??= new Map());
        if (item.local && (this.#ports.revision() ?? 0) >= TERMINAL_RECORDS_TRACE_VERSION)
          record.trace = true;
        const at = performance.timeOrigin + performance.now();
        this.#ports.send(record);
        for (const [trace, sent] of waiting) if (at - sent > 5000) this.#dropTrace(trace);
        waiting.set(item.trace, at);
        this.#ports.post({ t: "traceSent", mountId: this.id, trace: item.trace, at });
      } else this.#ports.send(record);
    }
  }
}

/** Drop answers from reclaimed in-flight tokens: they are neither resent nor reported to the user (SIGO-353). */
function sendings(tokens: Tracked[]): Sending[] {
  return tokens.filter((token): token is Sending => token.kind !== "answer");
}
