import { MountUplink } from "@sigo/terminals/client";
import {
  decodeDownstreamRecord,
  encodeTerminalRecord,
  TerminalRecordReader,
  TERMINAL_RECORDS_RESUME_VERSION,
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

import {
  EnvironmentError,
  type EnvironmentConnection,
  type RecordsTunnel,
  type SessionLease,
  type StreamChannel,
} from "./environment/connection.ts";
import { proveDevice } from "./environment/join.ts";

// Mobile terminal data channel (ADR-0028, SIGO-294): uses the same binary records as Web over an end-to-end encrypted Relay tunnel
// directly to the local data channel on the computer. One channel and one mount per terminal screen; raw bytes go straight to native
// expo-libghostty without JSON / base64 encoding.
// Take control and RESIZE share a single take record reconciled by takeId; input and resize carry the epoch from the receipt.
// Each input and image chunk carries a sequence number and Host daemon acknowledges each chunk (SIGO-300): when rejected (e.g. stale epoch),
// bytes are not written and `InputRejected` is raised to the caller while preserving the draft.
// takeId, sequence numbers, and chunking are reconciled by `MountUplink` from `@sigo/terminals/client` (shared with Web's data channel worker).

const MOUNT_ID = 1;

/** Control state: who holds input ownership (`holder` when held elsewhere), plus the monotonic epoch assigned per mount by the server. */
export interface ChannelControl {
  owner: "none" | "self" | "other";
  holder?: ControlHolder;
  epoch: number;
  viewers: ControlHolder[];
}

export type ChannelEvent =
  | ({ kind: "control" } & ChannelControl)
  | ({ kind: "resume_started"; snapshot: boolean } & TerminalResumeCursor)
  | { kind: "resize"; cols: number; rows: number }
  | { kind: "data"; data: Uint8Array };

/** Take control failed: `conflict` means another device just took control (epoch changed); `unavailable` means the terminal or core cannot take right now. */
export class TakeRefused extends Error {
  readonly result: "conflict" | "unavailable";
  constructor(result: "conflict" | "unavailable") {
    super(`Terminal take ${result}.`);
    this.result = result;
  }
}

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
  return record.owner === "other"
    ? { owner: "other", holder: record.holder, epoch, viewers }
    : { owner: record.owner, epoch, viewers };
}

function unmountedError(reason: Extract<DownstreamRecord, { kind: "unmounted" }>["reason"]) {
  if (reason === "terminal_unavailable" || reason === "terminal_ended")
    return new EnvironmentError(404);
  if (reason === "denied") return new EnvironmentError(403);
  return new EnvironmentError(503);
}

/**
 * Open a streaming tunnel (the terminal records channel by default) with an observe proof-of-possession. When there is no AccessSession (first open, cold start, or expired session),
 * the challenge returns 401 or Host daemon cannot reach the local data channel, so join the environment and retry once;
 * genuine rejections like revocation throw 401 / `AccessRefused` during join.
 * Challenge retrieval and tunnel opening share the same session lease (bound to the issuing session) so concurrent joins on cold start do not invalidate the proof.
 */
export async function openObserveTunnel(
  environment: EnvironmentConnection,
  signal: AbortSignal,
  channel: StreamChannel = "terminal",
) {
  const device = await environment.device();
  if (!device) throw new EnvironmentError(401);
  const attempt = async (lease: SessionLease): Promise<RecordsTunnel | number> => {
    const open = lease.openRecords;
    if (!open) throw new EnvironmentError(501);
    try {
      const proof = await proveDevice(lease.post, device, "observe", signal);
      const tunnel = await open(JSON.stringify(proof), signal, channel);
      if (tunnel.head.status === 200) return tunnel;
      tunnel.close();
      return tunnel.head.status;
    } catch (error) {
      if (error instanceof EnvironmentError && error.status === 401) return 401;
      throw error;
    }
  };
  const first = environment.lease();
  const opened = await attempt(first);
  if (typeof opened !== "number") return opened;
  await environment.join(signal, first);
  const retried = await attempt(environment.lease());
  if (typeof retried !== "number") return retried;
  throw new EnvironmentError(retried);
}

export async function openTerminalChannel(
  environment: EnvironmentConnection,
  reference: TerminalReference,
  visible: boolean,
  signal: AbortSignal,
  cursor?: TerminalResumeCursor,
): Promise<TerminalChannel> {
  const tunnel = await openObserveTunnel(environment, signal);
  const reader = new TerminalRecordReader(decodeDownstreamRecord);
  const body = tunnel.body[Symbol.asyncIterator]();
  let closed = false;
  let nextPasteId = 1;
  /** Single write (input or one image): chunks acknowledged individually; input resolves after the last chunk is written, image awaits paste result. */
  interface Sending {
    pending: Deferred<void>;
    remaining: number;
  }
  const uplink = new MountUplink<Sending>(MOUNT_ID);
  const takes = new Map<number, Deferred<ChannelControl>>();
  const pastes = new Map<number, Deferred<PasteResult>>();

  function close() {
    if (closed) return;
    closed = true;
    tunnel.close();
    for (const pending of [
      ...takes.values(),
      ...pastes.values(),
      ...uplink.takeInflight().map((sending) => sending.pending),
    ])
      pending.reject(new ChannelClosed());
    takes.clear();
    pastes.clear();
  }

  function sending(records: UpstreamRecord[], token: Sending) {
    token.remaining = records.length;
    return send(...records);
  }
  signal.addEventListener("abort", close, { once: true });

  function send(...records: UpstreamRecord[]) {
    if (closed) return Promise.reject(new ChannelClosed());
    const parts = records.map(encodeTerminalRecord);
    const message = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
    let offset = 0;
    for (const part of parts) {
      message.set(part, offset);
      offset += part.length;
    }
    return tunnel.send(message).catch((error: unknown) => {
      close();
      throw error;
    });
  }

  /** Read the next batch of records from the tunnel on demand; returns undefined when the tunnel ends. */
  const buffered: DownstreamRecord[] = [];
  async function nextRecord(): Promise<DownstreamRecord | undefined> {
    while (!buffered.length) {
      const chunk = await body.next();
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
    await send({
      kind: "mount",
      mountId: MOUNT_ID,
      visible,
      reference,
      ...(hello.version >= TERMINAL_RECORDS_RESUME_VERSION && { resume: cursor ? { cursor } : {} }),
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
          case "control": {
            const control = controlOf(record);
            const answer = uplink.control(record);
            const pending = answer && takes.get(answer.takeId);
            if (answer && pending) {
              takes.delete(answer.takeId);
              if (answer.take === "taken") pending.resolve(control);
              else pending.reject(new TakeRefused(answer.take));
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
      const record = uplink.take(grid);
      const pending = deferred<ChannelControl>();
      if (record.kind === "take") takes.set(record.takeId, pending);
      await send(resume ? { ...record, resume } : record);
      return pending.promise;
    },
    async input(epoch, bytes) {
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
      return send({ kind: "resize", mountId: MOUNT_ID, epoch, cols: grid.cols, rows: grid.rows });
    },
    setVisible(next) {
      if (!closed)
        send({ kind: "visibility", mountId: MOUNT_ID, visible: next }).catch(() => undefined);
    },
    async pasteImage(epoch, image, pasteSignal) {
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
        for (const record of records) {
          pasteSignal.throwIfAborted();
          await send(record);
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
