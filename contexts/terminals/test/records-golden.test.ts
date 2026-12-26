import {
  committedVectors,
  decodeBytes,
  encodeBytes,
  fromHex,
  readVectors,
  toHex,
} from "@sigo/golden-vectors/io";
import { describe, expect, test } from "vitest";
import { z } from "zod";

import {
  decodeTerminalRecords,
  encodeTerminalRecord,
  encodeTerminalRecords,
  type TerminalRecord,
} from "../src/contract.ts";
import {
  ENCODE_FAILURES,
  failureCode,
  RECORDS_VECTORS,
  recordsVectors,
} from "./golden/records-vectors.ts";

const hex = z.string().regex(/^(?:[0-9a-f]{2})*$/);
const direction = z.enum(["up", "down"]);
const fileSchema = z.object({
  version: z.number().int(),
  records: z.array(
    z.object({
      name: z.string(),
      direction,
      type: z.number().int(),
      revision: z.number().int(),
      record: z.unknown(),
      bytes: hex,
    }),
  ),
  batch: z.object({ direction, bytes: hex, count: z.number().int() }),
  decodeFailures: z.array(z.object({ name: z.string(), direction, bytes: hex, error: z.string() })),
  encodeFailures: z.array(z.object({ name: z.string(), record: z.unknown(), error: z.string() })),
});

function vectors() {
  return fileSchema.parse(readVectors(RECORDS_VECTORS));
}

function decode(bytes: string, side: "up" | "down"): TerminalRecord[] {
  return side === "up"
    ? decodeTerminalRecords(fromHex(bytes), "up")
    : decodeTerminalRecords(fromHex(bytes), "down");
}

describe("terminal records golden vectors", () => {
  test("the committed file matches the generator", () => {
    const generated = recordsVectors();
    expect(committedVectors(RECORDS_VECTORS, generated)).toEqual(generated);
  });

  test("every record type decodes to its value and re-encodes to the same bytes", () => {
    const { records } = vectors();
    const types = new Set(records.map(({ type }) => type));
    // 16 upstream codes (0x01-0x11 without the retired 0x10) and 12 downstream codes (0x41-0x4c).
    expect(types.size).toBe(29);
    for (const vector of records) {
      const decoded = decode(vector.bytes, vector.direction);
      expect({ name: vector.name, records: decoded }).toEqual({
        name: vector.name,
        records: [decodeBytes(vector.record)],
      });
      expect(toHex(encodeTerminalRecords(decoded))).toBe(vector.bytes);
    }
  });

  test("a batch of every downstream record decodes in order", () => {
    const { batch } = vectors();
    const records = decode(batch.bytes, batch.direction);
    expect(records).toHaveLength(batch.count);
    expect(toHex(encodeTerminalRecords(records))).toBe(batch.bytes);
  });

  test("malformed bytes fail with their code", () => {
    for (const vector of vectors().decodeFailures)
      expect({
        name: vector.name,
        error: failureCode(() => decode(vector.bytes, vector.direction)),
      }).toEqual({
        name: vector.name,
        error: vector.error,
      });
  });

  test("the encoder refuses each invalid record with its code", () => {
    const committed = vectors().encodeFailures;
    expect(committed.map(({ name }) => name)).toEqual(ENCODE_FAILURES.map(([name]) => name));
    for (const [name, record] of ENCODE_FAILURES) {
      const vector = committed.find((item) => item.name === name);
      expect(vector?.record).toEqual(encodeBytes(record));
      expect({ name, error: failureCode(() => encodeTerminalRecord(record)) }).toEqual({
        name,
        error: vector?.error,
      });
    }
  });
});
