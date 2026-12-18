import type { Message } from "@bufbuild/protobuf";

import { decodeProto, encodeProto } from "./codec.ts";
import { DaemonRpcError } from "./errors.ts";
import {
  OpenHeaderSchema,
  StatusCode,
  TrailerSchema,
  type OpenHeader,
  type Trailer,
} from "./gen/index.ts";
import type { MessageInit, ProtoMessageSchema } from "./schema-types.ts";

export const FRAME_MESSAGE = 0x00;
export const FRAME_TRAILER = 0x01;

/** Raw binary revision-7 terminal records method name matching `crates/sigo-protocol/src/lib.rs`. */
export const METHOD_TERMINAL_RECORDS = "/sigo.terminals.v1.TerminalService/Records";

export function encodeOpenHeader(init: MessageInit<OpenHeader>): Uint8Array<ArrayBuffer> {
  return encodeProto(OpenHeaderSchema, init);
}

export function decodeOpenHeader(bytes: Uint8Array | undefined): OpenHeader {
  if (!bytes || bytes.byteLength === 0) {
    throw new DaemonRpcError(StatusCode.INVALID_ARGUMENT, "", "Missing RPC OpenHeader metadata.");
  }
  const header = decodeProto(OpenHeaderSchema, bytes);
  if (!header.method) {
    throw new DaemonRpcError(StatusCode.INVALID_ARGUMENT, "", "Empty RPC method in OpenHeader.");
  }
  return header;
}

export function encodeMessageFrame<T extends Message>(
  schema: ProtoMessageSchema<T>,
  init: MessageInit<T> | T,
): Uint8Array<ArrayBuffer> {
  const payload = encodeProto(schema, init);
  const frame = new Uint8Array(1 + payload.byteLength);
  frame[0] = FRAME_MESSAGE;
  frame.set(payload, 1);
  return frame;
}

export function encodeTrailerFrame(init: MessageInit<Trailer>): Uint8Array<ArrayBuffer> {
  const payload = encodeProto(TrailerSchema, init);
  const frame = new Uint8Array(1 + payload.byteLength);
  frame[0] = FRAME_TRAILER;
  frame.set(payload, 1);
  return frame;
}

export type DecodedResponseFrame<T extends Message> =
  | { readonly kind: "message"; readonly value: T }
  | { readonly kind: "trailer"; readonly trailer: Trailer };

export function decodeResponseFrame<T extends Message>(
  schema: ProtoMessageSchema<T>,
  frame: Uint8Array,
): DecodedResponseFrame<T> {
  if (frame.byteLength === 0) {
    throw new DaemonRpcError(StatusCode.INTERNAL, "", "Received empty RPC response frame.");
  }
  const tag = frame[0];
  const payload = frame.subarray(1);
  if (tag === FRAME_MESSAGE) {
    return { kind: "message", value: decodeProto(schema, payload) };
  }
  if (tag === FRAME_TRAILER) {
    return { kind: "trailer", trailer: decodeProto(TrailerSchema, payload) };
  }
  throw new DaemonRpcError(
    StatusCode.INTERNAL,
    "",
    `Unknown RPC response frame tag: 0x${(tag ?? 0).toString(16)}.`,
  );
}
