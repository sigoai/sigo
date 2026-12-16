import {
  explainerSourceComparisonSchema,
  explainerVersionKeySchema,
} from "@sigo/explainers/contract";

import { readBoundedText } from "./cloud-api-support.ts";
import type { ExplainerStore } from "./explainer-store.ts";

export const SOURCE_COMPARISON_PATH =
  /^\/v1\/explainers\/([^/]+)\/versions\/(\d+)\/source-comparison$/;

function missing() {
  return Response.json({ code: "NOT_FOUND" }, { status: 404 });
}

function invalid() {
  return Response.json({ code: "INVALID_SOURCE_COMPARISON" }, { status: 400 });
}

export async function handleSourceComparison(
  request: Request,
  store: DurableObjectStub<ExplainerStore>,
  path: RegExpExecArray,
  days: Parameters<ExplainerStore["sourceComparison"]>[1],
): Promise<Response> {
  const key = explainerVersionKeySchema.safeParse({ id: path[1], version: Number(path[2]) });
  if (!key.success) return missing();
  if (request.method === "PUT") {
    const text = await readBoundedText(request, 512 * 1024);
    if (text === undefined) return Response.json({ code: "PAYLOAD_TOO_LARGE" }, { status: 413 });
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      return invalid();
    }
    const parsed = explainerSourceComparisonSchema.safeParse(payload);
    if (!parsed.success) return invalid();
    const saved = await store.recordSourceComparison(key.data, days, parsed.data);
    if (saved === "missing") return missing();
    if (saved === "invalid") return invalid();
  } else if (request.method !== "GET") {
    return Response.json({ code: "METHOD_NOT_ALLOWED" }, { status: 405 });
  }
  const comparison = await store.sourceComparison(key.data, days);
  return comparison === undefined ? missing() : Response.json({ comparison });
}
