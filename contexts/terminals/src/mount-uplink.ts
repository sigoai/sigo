// Uplink reconciliation for a single mount (ADR-0016 rev, ADR-0028, SIGO-300): shared by the web data-channel worker and mobile terminal screen.
//
// - Take control reconciles by client-assigned takeId: only the latest take reply decides whether queued inputs stay or drop; earlier replies only update control state.
// - Epoch is assigned monotonically per mount by Host daemon and travels with every control record; input and image records carry the current epoch by default.
// - Input is chunked at <=64 KiB and images at <=32 KiB, each with a monotonic sequence number (same sequence space), receipted per chunk by Host daemon;
//   receipts resolve back to the caller-provided token (input, image, or a single write) by sequence number.
// - Program query replies (SIGO-353, kitty graphics only) share the input sequence space and are receipted, but are never chunked or replayed:
//   an answer is meaningful only to the query it followed, so a rejected reply is dropped by the caller.
// Produces records only without sending: transport, queueing, and retry policy stay with the caller.
import {
  MAX_TERMINAL_INPUT_CHUNK_BYTES,
  MAX_TERMINAL_REPLY_BYTES,
  type ControlRecord,
  type InputRejection,
  type InputReceipt,
  type TakeResult,
  type TerminalGrid,
  type UpstreamRecord,
} from "./contract.ts";
import { TERMINAL_IMAGE_CHUNK_BYTES, type TerminalImageType } from "./image-paste-contract.ts";

export interface UplinkImage {
  readonly pasteId: number;
  readonly type: TerminalImageType;
  readonly data: Uint8Array;
  readonly bracketed: boolean;
}

/** Reply for a take request: when `latest` is false, this take was superseded by a newer one. */
export interface TakeAnswer {
  takeId: number;
  take: Exclude<TakeResult, "none">;
  latest: boolean;
}

export type UplinkReceipt<T> =
  | { token: T; result: "accepted" }
  | { token: T; result: "rejected"; reason: InputRejection };

export class MountUplink<T> {
  readonly mountId: number;
  #epoch = 0;
  #nextTakeId = 1;
  #nextSeq = 1;
  /** In-flight take requests awaiting a reply. */
  readonly #takes = new Set<number>();
  #latestTake: number | undefined;
  /** In-flight chunks awaiting a receipt: seq -> token, in send order. */
  readonly #inflight = new Map<number, T>();

  constructor(mountId: number) {
    this.mountId = mountId;
  }

  /** Epoch from the most recent control record. */
  get epoch(): number {
    return this.#epoch;
  }

  /** Latest in-flight take request awaiting a reply. */
  get pendingTake(): number | undefined {
    return this.#latestTake;
  }

  /** Combine take control and RESIZE into one record; assigns per-mount `takeId` sequentially if omitted. */
  take(
    grid: TerminalGrid,
    takeId: number = this.#nextTakeId++,
  ): Extract<UpstreamRecord, { kind: "take" }> {
    this.#takes.add(takeId);
    this.#latestTake = takeId;
    return { kind: "take", mountId: this.mountId, takeId, cols: grid.cols, rows: grid.rows };
  }

  /** Stop waiting for in-flight take requests (timeout, unmounted): later replies only update control state. */
  abandonTake(): void {
    this.#takes.clear();
    this.#latestTake = undefined;
  }

  /** Apply a control record: update epoch; returns a result if it answers an in-flight take request. */
  control(record: ControlRecord): TakeAnswer | undefined {
    this.#epoch = record.epoch;
    if (record.takeId === 0 || record.take === "none" || !this.#takes.delete(record.takeId))
      return undefined;
    const latest = record.takeId === this.#latestTake;
    if (latest) this.abandonTake();
    return { takeId: record.takeId, take: record.take, latest };
  }

  /** Chunk input into input records; register each chunk under `token` for receipt tracking. */
  input(data: Uint8Array, token: T, epoch: number = this.#epoch): UpstreamRecord[] {
    const records: UpstreamRecord[] = [];
    for (let offset = 0; offset < data.byteLength; offset += MAX_TERMINAL_INPUT_CHUNK_BYTES) {
      const chunk = data.subarray(offset, offset + MAX_TERMINAL_INPUT_CHUNK_BYTES);
      const seq = this.#track(token);
      records.push({ kind: "input", mountId: this.mountId, epoch, seq, data: chunk });
    }
    return records;
  }

  /**
   * One reply record for a program query answer (SIGO-353), tracked under `token` for its receipt. Returns undefined for an empty or oversized
   * answer (kitty answers fit in 1 KiB; anything larger is not a kitty answer and is not sent).
   */
  reply(data: Uint8Array, token: T, epoch: number = this.#epoch): UpstreamRecord | undefined {
    if (data.byteLength === 0 || data.byteLength > MAX_TERMINAL_REPLY_BYTES) return undefined;
    return { kind: "reply", mountId: this.mountId, epoch, seq: this.#track(token), data };
  }

  /** Chunk image into image records (final chunk carries bracketed paste flag); register each chunk under `token` for receipt tracking. */
  image(image: UplinkImage, token: T, epoch: number = this.#epoch): UpstreamRecord[] {
    const { data } = image;
    const records: UpstreamRecord[] = [];
    for (let offset = 0; offset < data.byteLength; offset += TERMINAL_IMAGE_CHUNK_BYTES) {
      const chunk = data.subarray(offset, offset + TERMINAL_IMAGE_CHUNK_BYTES);
      records.push({
        kind: "image",
        mountId: this.mountId,
        pasteId: image.pasteId,
        epoch,
        seq: this.#track(token),
        imageType: image.type,
        total: data.byteLength,
        offset,
        last: offset + chunk.byteLength === data.byteLength,
        bracketed: image.bracketed,
        data: chunk,
      });
    }
    return records;
  }

  /** Resolve a receipt to its corresponding send; returns undefined if already taken or unknown seq. */
  receipt(record: InputReceipt): UplinkReceipt<T> | undefined {
    const token = this.#inflight.get(record.seq);
    if (token === undefined) return undefined;
    this.#inflight.delete(record.seq);
    return record.result === "accepted"
      ? { token, result: "accepted" }
      : { token, result: "rejected", reason: record.reason };
  }

  /**
   * Reclaim in-flight sends (starting from `from`, or all if omitted) in send order with each token appearing once; their subsequent receipts are ignored.
   * Any send issued after a rejected one in the same epoch will also be rejected, so callers use this to resend or fail them together.
   */
  takeInflight(from = 0): T[] {
    const tokens: T[] = [];
    for (const [seq, token] of this.#inflight) {
      if (seq < from) continue;
      this.#inflight.delete(seq);
      if (!tokens.includes(token)) tokens.push(token);
    }
    return tokens;
  }

  /** Stop waiting for receipts of remaining chunks for this send (already treated as unsent overall). */
  forget(token: T): void {
    for (const [seq, item] of this.#inflight) if (item === token) this.#inflight.delete(seq);
  }

  #track(token: T): number {
    const seq = this.#nextSeq++;
    this.#inflight.set(seq, token);
    return seq;
  }
}
