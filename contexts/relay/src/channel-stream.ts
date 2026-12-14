import type { Session, Stream, StreamOptions } from "@sigo/secure-channel";
import { z } from "zod";

const encoder = new TextEncoder();
const responseHeadSchema = z.object({
  status: z.number().int().min(100).max(599),
  headers: z.record(z.string(), z.string()),
});
const MAX_JSON_BYTES = 4 * 1024 * 1024;

export interface ChannelResponseHead {
  readonly status: number;
  readonly headers: Record<string, string>;
}

export interface ChannelRead {
  readonly head: ChannelResponseHead;
  readonly body: AsyncIterable<Uint8Array<ArrayBuffer>>;
}

export function encodeChannelJson(value: unknown): Uint8Array<ArrayBuffer> {
  return encoder.encode(JSON.stringify(value));
}

export function decodeChannelJson(value: Uint8Array | undefined): unknown {
  if (!value) return undefined;
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(value));
}

export async function openChannelStream(
  session: Session,
  path: string,
  options: Omit<StreamOptions, "metadata">,
  input: { method: "POST"; body: unknown } | { method: "UPGRADE" },
  signal?: AbortSignal,
  beforeSend?: () => void,
): Promise<Stream> {
  signal?.throwIfAborted();
  const stream = session.openStream({
    ...options,
    metadata: encodeChannelJson({ path, method: input.method }),
  });
  const cancel = () => stream.reset();
  signal?.addEventListener("abort", cancel, { once: true });
  void stream.finished.then(() => signal?.removeEventListener("abort", cancel));
  try {
    if (input.method === "POST") {
      beforeSend?.();
      await stream.send(encodeChannelJson(input.body));
      stream.close();
    }
    return stream;
  } catch (error) {
    stream.reset();
    throw error;
  }
}

/** Early streams coalesce the response head and first body bytes in one mux message. */
export async function readChannelStream(stream: Stream, early = false): Promise<ChannelRead> {
  const messages = stream.messages[Symbol.asyncIterator]();
  const first = await messages.next();
  if (first.done) throw new Error("Missing Secure channel response headers.");
  const delimiter = early ? first.value.indexOf(10) : first.value.length;
  if (delimiter < 0) throw new Error("Incomplete Secure channel response headers.");
  const head = responseHeadSchema.parse(decodeChannelJson(first.value.subarray(0, delimiter)));
  const rest = first.value.subarray(delimiter + 1);
  return {
    head,
    body: {
      async *[Symbol.asyncIterator]() {
        if (rest.length) yield rest;
        for (let next = await messages.next(); !next.done; next = await messages.next()) {
          yield next.value;
        }
      },
    },
  };
}

export async function readChannelJson(body: ChannelRead["body"]): Promise<unknown> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let json = "";
  let bytes = 0;
  for await (const chunk of body) {
    bytes += chunk.length;
    if (bytes > MAX_JSON_BYTES) throw new Error("Secure channel response exceeds the JSON limit.");
    json += decoder.decode(chunk, { stream: true });
  }
  json += decoder.decode();
  return json ? JSON.parse(json) : undefined;
}

export async function* readChannelEvents(
  body: AsyncIterable<Uint8Array>,
  maxEventBytes: number = MAX_JSON_BYTES,
): AsyncGenerator {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let pending = "";
  let bytes = 0;
  for await (const chunk of body) {
    for (let start = 0; start < chunk.length;) {
      const newline = chunk.indexOf(10, start);
      const end = newline === -1 ? chunk.length : newline;
      bytes += end - start;
      if (bytes > maxEventBytes) throw new Error("Topic publication exceeds the frame limit.");
      pending += decoder.decode(chunk.subarray(start, end), { stream: newline === -1 });
      if (newline === -1) break;
      yield JSON.parse(pending) as unknown;
      pending = "";
      bytes = 0;
      start = end + 1;
    }
  }
  if (bytes || decoder.decode()) throw new Error("Incomplete topic publication.");
}

export async function requestChannelSession(
  session: Session,
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<ChannelResponseHead & { body: unknown }> {
  const stream = session.openStream({ priority: "control", metadata: encodeChannelJson({ path }) });
  const reset = () => stream.reset();
  signal?.addEventListener("abort", reset, { once: true });
  try {
    signal?.throwIfAborted();
    await stream.send(encodeChannelJson(body));
    stream.close();
    const response = await readChannelStream(stream);
    return { ...response.head, body: await readChannelJson(response.body) };
  } finally {
    signal?.removeEventListener("abort", reset);
    stream.reset();
  }
}
