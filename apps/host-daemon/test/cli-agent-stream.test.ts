import { expect, test } from "vitest";

import { MAX_AGENT_RECORD_BYTES } from "../src/cli-agent-contract.ts";
import { readAgentRecords } from "../src/cli-agent-stream.ts";

async function* chunks(...pieces: Uint8Array[]) {
  yield* pieces;
}

test("reads complete NDJSON Agent records across UTF-8 and line boundaries", async () => {
  const encoder = new TextEncoder();
  const first = { kind: "pending", code: "完成", expiresAt: 123 };
  const second = { kind: "listed" };
  const prefix = '{"kind":"pending","code":"';
  const wire = encoder.encode(JSON.stringify(first) + "\n" + JSON.stringify(second) + "\n");
  const split = encoder.encode(prefix).byteLength + 1;
  const records = readAgentRecords(
    chunks(wire.subarray(0, split), wire.subarray(split, -1), wire.subarray(-1)),
  );
  await expect(records.next()).resolves.toEqual({ done: false, value: first });
  await expect(records.next()).resolves.toEqual({ done: false, value: second });
  await expect(records.next()).resolves.toMatchObject({ done: true });
});

test("rejects truncated and oversized Agent records without waiting for another line", async () => {
  const truncated = readAgentRecords(chunks(new TextEncoder().encode('{"kind":"listed"}')));
  await expect(truncated.next()).rejects.toThrow("ended mid-record");
  const oversize = readAgentRecords(chunks(new Uint8Array(MAX_AGENT_RECORD_BYTES + 1).fill(65)));
  await expect(oversize.next()).rejects.toThrow("exceeded its size limit");
});
