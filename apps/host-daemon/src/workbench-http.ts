import { homedir } from "node:os";

import { layoutStreamEventSchema, type VersionedLayout } from "@sigo/layout/contract";

/** Shared JSON/NDJSON HTTP helpers for the Workbench API. */
export function send(status: number, payload: object, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers },
  });
}

export function reject(status: number, error: string, headers?: Record<string, string>): Response {
  return send(status, { error }, headers);
}

export const STREAM_HEADERS = {
  "Content-Type": "application/x-ndjson",
  "Cache-Control": "no-store, no-transform",
  "X-Accel-Buffering": "no",
} as const;

const encoder = new TextEncoder();

export function ndjson(event: object): Uint8Array {
  return encoder.encode(JSON.stringify(event) + "\n");
}

/** Snapshot event for the layout stream: includes layout, non-Git places, and home directory; repository projection refreshes on the next full read. */
export function layoutEvent(
  snapshot: VersionedLayout,
  places: Record<string, string> | undefined,
  coreId?: string,
): Uint8Array {
  return ndjson(
    layoutStreamEventSchema.parse({
      kind: "snapshot",
      ...(coreId !== undefined && { coreId }),
      snapshot,
      ...(places && { places }),
      home: homedir(),
    }),
  );
}

/** Stream buffer high-water mark, matching Node writable streams: pauses above this until the consumer drains. */
export const STREAM_HIGH_WATER_BYTES: number = 16 * 1024;

/** Queued bytes not yet read by the consumer. */
export function backlog(sink: ReadableStreamDefaultController<Uint8Array>): number {
  return STREAM_HIGH_WATER_BYTES - (sink.desiredSize ?? 0);
}
