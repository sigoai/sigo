import { EventEmitter, once } from "node:events";

import {
  decodeDownstreamRecord,
  TerminalRecordReader,
  type ControlRecord,
  type DownstreamRecord,
} from "#test-fixtures/terminals-contract";

export const recordBytes = 4096;
export const recordCount = (50 * 1024 * 1024) / recordBytes;
export const loadSeconds = 20;
export type OutputPhase = "B" | "L";

interface Output {
  beganAt?: number;
  endedAt?: number;
  records: Set<number>;
  paints: number;
  resizes: number;
}

function outputState(): Output {
  return { records: new Set(), paints: 0, resizes: 0 };
}

// Max record length is 4096 bytes. Keep the unmatched tail to recognize cross-frame records, echoes, and redraw prefixes.
const token = new RegExp(
  String.raw`@([BL])([0-9]{5}):~{${recordBytes - 10}}\r\n|@(BEGIN|END):([BL]):|@E([0-9]{6}):([IL]):e\r\n|\x18\x1b\[!p`,
  "g",
);

export class ProbeStream {
  firstFrameAt?: number;
  control?: ControlRecord;
  /** Take-control receipts: control records keyed by takeId. */
  readonly takes = new Map<number, ControlRecord>();
  readonly mountId: number;
  readonly echoes = new Map<number, { at: number; loaded: boolean }>();
  readonly output = { B: outputState(), L: outputState() };
  readonly #updates = new EventEmitter();
  #pending = "";
  #phase: Output | undefined;
  #closed?: { error: unknown };
  readonly done: Promise<void>;

  /** `chunks` are downstream bytes from the records channel (not record-aligned); only inspects `mountId`. */
  constructor(chunks: AsyncIterable<Uint8Array>, mountId: number) {
    this.mountId = mountId;
    this.done = this.#consume(chunks).then(
      () => this.#finish(new Error("终端画面流已结束。")),
      (error: unknown) => this.#finish(error),
    );
  }

  async wait<T>(read: () => T | undefined, signal: AbortSignal): Promise<T> {
    while (true) {
      const value = read();
      if (value !== undefined) return value;
      if (this.#closed) throw this.#closed.error;
      await once(this.#updates, "update", { signal });
    }
  }

  async #consume(chunks: AsyncIterable<Uint8Array>) {
    const reader = new TerminalRecordReader<DownstreamRecord>(decodeDownstreamRecord);
    for await (const chunk of chunks) {
      const at = performance.now();
      for (const record of reader.push(chunk)) this.#record(record, at);
      this.#updates.emit("update");
    }
    reader.finish();
  }

  #record(record: DownstreamRecord, at: number) {
    if (record.kind === "end") throw new Error(`数据通道结束：${record.reason}。`);
    if (!("mountId" in record) || record.mountId !== this.mountId) return;
    if (record.kind === "output") {
      this.firstFrameAt ??= at;
      this.#read(Buffer.from(record.data).toString("latin1"), at);
    } else if (record.kind === "control") {
      this.control = record;
      if (record.takeId) this.takes.set(record.takeId, record);
    } else if (record.kind === "size" && this.#phase) {
      this.#phase.resizes++;
    } else if (record.kind === "unmounted") {
      throw new Error(`终端挂载结束：${record.reason}。`);
    }
  }

  #read(chunk: string, at: number) {
    const text = this.#pending + chunk;
    let end = 0;
    for (const match of text.matchAll(token)) {
      end = match.index + match[0].length;
      const [, block, index, boundary, phase, echo, loaded] = match;
      if (block === "B" || block === "L") {
        const id = Number(index);
        if (id < recordCount && this.#phase === this.output[block]) this.#phase.records.add(id);
      } else if (phase === "B" || phase === "L") {
        const output = this.output[phase];
        if (boundary === "BEGIN" && output.beganAt === undefined) {
          output.beganAt = at;
          this.#phase = output;
        } else if (boundary === "END" && output.endedAt === undefined) {
          output.endedAt = at;
          this.#phase = undefined;
        }
      } else if (echo !== undefined && !this.echoes.has(Number(echo))) {
        this.echoes.set(Number(echo), { at, loaded: loaded === "L" });
      } else if (match[0] === "\x18\x1b[!p" && this.#phase) {
        this.#phase.paints++;
      }
    }
    this.#pending = text.slice(Math.max(end, text.length - recordBytes + 1));
  }

  #finish(error: unknown) {
    this.#closed = { error };
    this.#updates.emit("update");
  }
}
