import { EnvironmentUpdateRequired } from "@sigo/environment/client";
import { untilAborted } from "@sigo/relay/channel-client";
import { MountUplink } from "@sigo/terminals/client";
import {
  createClientInstanceId,
  decodeDownstreamRecord,
  encodeTerminalRecord,
  TerminalRecordReader,
  TERMINAL_RECORDS_VERSION,
  type ChannelEndReason,
  type ControlHolder,
  type ControlRecord,
  type DownstreamRecord,
  type InputRejection,
  type PasteResult,
  type TerminalGrid,
  type TerminalImageType,
  type TerminalReference,
  type TerminalResumeCursor,
  type UpstreamRecord,
} from "@sigo/terminals/contract";

import { EnvironmentError, type EnvironmentConnection } from "./environment/connection.ts";

// Mobile terminal data channel (ADR-0028, SIGO-294): uses the same binary records as Web over an end-to-end encrypted Relay tunnel
// directly to the local data channel on the computer. One channel and one mount per terminal screen; raw bytes go straight to native
// expo-libghostty without JSON / base64 encoding.
// Take control and RESIZE share a single take record reconciled by takeId; input and resize carry the epoch from the receipt.
// Each input and image chunk carries a sequence number and Host daemon acknowledges each chunk (SIGO-300): when rejected (e.g. stale epoch),
// bytes are not written and `InputRejected` is raised to the caller while preserving the draft.
// takeId, sequence numbers, and chunking are reconciled by `MountUplink` from `@sigo/terminals/client` (shared with Web's data channel worker).

const MOUNT_ID = 1;
/** This app process: a reopened channel resumes control only as the client that held it (ADR-0095). */
const clientInstance = createClientInstanceId();

/** Control state: who holds input ownership (`holder` when held elsewhere), plus the monotonic epoch assigned per mount by the server. */
export interface ChannelControl {
  owner: "none" | "self" | "other";
  holder?: ControlHolder;
  epoch: number;
  /** The PTY's actual grid: always on a granted take, and when this holder's PTY moved without it asking (ADR-0095). */
  grid?: TerminalGrid;
  viewers: ControlHolder[];
}

export type ChannelEvent =
  | ({ kind: "control" } & ChannelControl)
  | ({ kind: "resume_started"; snapshot: boolean } & TerminalResumeCursor)
  | { kind: "resize"; cols: number; rows: number }
  /** The PTY has a size that something else gave it after this holder's last `resize`, or this holder's size again. */
  | { kind: "moved"; cols: number; rows: number }
  | { kind: "data"; data: Uint8Array };

/** Take control failed: `conflict` means another device just took control (epoch changed); `unavailable` means the terminal or core cannot take right now. */
export class TakeRefused extends Error {
  readonly result: "conflict" | "unavailable";
  constructor(result: "conflict" | "unavailable") {
    super(`Terminal take ${result}.`);
    this.result = result;
  }
}

/** The stream takes one message for each round trip, so image records travel together; Web keeps as many in flight (ADR-0027). */
const IMAGE_RECORDS_PER_MESSAGE = 4;

/** Input or image chunk rejected by Host daemon; bytes were not written to the terminal (SIGO-300). */
export class InputRejected extends Error {
  readonly reason: InputRejection;
  constructor(reason: InputRejection) {
    super(`Terminal input rejected: ${reason}.`);
    this.reason = reason;
  }
}

/** Channel has ended (terminal screen closed, tunnel disconnected, or Host daemon closed the channel). */
export class ChannelClosed extends Error {
  constructor() {
    super("Terminal channel closed.");
  }
}

export interface TerminalImage {
  type: TerminalImageType;
  data: Uint8Array;
  bracketed: boolean;
}

export interface TerminalChannel {
  /** Yields control, resize, and terminal byte events in order; returns when the channel ends normally, or throws `EnvironmentError` on terminal failure. Single-read only. */
  readonly events: AsyncGenerator<ChannelEvent, ChannelEndReason | undefined>;
  /** Take control with `grid`: resolves with the new control state when the receipt arrives, or rejects with `TakeRefused` on conflict/unavailable. */
  take(grid: TerminalGrid, resume?: true): Promise<ChannelControl>;
  /**
   * Write bytes with `epoch` (chunked to the per-record limit and sent together). Pass an array of chunks to choose the record boundaries
   * yourself (each chunk no larger than the per-record limit becomes exactly one record). Resolves only when all chunks are written to the terminal;
   * rejects with `InputRejected` if any chunk is rejected (earlier chunks may have been written), or `ChannelClosed` if the channel closes first (bytes may or may not have arrived).
   */
  input(epoch: number, bytes: Uint8Array | readonly Uint8Array[]): Promise<void>;
  /** Resize while holding input ownership. */
  resize(epoch: number, grid: TerminalGrid): Promise<void>;
  /** Terminal screen visibility (not visible when backgrounded or overlaid by home; Host daemon prevents taking control from hidden mounts). */
  setVisible(visible: boolean): void;
  /** Paste an image with `epoch`: sends chunks and waits for Host daemon's result; sends cancel when `signal` aborts. */
  pasteImage(epoch: number, image: TerminalImage, signal: AbortSignal): Promise<PasteResult>;
  close(): void;
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(reason: unknown): void;
}

/** Deferred receipt promise; ignoring rejection avoids unhandled rejections when no one is awaiting (send failed or channel closed). */
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  promise.catch(() => undefined);
  return { promise, resolve, reject };
}

function controlOf(record: ControlRecord): ChannelControl {
  const { epoch, viewers } = record;
  const state = { epoch, viewers, ...(record.grid && { grid: record.grid }) };
  return record.owner === "other"
    ? { owner: "other", holder: record.holder, ...state }
    : { owner: record.owner, ...state };
}

function unmountedError(reason: Extract<DownstreamRecord, { kind: "unmounted" }>["reason"]) {
  if (reason === "terminal_unavailable" || reason === "terminal_ended")
    return new EnvironmentError(404);
  if (reason === "denied") return new EnvironmentError(403);
  return new EnvironmentError(503);
}

/** Open a records stream on the existing Computer channel. */
export async function openObserveTunnel(environment: EnvironmentConnection, signal: AbortSignal) {
  const records = await environment.openRecords(signal);
  if (records.head.status === 200) return records;
  records.close();
  throw new EnvironmentError(records.head.status);
}

export async function openTerminalChannel(
  environment: EnvironmentConnection,
  reference: TerminalReference,
  /** What this screen measured. It takes no control (ADR-0095). */
  grid: TerminalGrid,
  visible: boolean,
  signal: AbortSignal,
  cursor?: TerminalResumeCursor,
): Promise<TerminalChannel> {
  const tunnel = await openObserveTunnel(environment, signal);
  const reader = new TerminalRecordReader(decodeDownstreamRecord);
  const body = tunnel.body[Symbol.asyncIterator]();
  const lifetime = new AbortController();
  let nextPasteId = 1;
  /** Single write (input or one image): chunks acknowledged individually; input resolves after the last chunk is written, image awaits paste result. */
  interface Sending {
    pending: Deferred<void>;
    remaining: number;
  }
  const uplink = new MountUplink<Sending>(MOUNT_ID);
  const takes = new Map<number, Deferred<ChannelControl>>();
  /** Resizes sent since the last take. */
  let resizes = 0;
  const pastes = new Map<number, Deferred<PasteResult>>();

  function close() {
    if (lifetime.signal.aborted) return;
    const reason = new ChannelClosed();
    lifetime.abort(reason);
    signal.removeEventListener("abort", close);
    uplink.abandonTake();
    for (const pending of [
      ...takes.values(),
      ...pastes.values(),
      ...uplink.takeInflight().map((sending) => sending.pending),
    ])
      pending.reject(reason);
    takes.clear();
    pastes.clear();
    tunnel.close();
  }

  function sending(records: UpstreamRecord[], token: Sending) {
    token.remaining = records.length;
    return send(...records);
  }
  if (signal.aborted) {
    close();
    signal.throwIfAborted();
  }
  signal.addEventListener("abort", close, { once: true });

  async function send(...records: UpstreamRecord[]) {
    lifetime.signal.throwIfAborted();
    try {
      const parts = records.map(encodeTerminalRecord);
      const message = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
      let offset = 0;
      for (const part of parts) {
        message.set(part, offset);
        offset += part.length;
      }
      // A disconnected write can still be waiting for transport capacity.
      await untilAborted(tunnel.send(message), lifetime.signal);
    } catch (error) {
      close();
      throw error;
    }
  }

  /** Read the next batch of records from the tunnel on demand; returns undefined when the tunnel ends. */
  const buffered: DownstreamRecord[] = [];
  async function nextRecord(): Promise<DownstreamRecord | undefined> {
    while (!buffered.length) {
      const chunk = await untilAborted(body.next(), lifetime.signal).catch((error: unknown) => {
        if (!lifetime.signal.aborted) throw error;
        return undefined;
      });
      if (!chunk) return undefined;
      if (chunk.done) {
        reader.finish();
        return undefined;
      }
      buffered.push(...reader.push(chunk.value));
    }
    return buffered.shift();
  }

  try {
    const hello = await nextRecord();
    if (hello?.kind !== "hello") throw new ChannelClosed();
    // The Environment hello stops a mismatched computer first; this keeps a stray one from being misread.
    if (hello.version !== TERMINAL_RECORDS_VERSION)
      throw new EnvironmentUpdateRequired(
        hello.version < TERMINAL_RECORDS_VERSION ? "update_daemon" : "update_client",
      );
    await send({
      kind: "mount",
      mountId: MOUNT_ID,
      clientInstance,
      visible,
      reference,
      grid,
      resume: cursor ? { cursor } : {},
    });
  } catch (error) {
    close();
    throw error;
  }

  async function* events(): AsyncGenerator<ChannelEvent, ChannelEndReason | undefined> {
    try {
      for (;;) {
        const record = await nextRecord();
        if (!record) return undefined;
        switch (record.kind) {
          case "end":
            return record.reason;
          case "hello":
          case "mounted":
            break;
          case "resume_started":
            yield record;
            break;
          case "unmounted":
            throw unmountedError(record.reason);
          case "output":
            yield { kind: "data", data: record.data };
            break;
          case "size":
            yield { kind: "resize", cols: record.cols, rows: record.rows };
            break;
          case "moved":
            // A resize or take on its way replaces the size that this record is about.
            if (record.seq === resizes && !takes.size)
              yield { kind: "moved", cols: record.cols, rows: record.rows };
            break;
          case "control": {
            const control = controlOf(record);
            const answer = uplink.control(record);
            const pending = answer && takes.get(answer.takeId);
            if (answer && pending) {
              takes.delete(answer.takeId);
              if (answer.take === "taken") pending.resolve(control);
              else pending.reject(new TakeRefused(answer.take));
              // MountUplink retires earlier take IDs once the newest one is answered.
              // Their late control records can still update presence, but cannot settle a take.
              if (answer.latest) {
                for (const earlier of takes.values())
                  earlier.reject(new TakeRefused("unavailable"));
                takes.clear();
              }
            }
            yield { kind: "control", ...control };
            break;
          }
          case "input_receipt": {
            const answer = uplink.receipt(record);
            if (!answer) break;
            if (answer.result === "rejected") {
              uplink.forget(answer.token);
              answer.token.pending.reject(new InputRejected(answer.reason));
              break;
            }
            answer.token.remaining -= 1;
            if (!answer.token.remaining) answer.token.pending.resolve();
            break;
          }
          case "paste": {
            const pending = pastes.get(record.pasteId);
            pastes.delete(record.pasteId);
            pending?.resolve(record.result);
            break;
          }
        }
      }
    } finally {
      close();
    }
  }

  return {
    events: events(),
    async take(grid, resume) {
      if (lifetime.signal.aborted) throw new ChannelClosed();
      const record = uplink.take(grid);
      const pending = deferred<ChannelControl>();
      if (record.kind === "take") takes.set(record.takeId, pending);
      resizes = 0;
      await send(resume ? { ...record, resume } : record);
      return pending.promise;
    },
    async input(epoch, bytes) {
      if (lifetime.signal.aborted) throw new ChannelClosed();
      const chunks = bytes instanceof Uint8Array ? [bytes] : bytes;
      if (!chunks.some((chunk) => chunk.length)) return;
      const input: Sending = { pending: deferred<void>(), remaining: 0 };
      await sending(
        chunks.flatMap((chunk) => uplink.input(chunk, input, epoch)),
        input,
      );
      return input.pending.promise;
    },
    resize(epoch, grid) {
      resizes += 1;
      return send({
        kind: "resize",
        mountId: MOUNT_ID,
        epoch,
        seq: resizes,
        cols: grid.cols,
        rows: grid.rows,
      });
    },
    setVisible(next) {
      if (!lifetime.signal.aborted)
        send({ kind: "visibility", mountId: MOUNT_ID, visible: next }).catch(() => undefined);
    },
    async pasteImage(epoch, image, pasteSignal) {
      if (lifetime.signal.aborted) throw new ChannelClosed();
      pasteSignal.throwIfAborted();
      const pasteId = nextPasteId++;
      const pending = deferred<PasteResult>();
      pastes.set(pasteId, pending);
      const cancel = () => {
        if (!pastes.delete(pasteId)) return;
        pending.reject(pasteSignal.reason);
        send({ kind: "paste_cancel", mountId: MOUNT_ID, pasteId }).catch(() => undefined);
      };
      pasteSignal.addEventListener("abort", cancel, { once: true });
      // Reject with InputRejected when a chunk is rejected (stale epoch, no input ownership) without waiting for the paste result.
      const chunks: Sending = { pending: deferred<void>(), remaining: 0 };
      chunks.pending.promise.catch((error: unknown) => pending.reject(error));
      try {
        const records = uplink.image({ ...image, pasteId }, chunks, epoch);
        chunks.remaining = records.length;
        for (let sent = 0; sent < records.length; sent += IMAGE_RECORDS_PER_MESSAGE) {
          pasteSignal.throwIfAborted();
          await untilAborted(
            send(...records.slice(sent, sent + IMAGE_RECORDS_PER_MESSAGE)),
            pasteSignal,
          );
        }
        return await pending.promise;
      } finally {
        uplink.forget(chunks);
        pasteSignal.removeEventListener("abort", cancel);
        pastes.delete(pasteId);
      }
    },
    close,
  };
}
