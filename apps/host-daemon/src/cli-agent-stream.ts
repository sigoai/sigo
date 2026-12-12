import type { ServerResponse } from "node:http";

import {
  MAX_AGENT_RECORD_BYTES,
  agentRecordSchema,
  type AgentRecord,
} from "./cli-agent-contract.ts";
import { writeResponse } from "./http-io.ts";

export async function* readAgentRecords(
  chunks: AsyncIterable<Uint8Array>,
): AsyncGenerator<AgentRecord> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let pending = "";
  for await (const chunk of chunks) {
    const lines = decoder.decode(chunk, { stream: true }).split("\n");
    const tail = lines.pop() ?? "";
    for (const line of lines) {
      const record = pending + line;
      pending = "";
      if (Buffer.byteLength(record) > MAX_AGENT_RECORD_BYTES)
        throw new Error("Agent stream record exceeded its size limit.");
      yield agentRecordSchema.parse(JSON.parse(record));
    }
    pending += tail;
    if (Buffer.byteLength(pending) > MAX_AGENT_RECORD_BYTES)
      throw new Error("Agent stream record exceeded its size limit.");
  }
  if (pending || decoder.decode()) throw new Error("Agent stream ended mid-record.");
}

export async function writeAgentRecords(
  response: ServerResponse,
  records: AsyncIterable<AgentRecord>,
): Promise<void> {
  const iterator = records[Symbol.asyncIterator]();
  const encoder = new TextEncoder();
  try {
    await writeResponse(
      response,
      new Response(
        new ReadableStream<Uint8Array>({
          async pull(sink) {
            const next = await iterator.next();
            if (next.done) sink.close();
            else {
              const record = encoder.encode(JSON.stringify(next.value) + "\n");
              if (record.byteLength > MAX_AGENT_RECORD_BYTES)
                throw new Error("Agent stream record exceeded its size limit.");
              sink.enqueue(record);
            }
          },
          async cancel() {
            await iterator.return?.();
          },
        }),
        { headers: { "content-type": "application/x-ndjson", "cache-control": "no-store" } },
      ),
    );
  } finally {
    await iterator.return?.();
  }
}
