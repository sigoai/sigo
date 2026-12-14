import type { IncomingHttpHeaders, OutgoingHttpHeaders } from "node:http";

import type { Stream } from "@sigo/secure-channel";
import { z } from "zod";

const encoder = new TextEncoder();
const MAX_EARLY_RESPONSE_BYTES = 128 * 1024;
const decoder = new TextDecoder("utf-8", { fatal: true });

export const channelRouteSchema: z.ZodObject<
  { path: z.ZodString; method: z.ZodOptional<z.ZodEnum<{ POST: "POST"; UPGRADE: "UPGRADE" }>> },
  z.core.$strict
> = z.strictObject({
  path: z
    .string()
    .max(512)
    .regex(/^\/api\/[a-z0-9/_-]+$/),
  method: z.enum(["POST", "UPGRADE"]).optional(),
});

export function decodeChannelJson(bytes: Uint8Array | undefined): unknown {
  if (!bytes) return undefined;
  try {
    return JSON.parse(decoder.decode(bytes));
  } catch {
    return undefined;
  }
}

/** A single bounded request message; the stream OPEN supplies all routing metadata. */
export class ChannelRequest {
  readonly method = "POST";
  readonly url: string;
  readonly headers: IncomingHttpHeaders;
  readonly signal: AbortSignal;
  readonly #body: Uint8Array;

  constructor(path: string, body: Uint8Array, signal: AbortSignal) {
    this.url = path;
    this.#body = body;
    this.signal = signal;
    this.headers = {
      "content-type": "application/json",
      "content-length": String(body.length),
    };
  }

  resume(): void {}

  readBody(maxBytes: number): unknown {
    return this.#body.length > maxBytes ? undefined : decodeChannelJson(this.#body);
  }
}

/** Route response headers and body over mux with one outstanding write per stream. */
export class ChannelResponse {
  readonly #stream: Stream;
  readonly #lifetime = new AbortController();
  readonly #headers: Record<string, string> = {};
  readonly #early: boolean;
  #firstHeader: Uint8Array<ArrayBuffer> | undefined;
  #pending = Promise.resolve();
  #sent = false;
  #ended = false;

  constructor(stream: Stream, signal: AbortSignal, early = false) {
    this.#stream = stream;
    this.#early = early;
    this.signal = AbortSignal.any([signal, this.#lifetime.signal]);
  }

  readonly signal: AbortSignal;

  get destroyed(): boolean {
    return this.signal.aborted;
  }

  get writableEnded(): boolean {
    return this.#ended;
  }

  get headersSent(): boolean {
    return this.#sent;
  }

  setHeader(name: string, value: string | number): this {
    this.#headers[name.toLowerCase()] = String(value);
    return this;
  }

  writeHead(status: number, headers?: OutgoingHttpHeaders): this {
    if (this.#sent) return this;
    this.#sent = true;
    for (const [name, value] of Object.entries(headers ?? {})) {
      if (value === undefined) continue;
      // Cookie authority belongs to the original HTTP transport.
      if (name.toLowerCase() === "set-cookie") continue;
      this.setHeader(name, Array.isArray(value) ? value.join(", ") : value);
    }
    const head = JSON.stringify({ status, headers: this.#headers });
    if (this.#early) this.#firstHeader = encoder.encode(head + "\n");
    else this.#pending = this.#stream.send(encoder.encode(head));
    void this.#pending.catch(() => this.destroy());
    return this;
  }

  async writeChunk(bytes: Uint8Array): Promise<void> {
    await this.#pending;
    this.signal.throwIfAborted();
    const head = this.#firstHeader;
    if (head) {
      this.#firstHeader = undefined;
      const prefix = Math.min(bytes.length, MAX_EARLY_RESPONSE_BYTES - head.length);
      const first = new Uint8Array(head.length + prefix);
      first.set(head);
      first.set(bytes.subarray(0, prefix), head.length);
      await this.#stream.send(first);
      if (prefix < bytes.length) await this.#stream.send(Uint8Array.from(bytes.subarray(prefix)));
    } else await this.#stream.send(Uint8Array.from(bytes));
  }

  end(value?: string): this {
    if (this.#ended) return this;
    this.#ended = true;
    if (value !== undefined || this.#firstHeader)
      this.#pending = this.writeChunk(encoder.encode(value ?? ""));
    this.#pending = this.#pending.then(() => this.#stream.close());
    void this.#pending.catch(() => this.destroy());
    return this;
  }

  finished(): Promise<void> {
    return this.#pending;
  }

  destroy(): this {
    if (!this.#lifetime.signal.aborted) {
      this.#lifetime.abort();
      this.#stream.reset();
    }
    return this;
  }
}
