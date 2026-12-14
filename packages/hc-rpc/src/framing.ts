import type { Socket } from "node:net";

import { z } from "zod";

import { CoreProtocolError, CoreRpcError } from "./errors.ts";

export const MAX_MESSAGE_BYTES: number = 4 * 1024 * 1024;
export const HEADER_BYTES: number = 9;

export const FRAME_KIND = {
  DATA: 0,
  CREDIT: 1,
  CLOSE: 2,
  RESIZE: 3,
  FOCUS: 4,
  /**
   * Viewer display facts as JSON (`{"cell":[w,h],"fg":"#rrggbb","bg":"#rrggbb","cursor":"#rrggbb"}`, every field optional, merged by core):
   * core answers pixel-size (SIGO-353) and color queries (OSC 10/11/12, CSI ? 996 n) from the lease holder's facts.
   */
  FACTS: 5,
  /** Terminal-generated answers to program queries; not counted as human activity. Use only when attach reported `automatic_input`. */
  AUTOMATIC_INPUT: 6,
  SIZE_CONTROL: 7,
} as const;

export type FrameKind = (typeof FRAME_KIND)[keyof typeof FRAME_KIND];

export interface CoreFrame {
  channel: number;
  kind: number;
  data: Buffer;
}

export function encodeFrame(channel: number, kind: number, data: Buffer): Buffer {
  const message = Buffer.allocUnsafe(HEADER_BYTES + data.length);
  message.writeUInt32LE(channel);
  message.writeUInt8(kind, 4);
  message.writeUInt32LE(data.length, 5);
  data.copy(message, HEADER_BYTES);
  return message;
}

/**
 * Splits byte stream on framed event channels into line-delimited messages: hc writes newline-delimited JSON on event channels,
 * coalescing multiple items into one frame during bursts or splitting one item across frames under byte-credit limits,
 * so frame boundaries are not message boundaries (only control channel 0 is one message per frame).
 */
export class JsonLines {
  #rest: Buffer = Buffer.alloc(0);

  /** Push the next frame and return completed lines (without newlines, skipping blank lines); incomplete trailing bytes stay buffered for the next frame. */
  push(chunk: Buffer): Buffer[] {
    const data = this.#rest.length > 0 ? Buffer.concat([this.#rest, chunk]) : chunk;
    const lines: Buffer[] = [];
    let start = 0;
    for (let newline = data.indexOf(10); newline >= 0; newline = data.indexOf(10, start)) {
      const line = data.subarray(start, newline);
      if (line.length > MAX_MESSAGE_BYTES) throw new CoreProtocolError("Core line exceeds limit.");
      if (line.some((byte) => byte !== 32 && byte !== 9 && byte !== 13)) lines.push(line);
      start = newline + 1;
    }
    this.#rest = data.subarray(start);
    if (this.#rest.length > MAX_MESSAGE_BYTES)
      throw new CoreProtocolError("Core line exceeds limit.");
    return lines;
  }
}

export function encodeJsonRpcRequest(id: number, method: string, params: object): string {
  return JSON.stringify({ jsonrpc: "2.0", id, method, params });
}

export interface CoreHandshakeIdentity {
  id: string;
  name: string | null;
  framed: boolean;
  sizeControl: boolean;
}

export function parseHandshakeResult(result: unknown): CoreHandshakeIdentity {
  if (
    typeof result !== "object" ||
    result === null ||
    !("generation" in result) ||
    result.generation !== 1 ||
    !("core" in result) ||
    typeof result.core !== "object" ||
    result.core === null ||
    !("id" in result.core) ||
    typeof result.core.id !== "string" ||
    !result.core.id
  ) {
    throw new CoreProtocolError("Unsupported core handshake.");
  }
  const name =
    "name" in result.core && typeof result.core.name === "string" ? result.core.name : null;
  const framed = "framed" in result && result.framed === true;
  const features = coreFeatures.safeParse("features" in result ? result.features : undefined);
  if (!features.success) throw new CoreProtocolError("Invalid core features.");
  return {
    id: result.core.id,
    name,
    framed,
    sizeControl: features.data?.includes("size_control") ?? false,
  };
}

const coreFeatures = z.array(z.string()).optional();
const sizeControlFlag = z.boolean().optional();

export function parseSizeControlFlag(value: unknown): boolean {
  const parsed = sizeControlFlag.safeParse(value);
  if (!parsed.success) throw new CoreProtocolError("Invalid core size-control reply.");
  return parsed.data === true;
}

export type JsonRpcIncoming =
  | { kind: "result"; id: number; result: unknown }
  | { kind: "error"; id: number; error: CoreRpcError }
  | { kind: "notification"; method: string; params: unknown };

/** Parse a single JSON-RPC 2.0 message on channel 0 (reply or server notification). */
export function parseJsonRpcMessage(message: Buffer): JsonRpcIncoming {
  const parsed: unknown = JSON.parse(message.toString());
  if (typeof parsed !== "object" || parsed === null) {
    throw new CoreProtocolError("Invalid core JSON-RPC message.");
  }
  if ("id" in parsed && typeof parsed.id === "number") {
    if (!("jsonrpc" in parsed) || parsed.jsonrpc !== "2.0") {
      throw new CoreProtocolError("Invalid core RPC reply.");
    }
    if ("error" in parsed) {
      const error = parsed.error;
      const data = typeof error === "object" && error && "data" in error ? error.data : undefined;
      const kind = typeof data === "object" && data && "kind" in data ? data.kind : undefined;
      const rpcCode =
        typeof error === "object" && error && "code" in error && typeof error.code === "number"
          ? error.code
          : undefined;
      const rpcMessage =
        typeof error === "object" &&
        error &&
        "message" in error &&
        typeof error.message === "string"
          ? error.message
          : undefined;
      return {
        kind: "error",
        id: parsed.id,
        error: new CoreRpcError(kind, {
          ...(rpcCode !== undefined && { rpcCode }),
          ...(rpcMessage !== undefined && { message: rpcMessage }),
        }),
      };
    }
    if (!("result" in parsed)) {
      throw new CoreProtocolError("Missing core RPC result.");
    }
    return { kind: "result", id: parsed.id, result: parsed.result };
  }
  if ("method" in parsed && typeof parsed.method === "string") {
    return {
      kind: "notification",
      method: parsed.method,
      params: "params" in parsed ? parsed.params : undefined,
    };
  }
  throw new CoreProtocolError("Invalid core JSON-RPC envelope.");
}

export function readReply(message: Buffer, id: number): unknown {
  const incoming = parseJsonRpcMessage(message);
  if (incoming.kind === "notification" || incoming.id !== id) {
    throw new CoreProtocolError("Invalid core RPC reply.");
  }
  if (incoming.kind === "error") throw incoming.error;
  return incoming.result;
}

export class CoreReader {
  readonly #chunks: AsyncIterator<Buffer>;
  #chunk: Buffer = Buffer.alloc(0);

  constructor(socket: Socket) {
    this.#chunks = socket[Symbol.asyncIterator]();
  }

  async #fill(): Promise<boolean> {
    if (!this.#chunk.length) {
      const next = await this.#chunks.next();
      if (next.done) return false;
      this.#chunk = next.value;
    }
    return true;
  }

  async #take(length: number): Promise<Buffer> {
    const buffer = Buffer.allocUnsafe(length);
    let offset = 0;
    while (offset < length) {
      if (!(await this.#fill())) throw new CoreProtocolError("Incomplete core frame.");
      const count = this.#chunk.copy(buffer, offset);
      this.#chunk = this.#chunk.subarray(count);
      offset += count;
    }
    return buffer;
  }

  async line(): Promise<Buffer> {
    const parts: Buffer[] = [];
    let length = 0;
    while (await this.#fill()) {
      const newline = this.#chunk.indexOf(10);
      const count = newline < 0 ? this.#chunk.length : newline;
      parts.push(this.#chunk.subarray(0, count));
      length += count;
      if (length > MAX_MESSAGE_BYTES) throw new CoreProtocolError("Core line exceeds limit.");
      this.#chunk = this.#chunk.subarray(count + (newline < 0 ? 0 : 1));
      if (newline >= 0) return Buffer.concat(parts, length);
    }
    throw new CoreProtocolError("Incomplete core reply.");
  }

  async frame(): Promise<CoreFrame | undefined> {
    if (!(await this.#fill())) return undefined;
    const header = await this.#take(HEADER_BYTES);
    const length = header.readUInt32LE(5);
    if (length > MAX_MESSAGE_BYTES) throw new CoreProtocolError("Core frame exceeds limit.");
    return {
      channel: header.readUInt32LE(),
      kind: header.readUInt8(4),
      data: await this.#take(length),
    };
  }
}
