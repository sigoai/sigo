import { type Bytes, concat, view } from "./bytes.ts";
import { MAX_STREAM_METADATA } from "./limits.ts";

export const OPEN = 0x10;
export const DATA = 0x11;
export const CREDIT = 0x12;
export const CLOSE = 0x13;
export const RESET = 0x14;
export const MUX_HEADER = 5;
export const DATA_START = 1;
export const DATA_END = 2;
export const DATA_COMPRESSED = 4;
export const SCHEDULING_QUANTUM: number = 16 * 1024;
export const CREDIT_WINDOW: number = 256 * 1024;
export const CREDIT_THRESHOLD: number = CREDIT_WINDOW / 2;

const PRIORITIES = [
  "control",
  "interactive-terminal",
  "metadata",
  "background-terminal",
  "bulk",
] as const;
export type StreamPriority = (typeof PRIORITIES)[number];

export interface StreamOptions {
  priority: StreamPriority;
  compressible?: boolean;
  metadata?: Bytes;
}

export function frame(type: number, id: number, payload: Bytes = new Uint8Array()): Bytes {
  const bytes = new Uint8Array(MUX_HEADER + payload.length);
  bytes[0] = type;
  view(bytes).setUint32(1, id);
  bytes.set(payload, MUX_HEADER);
  return bytes;
}

export function prioritize(priority: StreamPriority): number {
  return PRIORITIES.indexOf(priority);
}

export function encodeOpen(options: StreamOptions, frameSize: number): Bytes {
  const priority = prioritize(options.priority);
  const metadata = options.metadata ?? new Uint8Array();
  if (
    priority < 0 ||
    metadata.length > MAX_STREAM_METADATA ||
    metadata.length + 7 > frameSize ||
    (options.compressible && isTerminal(options.priority))
  ) {
    throw new Error("Invalid stream options.");
  }
  return concat(Uint8Array.of(priority, Number(options.compressible ?? false)), metadata);
}

export function decodeOpen(bytes: Bytes): StreamOptions {
  const priority = PRIORITIES[bytes[0] ?? -1];
  const flags = bytes[1] ?? -1;
  if (
    !priority ||
    flags < 0 ||
    flags > 1 ||
    bytes.length > MAX_STREAM_METADATA + 2 ||
    (flags === 1 && isTerminal(priority))
  ) {
    throw new Error("Invalid stream OPEN frame.");
  }
  return { priority, compressible: flags === 1, metadata: bytes.slice(2) };
}

function isTerminal(priority: StreamPriority) {
  return priority === "interactive-terminal" || priority === "background-terminal";
}
