import { once } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";

import { ChannelRequest, ChannelResponse } from "./channel-io.ts";
import { MAX_WORKBENCH_BODY_BYTES, type WorkbenchRequest } from "./workbench.ts";

export type ApiRequest = IncomingMessage | ChannelRequest;
export type ApiResponse = ServerResponse | ChannelResponse;

export function onApiClose(source: ApiRequest | ApiResponse, listener: () => void): () => void {
  if (source instanceof ChannelRequest || source instanceof ChannelResponse) {
    if (source.signal.aborted) listener();
    else source.signal.addEventListener("abort", listener, { once: true });
    return () => source.signal.removeEventListener("abort", listener);
  }
  if ("complete" in source) {
    source.once("close", listener);
    return () => {
      source.off("close", listener);
    };
  }
  source.once("close", listener);
  return () => {
    source.off("close", listener);
  };
}

// Host daemon HTTP ingress I/O helpers: JSON replies, bounded JSON body reading, and writing Web `Response` to Node responses.
// Shared across route groups (Local owner, Trusted device, Inbox) without business logic.

export function send(response: ApiResponse, status: number, payload: object): void {
  response.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(payload));
}

export function reject(response: ApiResponse, status: number, error: string): void {
  send(response, status, { error });
}

/** Read JSON request body: returns undefined if not `application/json`, over limit, or invalid JSON (callers treat as invalid request). */
export async function readJson(
  request: ApiRequest,
  maxBytes: number = MAX_WORKBENCH_BODY_BYTES,
): Promise<unknown> {
  if (request instanceof ChannelRequest) return request.readBody(maxBytes);
  if (request.headers["content-type"]?.split(";")[0] !== "application/json") return undefined;
  let body = "";
  for await (const chunk of request.setEncoding("utf8").iterator({ destroyOnReturn: false })) {
    body += chunk;
    if (Buffer.byteLength(body) > maxBytes) {
      request.resume();
      return undefined;
    }
  }
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

/**
 * Write a workbench Web `Response` back to a Node response: reads with Node backpressure and cancels the source stream
 * on client disconnect (allowing Terminal and Inbox streams to release core subscriptions); destroys the connection on source error (overflow).
 */
export async function writeResponse(response: ApiResponse, reply: Response): Promise<void> {
  const { body } = reply;
  if (response.destroyed) {
    await body?.cancel().catch(() => undefined);
    return;
  }
  response.writeHead(reply.status, Object.fromEntries(reply.headers));
  if (!body) {
    response.end();
    return;
  }
  const reader = body.getReader();
  const closed = new AbortController();
  const onClose = () => {
    closed.abort();
    // Canceling resolves a pending read() with done so idle streams (e.g., Inbox deltas) clean up promptly.
    reader.cancel().catch(() => undefined);
  };
  const unwatch = onApiClose(response, onClose);
  // Response already destroyed or ended ('close' arrives asynchronously after destroy()): stop writing.
  const gone = () => closed.signal.aborted || response.destroyed || response.writableEnded;
  try {
    while (!gone()) {
      const { done, value } = await reader.read();
      // Response may have been destroyed while awaiting read(); skip writing.
      if (done || gone()) break;
      if (response instanceof ChannelResponse) await response.writeChunk(value);
      else if (!response.write(value)) await once(response, "drain", { signal: closed.signal });
    }
    // Response ended first: cancel source stream so Terminal and Inbox streams release core subscriptions ('close' listener is removed in finally).
    if (gone()) await reader.cancel().catch(() => undefined);
    else response.end();
  } catch {
    // Source errored or client disconnected while awaiting drain: drop connection so client reconnects from a fresh snapshot.
    response.destroy();
  } finally {
    unwatch();
  }
}

/** Workbench view of a Node request: path, lazy JSON body reader, and client abort signal. */
export function workbenchRequest(request: ApiRequest, response: ApiResponse): WorkbenchRequest {
  let signal: AbortSignal;
  if (response instanceof ChannelResponse) signal = response.signal;
  else {
    const closed = new AbortController();
    response.once("close", () => closed.abort());
    signal = closed.signal;
  }
  return {
    method: request.method ?? "GET",
    path: request.url ?? "/",
    json: () => readJson(request),
    signal,
  };
}
