import { once } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";

import { MAX_WORKBENCH_BODY_BYTES, type WorkbenchRequest } from "./workbench.ts";

// Host daemon HTTP ingress I/O helpers: JSON replies, bounded JSON body reading, and writing Web `Response` to Node responses.
// Shared across route groups (Local owner, Trusted device, Inbox) without business logic.

export function send(response: ServerResponse, status: number, payload: object): void {
  response.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(payload));
}

export function reject(response: ServerResponse, status: number, error: string): void {
  send(response, status, { error });
}

/** Read JSON request body: returns undefined if not `application/json`, over limit, or invalid JSON (callers treat as invalid request). */
export async function readJson(
  request: IncomingMessage,
  maxBytes: number = MAX_WORKBENCH_BODY_BYTES,
): Promise<unknown> {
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
export async function writeResponse(response: ServerResponse, reply: Response): Promise<void> {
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
  response.once("close", onClose);
  // Response already destroyed or ended ('close' arrives asynchronously after destroy()): stop writing.
  const gone = () => closed.signal.aborted || response.destroyed || response.writableEnded;
  try {
    while (!gone()) {
      const { done, value } = await reader.read();
      // Response may have been destroyed while awaiting read(); skip writing.
      if (done || gone()) break;
      if (!response.write(value)) await once(response, "drain", { signal: closed.signal });
    }
    // Response ended first: cancel source stream so Terminal and Inbox streams release core subscriptions ('close' listener is removed in finally).
    if (gone()) await reader.cancel().catch(() => undefined);
    else response.end();
  } catch {
    // Source errored or client disconnected while awaiting drain: drop connection so client reconnects from a fresh snapshot.
    response.destroy();
  } finally {
    response.off("close", onClose);
  }
}

/** Workbench view of a Node request: path, lazy JSON body reader, and client abort signal. */
export function workbenchRequest(
  request: IncomingMessage,
  response: ServerResponse,
): WorkbenchRequest {
  const closed = new AbortController();
  response.once("close", () => closed.abort());
  return {
    method: request.method ?? "GET",
    path: request.url ?? "/",
    json: () => readJson(request),
    signal: closed.signal,
  };
}
