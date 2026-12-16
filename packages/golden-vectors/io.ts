import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Golden vector files shared by the TypeScript implementations and the Rust rewrite (ADR-0072).
// Files are JSON. Byte strings are lowercase hex: fields documented as bytes hold a plain hex
// string, and byte arrays embedded in structured values are written as `{ "$hex": "..." }`.
// Each owning package generates its file from its own implementation and replays it in tests.
// `SIGO_GOLDEN_VECTORS=write` rewrites the committed file instead of comparing against it.

export const VECTORS_DIRECTORY: string = join(dirname(fileURLToPath(import.meta.url)), "vectors");

export function toHex(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("hex");
}

export function fromHex(hex: string): Uint8Array<ArrayBuffer> {
  if (!/^(?:[0-9a-f]{2})*$/.test(hex)) throw new Error(`Invalid hex string: ${hex.slice(0, 16)}`);
  const bytes = new Uint8Array(hex.length / 2);
  for (let index = 0; index < bytes.length; index++)
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  return bytes;
}

/** Replace every byte array in a structured value with `{ "$hex": "..." }`. */
export function encodeBytes(value: unknown): unknown {
  if (value instanceof Uint8Array) return { $hex: toHex(value) };
  if (Array.isArray(value)) return value.map(encodeBytes);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).flatMap(([key, item]) =>
        item === undefined ? [] : [[key, encodeBytes(item)]],
      ),
    );
  return value;
}

function isHexObject(value: object): value is { $hex: string } {
  const keys = Object.keys(value);
  return keys.length === 1 && keys[0] === "$hex" && "$hex" in value;
}

/** Inverse of `encodeBytes`. */
export function decodeBytes(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decodeBytes);
  if (value && typeof value === "object") {
    if (isHexObject(value) && typeof value.$hex === "string") return fromHex(value.$hex);
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, decodeBytes(item)]));
  }
  return value;
}

function vectorFile(name: string): string {
  if (!/^[a-z0-9-]+\/[a-z0-9-]+\.json$/.test(name)) throw new Error(`Invalid vector file: ${name}`);
  return join(VECTORS_DIRECTORY, name);
}

/** Read a committed vector file, for example `secure-channel/handshake.json`. */
export function readVectors(name: string): unknown {
  return JSON.parse(readFileSync(vectorFile(name), "utf8"));
}

export function writingVectors(): boolean {
  return process.env.SIGO_GOLDEN_VECTORS === "write";
}

/**
 * Return the committed vectors for `name`. In write mode, first replace the file with `generated`
 * (a JSON-compatible value, already byte-encoded) so the caller's drift check passes.
 */
export function committedVectors(name: string, generated: unknown): unknown {
  if (writingVectors())
    writeFileSync(vectorFile(name), `${JSON.stringify(generated, null, 2)}\n`, "utf8");
  return readVectors(name);
}
