import { Deflate } from "fflate";

import type { Bytes } from "./bytes.ts";

const COMPRESSION_QUANTUM = 64 * 1024;

/** Prepare a single DEFLATE message without monopolizing the carrier's scheduler. */
export async function compressMessage(source: Bytes, active: () => boolean): Promise<Bytes> {
  const output = new Uint8Array(source.length);
  let size = 0;
  const deflate = new Deflate((chunk) => {
    if (size + chunk.length < output.length) output.set(chunk, size);
    size += chunk.length;
  });
  for (let offset = 0; offset < source.length; offset += COMPRESSION_QUANTUM) {
    if (!active()) return source;
    const end = Math.min(offset + COMPRESSION_QUANTUM, source.length);
    deflate.push(source.subarray(offset, end), end === source.length);
    if (size >= source.length) return source;
    if (end < source.length) await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return output.subarray(0, size);
}
