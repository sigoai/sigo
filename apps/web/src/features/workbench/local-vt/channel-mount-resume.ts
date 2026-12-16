import { ReconnectInput } from "@sigo/terminals/client";
import {
  TERMINAL_RECORDS_INITIAL_GRID_VERSION,
  TERMINAL_RECORDS_RESUME_VERSION,
  type ControlRecord,
  type TerminalGrid,
  type TerminalResumeCursor,
  type UpstreamRecord,
} from "@sigo/terminals/contract";

import type { Sending, Tracked } from "./channel-mount-types.ts";
import { sendings } from "./channel-mount-types.ts";
import type { FromChannel } from "./channel-protocol.ts";

/** Timeout waiting for take receipt after sending take: Host daemon normally replies after openActive (a few hundred ms). */
const TAKE_RECEIPT_TIMEOUT_MS = 5000;

export interface ResumePorts {
  readonly mountId: number;
  readonly visible: () => boolean;
  readonly revision: () => number | undefined;
  readonly initialGrid: TerminalGrid | undefined;
  readonly engineMounted: () => boolean;
  readonly drawn: () => TerminalGrid | undefined;
  /** Refuse input during a stream restart. */
  readonly restarting: () => boolean;
  takeInflight(from?: number): Tracked[];
  abandonTake(): void;
  sendResumeTake(grid: TerminalGrid, takeId: number): void;
  send(record: UpstreamRecord): void;
  post(message: FromChannel): void;
  /** Clear local-first size and drop ownership (stream detached). */
  clearHeld(): void;
  /** Replacement snapshot needs a fresh screen: drop the engine grid so the next size mounts it again. */
  resetScreen(): void;
  /** Start the take-receipt timeout for a resumed take. */
  armTakeTimeout(): void;
  writeReplayedInput(data: Uint8Array): void;
  reportUnknown(items: Sending[]): void;
  cancelUploads(): void;
  discardQueue(): void;
  stopTakeTimeout(): void;
}

// Stream resume and reconnect input for one ChannelMount (SIGO-293): a replaced stream replays into the same
// parser, and typing during recovery is held until control is safely re-established.

export class MountResume {
  readonly #ports: ResumePorts;
  readonly #reconnectInput: ReconnectInput;
  #cursor: TerminalResumeCursor | undefined;
  #disconnected = false;
  #resumed = false;
  #resumeSafe = false;
  #resumeTake: { id: number; sentAt: number } | undefined;
  #resumeGrid: TerminalGrid | undefined;

  constructor(ports: ResumePorts) {
    this.#ports = ports;
    this.#reconnectInput = new ReconnectInput((reason) => {
      console.debug("Terminal reconnect input discarded", { mountId: ports.mountId, reason });
      ports.post({ t: "reconnectInput", mountId: ports.mountId, reason });
    });
  }

  get disconnected(): boolean {
    return this.#disconnected;
  }

  get resumed(): boolean {
    return this.#resumed;
  }

  get cursor(): TerminalResumeCursor | undefined {
    return this.#cursor;
  }

  get resumeGrid(): TerminalGrid | undefined {
    return this.#resumeGrid;
  }

  allowTake(takeId: number, grid: TerminalGrid): boolean {
    this.#resumeGrid = grid;
    if (!this.#disconnected) return true;
    this.#ports.post({ t: "takeAborted", mountId: this.#ports.mountId, takeId });
    return false;
  }

  clearCursor() {
    this.#cursor = undefined;
  }

  advance(bytes: number) {
    if (this.#cursor) this.#cursor.offset += bytes;
  }

  /** Attach initial-grid or resume metadata to an outbound mount record per the peer's advertised revision. */
  prepareMount(record: Extract<UpstreamRecord, { kind: "mount" }>): UpstreamRecord {
    const visible = this.#ports.visible();
    const mount = { ...record, visible };
    const peerRevision = this.#ports.revision() ?? 0;
    const { initialGrid } = this.#ports;
    if (
      peerRevision >= TERMINAL_RECORDS_INITIAL_GRID_VERSION &&
      initialGrid &&
      !this.#cursor &&
      visible
    )
      return { ...mount, initialGrid };
    return peerRevision >= TERMINAL_RECORDS_RESUME_VERSION
      ? { ...mount, resume: this.#cursor ? { cursor: this.#cursor } : {} }
      : mount;
  }

  disconnect(): boolean {
    if (!this.#cursor || !this.#ports.engineMounted()) return false;
    if (!this.#disconnected) {
      this.#disconnected = true;
      this.#resumed = false;
      // Preserve the drawn grid before any snapshot reset clears engine sizing.
      this.#resumeGrid ??= this.#ports.drawn();
      const inflight = sendings(this.#ports.takeInflight());
      this.#resumeSafe = !inflight.length;
      this.#ports.reportUnknown(inflight);
      this.#ports.cancelUploads();
      this.#ports.discardQueue();
      this.#ports.clearHeld();
    } else if (this.#resumeTake) {
      this.#resumeTake = undefined;
      this.#ports.abandonTake();
      this.#ports.stopTakeTimeout();
    }
    this.#ports.clearHeld();
    return true;
  }

  /** Return true when a replacement snapshot requires a fresh parser. */
  resumeStarted(record: TerminalResumeCursor & { snapshot: boolean }): boolean {
    if (this.#disconnected)
      console.debug("Terminal reconnect stream resumed", {
        mountId: this.#ports.mountId,
        snapshot: record.snapshot,
      });
    this.#cursor = { id: record.id, offset: record.offset };
    this.#resumed = !record.snapshot;
    return record.snapshot && this.#replaceScreen(false);
  }

  legacyMounted(): boolean {
    this.#cursor = undefined;
    return this.#replaceScreen(true);
  }

  #replaceScreen(rejectInput: boolean): boolean {
    if (!this.#disconnected) return false;
    this.#ports.clearHeld();
    this.#ports.resetScreen();
    if (rejectInput) this.#reconnectInput.reject();
    return true;
  }

  /** Mount ended: drop any held reconnect input. */
  end() {
    this.#reconnectInput.reject();
    this.#reconnectInput.reset();
  }

  /** Input while disconnected: hold it when a resume can replay, otherwise report unsent. */
  input(data: Uint8Array): "held" | "unsent" {
    if (this.#resumeSafe && this.#ports.visible()) {
      this.#reconnectInput.push(data);
      return "held";
    }
    return "unsent";
  }

  /** Pane hidden: recovery input no longer applies. */
  hidden() {
    this.#reconnectInput.reject();
  }

  takeTimedOut(takeId: number): void {
    this.#ports.post({ t: "takeAborted", mountId: this.#ports.mountId, takeId });
    if (this.#resumeTake?.id !== takeId) return;
    const { sentAt } = this.#resumeTake;
    this.#resumeTake = undefined;
    // The terminal stream is ready. New attention can claim it without replaying old input.
    this.#disconnected = false;
    const bytes = this.#reconnectInput.discard();
    console.warn("Terminal reconnect take timed out", {
      mountId: this.#ports.mountId,
      takeId,
      bytes,
      elapsedMs: Math.round(performance.now() - sentAt),
    });
    if (bytes) this.#ports.post({ t: "unsent", mountId: this.#ports.mountId, bytes });
  }

  /** Apply a control record after reconnect; may send a guarded resume take. */
  handleControl(
    record: ControlRecord,
    answer: { takeId: number; take: ControlRecord["take"] } | undefined,
  ) {
    if (this.#resumeTake && answer?.takeId === this.#resumeTake.id) {
      console.debug("Terminal reconnect take received", {
        mountId: this.#ports.mountId,
        takeId: this.#resumeTake.id,
        result: answer.take,
        elapsedMs: Math.round(performance.now() - this.#resumeTake.sentAt),
      });
      this.#resumeTake = undefined;
      this.#ports.stopTakeTimeout();
      this.#disconnected = false;
      if (answer.take === "taken" && record.owner === "self") {
        const data = this.#reconnectInput.drain();
        if (data.length) this.#ports.writeReplayedInput(data);
      } else this.#reconnectInput.reject();
    } else if (this.#resumeTake) return;
    else {
      // The normal control snapshot follows resume_started. Only typing on this existing mount can request a guarded take.
      const grid = this.#resumeGrid ?? this.#ports.drawn();
      if (
        this.#reconnectInput.pending &&
        this.#resumeSafe &&
        this.#ports.visible() &&
        record.owner === "none" &&
        grid
      ) {
        // Reserve the high half of the wire ID range for resume takes.
        const [nonce = 0] = crypto.getRandomValues(new Uint32Array(1));
        const takeId = 0x80000000 + (nonce & 0x7fffffff);
        this.#resumeTake = { id: takeId, sentAt: performance.now() };
        console.debug("Terminal reconnect take sent", { mountId: this.#ports.mountId, takeId });
        this.#ports.sendResumeTake(grid, takeId);
        this.#ports.armTakeTimeout();
        return;
      }
      this.#disconnected = false;
      this.#reconnectInput.reject();
    }
    this.#reconnectInput.reset();
  }
}

export { TAKE_RECEIPT_TIMEOUT_MS };
